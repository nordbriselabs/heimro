/**
 * Test-only: measures how long a search without a stored index takes (ADR-0063). It fills a
 * temporary database with the synthetic data of `measurement-data.ts` plus annotations, runs the
 * queries of the ADR on it and prints times, counts and the environment. Synthetic data only. Runs
 * on Node only; import it from `*.test.ts`, never from source or `src/index.ts`.
 *
 *     pnpm --filter @nordbrise/home-core measure:search
 *
 * The queries are a prototype for the measurement, not the search of the app: that one is built
 * with the query builder and bound parameters in `src/repositories/`.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import type Database from 'better-sqlite3';
import { ANNOTATION_KINDS, UTILITY_TYPES } from '../entities/annotation';
import { runMigrations } from '../migrations/runner';
import type { Clock } from '../sync';
import { createUuidV7Generator } from '../uuid';
import { openFileDatabase } from './file-database';
import {
  createSeededRandom,
  databaseBytes,
  generateMeasurementData,
  REFERENCE_COUNTS,
  REFERENCE_SEED,
  type MeasurementCounts,
} from './measurement-data';
import { insertRawRow } from './upgrade-fixtures';

const MEASURED_AT = Date.parse('2026-11-02T09:00:00.000Z');
const clock: Clock = { now: () => new Date(MEASURED_AT) };

/** A measured home: the rows per table, and the annotations, which the generator lacks (#80). */
export interface MeasuredHome {
  readonly name: string;
  readonly counts: MeasurementCounts;
  readonly annotations: number;
}

/** What the ADR sets as a large home, and the far larger data set of ADR-0018 §3. */
export const MEASURED_HOMES: readonly MeasuredHome[] = [
  {
    name: 'large home',
    counts: {
      property: 1,
      floor: 4,
      room: 30,
      wall: 120,
      photo: 5_000,
      contact: 150,
      device: 150,
      material: 500,
      document: 2_000,
      reminder: 200,
      event: 1_000,
      event_photo: 2_000,
      event_material: 500,
      event_document: 1_000,
      change_log: 20_000,
    },
    annotations: 12_500,
  },
  { name: 'data set of ADR-0018', counts: REFERENCE_COUNTS, annotations: 200_000 },
];

/** Each letter or space with what it becomes when texts are compared; empty means left out. */
export type Folding = readonly (readonly [string, string])[];

/** The folding of the ADR, besides ASCII upper case: German letters, and no white space. */
export const GERMAN_FOLDING: Folding = [
  ['ä', 'ae'],
  ['Ä', 'ae'],
  ['ö', 'oe'],
  ['Ö', 'oe'],
  ['ü', 'ue'],
  ['Ü', 'ue'],
  ['ß', 'ss'],
  ['ẞ', 'ss'],
  [' ', ''],
  ['\t', ''],
  ['\n', ''],
  ['\r', ''],
  ['\u00a0', ''],
  ['\u202f', ''],
];

/** `GERMAN_FOLDING` plus common accented letters, to see what each further letter costs. */
export const ACCENT_FOLDING: Folding = [
  ...GERMAN_FOLDING,
  ...['éÉèÈêÊ', 'áÁàÀâÂ', 'óÓòÒôÔ', 'çÇ'].flatMap((letters, index) =>
    [...letters].map((letter) => [letter, 'eaoc'.charAt(index)] as const),
  ),
];

/** `expression` folded in SQL: one `replace` per pair around `lower`, which only knows ASCII. */
export function foldSql(expression: string, folding: Folding): string {
  return folding.reduce(
    (inner, [from, to]) => `replace(${inner}, '${from}', '${to}')`,
    `lower(${expression})`,
  );
}

/** The same folding in JavaScript, for the comparison "read every row and compare there". */
export function foldText(text: string, folding: Folding): string {
  const map = new Map(folding);
  return text.replace(/[^a-z0-9]/g, (char) => map.get(char) ?? char.toLowerCase());
}

