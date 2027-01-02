import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ACCENT_FOLDING,
  createMeasuredHome,
  foldSql,
  foldText,
  GERMAN_FOLDING,
  likePattern,
  percentile,
  runSearchMeasurement,
  SEARCH_TEXTS,
  SEARCHED_KINDS,
  searchedSize,
  searchInJavaScript,
  searchQuery,
  wordsOf,
  type MeasuredHome,
} from './search-measurement';

// The measurement of ADR-0063: its queries must find the right rows, or their times mean nothing.
// Small counts keep it fast. Synthetic data only.

/** So few rows per kind that no result is cut off at the limit. */
const SMALL_HOME: MeasuredHome = {
  name: 'small home',
  counts: {
    property: 1,
    floor: 2,
    room: 20,
    wall: 20,
    photo: 50,
    contact: 20,
    device: 20,
    material: 40,
    document: 40,
    reminder: 0,
    event: 20,
    event_photo: 0,
    event_material: 0,
    event_document: 0,
    change_log: 0,
  },
  annotations: 50,
};

let directory: string;
let client: Database.Database;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'home-core-search-test-'));
  client = createMeasuredHome(directory, SMALL_HOME);
});

afterEach(() => {
  client.close();
  rmSync(directory, { recursive: true, force: true });
});

function kindNamed(name: string) {
  const kind = SEARCHED_KINDS.find((candidate) => candidate.name === name);
  if (kind === undefined) throw new Error(`no kind ${name}`);
  return kind;
}

/** The IDs the SQL search finds in the kind `name`. */
function search(name: string, text: string): string[] {
  const { sql, params } = searchQuery(kindNamed(name), wordsOf(text), GERMAN_FOLDING);
  return (client.prepare(sql).all(...params) as { id: string }[]).map((row) => row.id);
}

/** Active materials, oldest first. */
function materials(): string[] {
  return client
    .prepare('SELECT id FROM material WHERE deleted_at IS NULL ORDER BY id')
    .pluck()
    .all() as string[];
}

function setMaterial(id: string | undefined, column: string, value: string): void {
  client.prepare(`UPDATE material SET ${column} = ? WHERE id = ?`).run(value, id);
}

describe('the folding', () => {
  it.each([
    ['RAL 9010', 'ral9010'],
    ['KÜCHE', 'kueche'],
    ['Außenmaß ẞ', 'aussenmassss'],
    ['a\tb\r\nc\u00a0d\u202fe', 'abcde'],
    ['100%_\'"', '100%_\'"'],
  ])('turns %j into %j, in SQL as in JavaScript', (text, folded) => {
    const inSql = client
      .prepare(`SELECT ${foldSql('?', GERMAN_FOLDING)}`)
      .pluck()
      .get(text);

    expect(inSql).toBe(folded);
    expect(foldText(text, GERMAN_FOLDING)).toBe(folded);
  });

  it('can drop accents as well', () => {
    expect(foldText('CAFÉ à côté', ACCENT_FOLDING)).toBe('cafeacote');
  });
});

describe('likePattern', () => {
  it.each([
    ['Küche', '%k%c%h%'],
    ['ral9010', '%r%l%9%0%1%0%'],
    ['50%_x', '%5%0%x%'],
    ['Oase', '%'],
  ])('asks for the certain characters of %j', (word, pattern) => {
    expect(likePattern(word, GERMAN_FOLDING)).toBe(pattern);
  });

  it('matches every text that holds the folded word, however it is written', () => {
    const texts = ['K Ü C H E', 'kueche', 'Maß 5', 'mass5', 'MAẞ\n5', 'Straßenöl', 'STRASSENOEL'];
    for (const text of texts) {
      const folded = foldText(text, GERMAN_FOLDING);
      for (let start = 0; start < folded.length; start += 1) {
        for (let end = start + 1; end <= folded.length; end += 1) {
          const matches = client
            .prepare('SELECT ? LIKE ?')
            .pluck()
            .get(text, likePattern(folded.slice(start, end), GERMAN_FOLDING));
          expect(matches).toBe(1);
        }
      }
    }
  });
});

describe('the measured queries', () => {
  it.each([...SEARCH_TEXTS])('find the same rows in SQL and in JavaScript for %j', (text) => {
    for (const kind of SEARCHED_KINDS) {
      const inJavaScript = searchInJavaScript(client, kind, wordsOf(text), GERMAN_FOLDING);

      expect(search(kind.name, text).sort()).toEqual([...inJavaScript].sort());
    }
  });

  it('find a color code without its space, and only there', () => {
    const [first, second, third] = materials();
    setMaterial(first, 'color_code', 'RAL 9010');
    setMaterial(second, 'color_code', 'RAL 9010');
    setMaterial(third, 'color_code', 'RAL 9016');

    expect(search('material', 'ral9010')).toEqual(expect.arrayContaining([first, second]));
    expect(search('material', 'ral9010')).not.toContain(third);
    expect(search('material', 'RAL 9010')).toEqual(search('material', 'ral9010'));
  });

  it('take % and _ as ordinary characters', () => {
    const [first] = materials();
    setMaterial(first, 'product', 'Lasur 50%_matt');

    expect(search('material', '%')).toEqual([first]);
    expect(search('material', '0%_m')).toEqual([first]);
  });

  it('find a material by the label of its category', () => {
    const tiles = client
      .prepare("SELECT id FROM material WHERE category = 'tile' AND deleted_at IS NULL")
      .pluck()
      .all();

    expect(tiles.length).toBeGreaterThan(0);
    expect(search('material', 'fliese')).toEqual(expect.arrayContaining(tiles));
  });

  it('leave out the trash and everything below a deleted parent', () => {
    for (const kind of SEARCHED_KINDS) expect(search(kind.name, 'e')).not.toEqual([]);

    client.prepare('UPDATE property SET deleted_at = 1').run();

    for (const kind of SEARCHED_KINDS.filter(({ name }) => name !== 'contact')) {
      expect(search(kind.name, 'e')).toEqual([]);
    }
  });
});

describe('searchedSize', () => {
  it('counts active rows only', () => {
    const before = searchedSize(client);

    client.prepare('UPDATE property SET deleted_at = 1').run();
    const after = searchedSize(client);

    expect(before.characters).toBeGreaterThan(after.characters);
    expect(before.rows).toBeGreaterThan(after.rows);
  });
});

describe('percentile', () => {
  it('takes the nearest rank, whatever the order of the times', () => {
    const times = [5, 1, 4, 2, 3];

    expect(percentile(times, 0.5)).toBe(3);
    expect(percentile(times, 0.95)).toBe(5);
    expect(percentile([], 0.5)).toBeNaN();
  });
});

describe('runSearchMeasurement', () => {
  it('logs one line per way and text, no row content, and removes its database', () => {
    const lines: string[] = [];
    const foldersBefore = measurementFolders();

    runSearchMeasurement({ log: (line) => lines.push(line), homes: [SMALL_HOME], runs: 2 });

    const results = lines.filter((line) => line.startsWith('| SQL') || line.startsWith('| Java'));
    expect(results).toHaveLength(3 * SEARCH_TEXTS.length);
    expect(results[0]).toMatch(
      /^\| SQL, German letters \| gibtesnicht \| 0 \| \d+\.\d \| \d+\.\d \| \d+\.\d \| \d+\.\d \(.+\) \|$/,
    );
    expect(lines.join('\n')).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
    expect(measurementFolders()).toEqual(foldersBefore);
  });
});

/** The command's folders in the temporary directory. */
function measurementFolders(): string[] {
  return readdirSync(tmpdir()).filter((name) => name.startsWith('home-core-search-measurement-'));
}