/** One kind of hit: its rows, the fields searched, and the parents that must be active. */
interface SearchedKind {
  readonly name: string;
  readonly table: string;
  /** The searched text columns. */
  readonly fields: readonly string[];
  /** A column with fixed values, whose labels in the app's language are searched too. */
  readonly labelled?: {
    readonly column: string;
    readonly labels: Readonly<Record<string, string>>;
  };
  readonly joins: string;
  readonly parents: readonly string[];
  readonly condition?: string;
}

const ROOM_UP =
  'LEFT JOIN floor f ON f.id = r.floor_id LEFT JOIN property p ON p.id = f.property_id';

/** The kinds and fields of the ADR; `event` is measured too, though no screen has it yet. */
export const SEARCHED_KINDS: readonly SearchedKind[] = [
  {
    name: 'room',
    table: 'room',
    fields: ['name', 'notes'],
    joins: 'LEFT JOIN floor f ON f.id = t.floor_id LEFT JOIN property p ON p.id = f.property_id',
    parents: ['f', 'p'],
  },
  {
    name: 'material',
    table: 'material',
    fields: ['product', 'manufacturer', 'color_code', 'batch', 'shop'],
    labelled: {
      column: 'category',
      labels: { paint: 'Farbe', tile: 'Fliese', flooring: 'Boden', wallpaper: 'Tapete' },
    },
    joins: `LEFT JOIN room r ON r.id = t.room_id ${ROOM_UP}`,
    parents: ['r', 'f', 'p'],
  },
  {
    name: 'document',
    table: 'document',
    fields: ['title', 'vendor'],
    labelled: {
      column: 'kind',
      labels: {
        quote: 'Angebot',
        contract: 'Vertrag',
        invoice: 'Rechnung',
        manual: 'Anleitung',
      },
    },
    joins:
      'LEFT JOIN room r ON r.id = t.room_id LEFT JOIN floor f ON f.id = r.floor_id ' +
      'LEFT JOIN property p ON p.id = t.property_id',
    parents: ['r', 'f', 'p'],
  },
  {
    name: 'device',
    table: 'device',
    fields: ['name', 'manufacturer', 'model', 'serial_number', 'note'],
    joins:
      'LEFT JOIN room r ON r.id = t.room_id LEFT JOIN floor f ON f.id = r.floor_id ' +
      'LEFT JOIN property p ON p.id = t.property_id',
    parents: ['r', 'f', 'p'],
  },
  {
    name: 'contact',
    table: 'contact',
    fields: ['name', 'company', 'phone', 'email', 'note'],
    labelled: {
      column: 'trade',
      labels: { electrical: 'Elektro', plumbing: 'Sanitär', heating: 'Heizung' },
    },
    joins: 'LEFT JOIN property p ON p.id = t.property_id',
    parents: ['p'],
  },
  {
    name: 'photo note',
    table: 'photo',
    fields: ['note'],
    joins:
      'LEFT JOIN wall w ON w.id = t.wall_id LEFT JOIN room r ON r.id = t.room_id ' +
      'LEFT JOIN floor f ON f.id = r.floor_id LEFT JOIN property p ON p.id = t.property_id',
    parents: ['w', 'r', 'f', 'p'],
    condition: "t.note IS NOT NULL AND t.stage <> 'label'",
  },
  {
    name: 'annotation',
    table: 'annotation',
    fields: ['label', 'note'],
    joins:
      'LEFT JOIN photo o ON o.id = t.photo_id LEFT JOIN wall w ON w.id = o.wall_id ' +
      'LEFT JOIN room r ON r.id = o.room_id LEFT JOIN floor f ON f.id = r.floor_id ' +
      'LEFT JOIN property p ON p.id = o.property_id',
    parents: ['o', 'w', 'r', 'f', 'p'],
    condition: '(t.label IS NOT NULL OR t.note IS NOT NULL)',
  },
  {
    name: 'event (later)',
    table: 'event',
    fields: ['title', 'note'],
    joins:
      'LEFT JOIN wall w ON w.id = t.wall_id LEFT JOIN room r ON r.id = t.room_id ' +
      'LEFT JOIN floor f ON f.id = r.floor_id LEFT JOIN property p ON p.id = t.property_id',
    parents: ['w', 'r', 'f', 'p'],
  },
];

/** At most this many hits per kind; one more is read to know whether there are more. */
export const HITS_PER_KIND = 50;
/** Between two fields of one row, so no word is found across them; no text field accepts it. */
const FIELD_SEPARATOR = 'char(31)';

/** The words of a search text, longest first: it rules out the most rows. */
export function wordsOf(text: string): readonly string[] {
  const words = new Set(text.split(/\s+/).filter((word) => word !== ''));
  return [...words].sort((a, b) => b.length - a.length);
}

/** The rows of `kind` that are active and below active parents. */
function activeRows(kind: SearchedKind): string {
  const active = ['t', ...kind.parents].map((alias) => `${alias}.deleted_at IS NULL`);
  const conditions = kind.condition === undefined ? active : [kind.condition, ...active];
  return `FROM ${kind.table} t ${kind.joins} WHERE ${conditions.join(' AND ')}`;
}

/** The stored values of `kind` whose label holds `word`. */
function labelledValues(kind: SearchedKind, word: string, folding: Folding): readonly string[] {
  return Object.entries(kind.labelled?.labels ?? {})
    .filter(([, label]) => foldText(label, folding).includes(foldText(word, folding)))
    .map(([value]) => value);
}

/**
 * A `LIKE` pattern that every text holding `word` matches, and many others do not, so that most
 * rows are ruled out in one pass instead of one per folded letter. It asks for the letters a–z and
 * digits of the folded word in their order, with anything between them. Left out are the letters a
 * replacement can produce (the `e` of `ä` is not in the text) and every other character, so `%` and
 * `_` of the search text never get into the pattern.
 */
export function likePattern(word: string, folding: Folding): string {
  const produced = new Set(folding.flatMap(([, to]) => [...to]));
  const certain = [...foldText(word, folding)].filter(
    (char) => /[a-z0-9]/.test(char) && !produced.has(char),
  );
  return ['', ...certain, ''].join('%');
}

/**
 * The query of `kind` for `words`: every word in one of the fields or the label, the newest entry
 * first. The IDs are UUIDs v7, so this is the order of an index, and SQLite can stop at the limit.
 */
export function searchQuery(
  kind: SearchedKind,
  words: readonly string[],
  folding: Folding,
): { readonly sql: string; readonly params: readonly string[] } {
  const raw = kind.fields
    .map((field) => `coalesce(t.${field}, '')`)
    .join(` || ${FIELD_SEPARATOR} || `);
  const searched = words.map((word) => {
    const values = labelledValues(kind, word, folding);
    const orLabel =
      values.length === 0
        ? ''
        : ` OR t.${kind.labelled?.column ?? ''} IN (${values.map(() => '?').join(', ')})`;
    return { word, values, orLabel };
  });
  const conditions = [
    ...searched.map(({ orLabel }) => `((${raw}) LIKE ?${orLabel})`),
    ...searched.map(
      ({ orLabel }) => `(instr(${foldSql(raw, folding)}, ${foldSql('?', folding)}) > 0${orLabel})`,
    ),
  ];
  const columns = ['id', ...kind.fields].map((field) => `t.${field}`).join(', ');
  return {
    sql:
      `SELECT ${columns} ${activeRows(kind)} AND ${conditions.join(' AND ')} ` +
      `ORDER BY t.id DESC LIMIT ${String(HITS_PER_KIND + 1)}`,
    params: [
      ...searched.flatMap(({ word, values }) => [likePattern(word, folding), ...values]),
      ...searched.flatMap(({ word, values }) => [word, ...values]),
    ],
  };
}

/** The IDs `query` returns for `text`, at most `HITS_PER_KIND + 1`. */
function searchInSql(
  client: Database.Database,
  kind: SearchedKind,
  words: readonly string[],
  folding: Folding,
): readonly string[] {
  const { sql, params } = searchQuery(kind, words, folding);
  return (client.prepare(sql).all(...params) as { id: string }[]).map((row) => row.id);
}

/** The same hits found by reading every active row and comparing in JavaScript, unsorted. */
export function searchInJavaScript(
  client: Database.Database,
  kind: SearchedKind,
  words: readonly string[],
  folding: Folding,
): readonly string[] {
  const columns = ['id', ...kind.fields, ...(kind.labelled ? [kind.labelled.column] : [])];
  const rows = client
    .prepare(`SELECT ${columns.map((column) => `t.${column}`).join(', ')} ${activeRows(kind)}`)
    .raw()
    .all() as (string | null)[][];
  const wanted = words.map((word) => ({
    folded: foldText(word, folding),
    values: labelledValues(kind, word, folding),
  }));
  return rows
    .filter((row) => {
      const text = foldText(
        kind.fields.map((_, index) => row[index + 1] ?? '').join('\u001f'),
        folding,
      );
      const value = row[kind.fields.length + 1] ?? '';
      return wanted.every(({ folded, values }) => text.includes(folded) || values.includes(value));
    })
    .map((row) => row[0] ?? '');
}

/** The ways of searching that are compared. */
const WAYS = [
  { name: 'SQL, German letters', search: searchInSql, folding: GERMAN_FOLDING },
  { name: 'SQL, with accents', search: searchInSql, folding: ACCENT_FOLDING },
  { name: 'JavaScript', search: searchInJavaScript, folding: GERMAN_FOLDING },
] as const;

/**
 * The measured search texts: without a hit, few hits, many, several words. "Oase" is the worst
 * case: no hit, and only letters `likePattern` leaves out, so every text is folded.
 */
export const SEARCH_TEXTS = [
  'gibtesnicht',
  'Oase',
  'ral9010',
  'kueche',
  'Dämmung erneuert links',
  'e',
  'e n r a t i u d',
] as const;

/** The data set of `home` in a new database file below `directory`; the caller closes it. */
export function createMeasuredHome(directory: string, home: MeasuredHome): Database.Database {
  const db = openFileDatabase(join(directory, 'home.db'));
  runMigrations(db, { clock, copyBeforeMigrating: { kind: 'none' } });
  generateMeasurementData(db.$client, {
    filesDir: join(directory, 'files'),
    counts: home.counts,
    minimumDatabaseBytes: 0,
  });
  insertAnnotations(db.$client, home.annotations);
  return db.$client;
}

/** `count` annotations, round robin over the photos and in the trash with them. */
function insertAnnotations(client: Database.Database, count: number): void {
  const random = createSeededRandom(REFERENCE_SEED + 1);
  const newId = createUuidV7Generator({ clock, randomValues: random.fill });
  const photos = client
    .prepare('SELECT id, deleted_at, trash_group_id FROM photo ORDER BY id')
    .all() as { id: string; deleted_at: number | null; trash_group_id: string | null }[];
  const coordinate = () => random.int(10_000) / 10_000;
  client.transaction(() => {
    for (let index = 0; index < count; index += 1) {
      const photo = photos[index % photos.length];
      if (photo === undefined) throw new RangeError('annotations need at least one photo');
      const points = Array.from({ length: 4 }, () => ({ x: coordinate(), y: coordinate() }));
      insertRawRow(client, 'annotation', {
        id: newId(),
        photo_id: photo.id,
        kind: ANNOTATION_KINDS[1],
        utility_type: random.pick(UTILITY_TYPES),
        points: JSON.stringify({ v: 1, points }),
        label: random.chance(0.5) ? random.words(1, 3) : null,
        note: random.chance(0.2) ? random.words(5, 30) : null,
        created_at: MEASURED_AT,
        updated_at: MEASURED_AT,
        deleted_at: photo.deleted_at,
        trash_group_id: photo.trash_group_id,
      });
    }
  })();
}

/** Rows and characters a search has to look at: active rows below active parents. */
export function searchedSize(client: Database.Database): {
  readonly rows: number;
  readonly characters: number;
} {
  let [rows, characters] = [0, 0];
  for (const kind of SEARCHED_KINDS) {
    const length = kind.fields.map((field) => `coalesce(length(t.${field}), 0)`).join(' + ');
    const size = client
      .prepare(`SELECT count(*) AS rows, total(${length}) AS characters ${activeRows(kind)}`)
      .get() as { rows: number; characters: number };
    rows += size.rows;
    characters += size.characters;
  }
  return { rows, characters };
}

/** The value below which a share `quantile` of the sorted `times` lies (nearest rank). */
export function percentile(times: readonly number[], quantile: number): number {
  const sorted = [...times].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * quantile) - 1)] ?? Number.NaN;
}

/** What the command needs; tests pass small homes and few runs. */
export interface SearchMeasurementOptions {
  readonly log: (line: string) => void;
  readonly homes?: readonly MeasuredHome[];
  /** Measured runs per way and text, after one that is not counted. */
  readonly runs?: number;
}

const ms = (value: number): string => value.toFixed(1);

/**
 * Measures every way and text on every home and logs Markdown tables. One run searches all kinds
 * one after the other, each statement prepared anew. "Longest kind" is the largest median among the
 * kinds: how long the thread is blocked at a stretch if the app pauses between two kinds.
 */
export function runSearchMeasurement(options: SearchMeasurementOptions): void {
  const { log, homes = MEASURED_HOMES, runs = 30 } = options;
  log(`CPU: ${cpus()[0]?.model ?? 'unknown'}, ${process.platform} ${process.arch}`);
  for (const home of homes) {
    const directory = mkdtempSync(join(tmpdir(), 'home-core-search-measurement-'));
    try {
      const client = createMeasuredHome(directory, home);
      try {
        const version = client.prepare('SELECT sqlite_version()').pluck().get() as string;
        const size = searchedSize(client);
        log(`Node ${process.version}, SQLite ${version}, ${String(runs)} runs`);
        log(
          `${home.name}: ${String(size.rows)} rows with ${String(size.characters)} characters ` +
            `searched, database ${String(databaseBytes(client))} bytes`,
        );
        log('| Way | Search text | Hits read | Median ms | p95 ms | Max ms | Longest kind ms |');
        log('| --- | --- | --- | --- | --- | --- | --- |');
        for (const way of WAYS) {
          for (const text of SEARCH_TEXTS) {
            log(`| ${way.name} | ${text} | ${measure(client, way, text, runs)} |`);
          }
        }
      } finally {
        client.close();
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }
}

/** The last cells of a table row for one way and text. */
function measure(
  client: Database.Database,
  way: (typeof WAYS)[number],
  text: string,
  runs: number,
): string {
  const words = wordsOf(text);
  const totals: number[] = [];
  const perKind = SEARCHED_KINDS.map((): number[] => []);
  let hits = 0;
  for (let run = 0; run <= runs; run += 1) {
    hits = 0;
    const times = SEARCHED_KINDS.map((kind) => {
      const start = performance.now();
      hits += way.search(client, kind, words, way.folding).length;
      return performance.now() - start;
    });
    if (run === 0) continue;
    totals.push(times.reduce((sum, time) => sum + time, 0));
    times.forEach((time, index) => perKind[index]?.push(time));
  }
  const medians = perKind.map((times) => percentile(times, 0.5));
  const longest = Math.max(...medians);
  const name = SEARCHED_KINDS[medians.indexOf(longest)]?.name ?? '';
  return [
    String(hits),
    ms(percentile(totals, 0.5)),
    ms(percentile(totals, 0.95)),
    ms(Math.max(...totals)),
    `${ms(longest)} (${name})`,
  ].join(' | ');
}

/** True when Node runs this file itself, as the command, rather than a test importing it. */
function runAsCommand(): boolean {
  const script = process.argv[1];
  return script !== undefined && import.meta.url === pathToFileURL(script).href;
}

if (runAsCommand()) runSearchMeasurement({ log: (line) => console.log(line) });
