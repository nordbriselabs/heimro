import { describe, expect, it } from 'vitest';
import { readManifestV1 } from './manifest-v1';

const HASH = 'a'.repeat(64);
const PHOTO = 'photo/0194f3a2-7c1e-7abc-8def-0123456789ab.jpg';

interface RawEntry {
  path: unknown;
  size: unknown;
  sha256: unknown;
}

/** A valid synthetic v1 manifest as parsed JSON; `overrides` replace top-level fields. */
function manifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    format: 'nordbrise-home-backup',
    format_version: 1,
    schema_version: 0,
    app: { id: 'de.nordbriselabs.wallory', version: '1.0.0' },
    created_at: 1_798_761_600_000,
    entries: [
      { path: 'database.sqlite', size: 4096, sha256: HASH },
      { path: `files/${PHOTO}`, size: 2048, sha256: 'b'.repeat(64) },
    ],
    missing_files: [],
    ...overrides,
  };
}

const database = (size = 0): RawEntry => ({ path: 'database.sqlite', size, sha256: HASH });
const file = (path: string, size = 0): RawEntry => ({ path, size, sha256: HASH });

/** The reason `json` is rejected with, or `ok` if it passes. */
function reasonFor(json: unknown, fileSize = Number.MAX_SAFE_INTEGER): string {
  const result = readManifestV1(json, fileSize);
  return result.ok ? 'ok' : result.error;
}

describe('readManifestV1', () => {
  it('maps a valid manifest to the camelCase model', () => {
    expect(readManifestV1(manifest({ missing_files: ['pdf/a.pdf'] }), 6144)).toStrictEqual({
      ok: true,
      value: {
        formatVersion: 1,
        schemaVersion: 0,
        app: { id: 'de.nordbriselabs.wallory', version: '1.0.0' },
        createdAt: 1_798_761_600_000,
        entries: [
          { path: 'database.sqlite', size: 4096, sha256: HASH },
          { path: `files/${PHOTO}`, size: 2048, sha256: 'b'.repeat(64) },
        ],
        missingFiles: ['pdf/a.pdf'],
      },
    });
  });

  it('returns a deeply frozen manifest', () => {
    const result = readManifestV1(manifest({ missing_files: ['pdf/a.pdf'] }), 6144);
    if (!result.ok) throw new Error('expected a valid manifest');
    const value = result.value;
    expect(Object.isFrozen(value)).toBe(true);
    expect(Object.isFrozen(value.app)).toBe(true);
    expect(Object.isFrozen(value.entries)).toBe(true);
    expect(value.entries.every((entry) => Object.isFrozen(entry))).toBe(true);
    expect(Object.isFrozen(value.missingFiles)).toBe(true);
  });

  it('strips unknown fields at the top level, in app and in an entry', () => {
    const result = readManifestV1(
      manifest({
        encryption: { kind: 'none' },
        app: { id: 'x', version: '1', build: 7 },
        entries: [{ ...database(), crc32: 1 }],
      }),
      0,
    );
    if (!result.ok) throw new Error('expected a valid manifest');
    expect(Object.keys(result.value)).not.toContain('encryption');
    expect(result.value.app).toStrictEqual({ id: 'x', version: '1' });
    expect(result.value.entries[0]).toStrictEqual(database());
  });

  it('accepts a database-only backup without missing files', () => {
    expect(reasonFor(manifest({ entries: [database()] }))).toBe('ok');
  });

  it.each([
    ['null', null],
    ['a string', 'manifest'],
    ['an array', []],
  ])('rejects a manifest that is %s', (_case, json) => {
    expect(reasonFor(json)).toBe('manifest');
  });

  it.each(['entries', 'missing_files'])('rejects a manifest without the key %s', (key) => {
    const { [key]: _omitted, ...rest } = manifest();
    expect(reasonFor(rest)).toBe('manifest');
  });

  describe('field schema (reason manifest)', () => {
    it.each([
      ['a missing schema_version', { schema_version: undefined }],
      ['a negative schema_version', { schema_version: -1 }],
      ['a fractional schema_version', { schema_version: 1.5 }],
      ['a string schema_version', { schema_version: '1' }],
      ['a missing app', { app: undefined }],
      ['an empty app.id', { app: { id: '', version: '1' } }],
      ['an empty app.version', { app: { id: 'x', version: '' } }],
      ['a numeric app.version', { app: { id: 'x', version: 1 } }],
      ['a fractional created_at', { created_at: 1.5 }],
      ['a string created_at', { created_at: '2026-01-01' }],
      ['created_at above the limit', { created_at: 8.64e15 + 1 }],
      ['created_at below the limit', { created_at: -8.64e15 - 1 }],
      ['empty entries', { entries: [] }],
      ['entries that are not an array', { entries: {} }],
      ['missing missing_files', { missing_files: undefined }],
      ['a non-string missing file', { missing_files: [1] }],
      ['a non-string entry path', { entries: [{ ...database(), path: 1 }] }],
    ])('rejects %s', (_case, overrides) => {
      expect(reasonFor(manifest(overrides))).toBe('manifest');
    });

    it.each([
      ['created_at at the upper limit', { created_at: 8.64e15 }],
      ['created_at at the lower limit', { created_at: -8.64e15 }],
      ['created_at of 0', { created_at: 0 }],
      ['app.id of 255 characters', { app: { id: 'i'.repeat(255), version: '1' } }],
      ['app.version of 64 characters', { app: { id: 'x', version: 'v'.repeat(64) } }],
    ])('accepts %s', (_case, overrides) => {
      expect(reasonFor(manifest(overrides))).toBe('ok');
    });

    it.each([
      ['app.id of 256 characters', { app: { id: 'i'.repeat(256), version: '1' } }],
      ['app.version of 65 characters', { app: { id: 'x', version: 'v'.repeat(65) } }],
    ])('rejects %s', (_case, overrides) => {
      expect(reasonFor(manifest(overrides))).toBe('manifest');
    });

    // Zod 4.6.7 counts code points, not UTF-16 code units: an emoji outside the BMP is two code
    // units but one character. Pinned, so a Zod upgrade cannot tighten the v1 caps unnoticed.
    describe('caps count code points, not UTF-16 code units', () => {
      const EMOJI = '\u{1F3E0}';

      it('takes an emoji outside the BMP as one character', () => {
        expect(EMOJI).toHaveLength(2);
        expect([...EMOJI]).toHaveLength(1);
      });

      it.each([
        ['app.id of 255 emoji', { app: { id: EMOJI.repeat(255), version: '1' } }],
        ['app.version of 64 emoji', { app: { id: 'x', version: EMOJI.repeat(64) } }],
      ])('accepts %s', (_case, overrides) => {
        expect(reasonFor(manifest(overrides))).toBe('ok');
      });

      it.each([
        ['app.id of 256 emoji', { app: { id: EMOJI.repeat(256), version: '1' } }],
        ['app.version of 65 emoji', { app: { id: 'x', version: EMOJI.repeat(65) } }],
      ])('rejects %s', (_case, overrides) => {
        expect(reasonFor(manifest(overrides))).toBe('manifest');
      });
    });

    it.each([
      ['-1', -1],
      ['1.5', 1.5],
      ['2^53', 2 ** 53],
      ['a string', '1'],
      ['null', null],
    ])('rejects an entry size of %s', (_case, size) => {
      expect(reasonFor(manifest({ entries: [{ ...database(), size }] }))).toBe('manifest');
    });

    it('accepts an entry size of the largest safe integer', () => {
      const entries = [database(Number.MAX_SAFE_INTEGER)];
      expect(reasonFor(manifest({ entries }), Number.MAX_SAFE_INTEGER)).toBe('ok');
    });

    it.each([
      ['upper case', 'A'.repeat(64)],
      ['63 characters', 'a'.repeat(63)],
      ['65 characters', 'a'.repeat(65)],
      ['a non-hex character', `${'a'.repeat(63)}g`],
      ['a trailing line break', `${'a'.repeat(64)}\n`],
    ])('rejects a sha256 with %s', (_case, sha256) => {
      expect(reasonFor(manifest({ entries: [{ ...database(), sha256 }] }))).toBe('manifest');
    });
  });

  describe('caps', () => {
    const files = (count: number) =>
      Array.from({ length: count }, (_, index) => file(`files/p/${index}`));

    /** `items` behind a proxy that counts how many elements are read, to see whether Zod ran. */
    function countingElementReads<T>(items: T[]): { array: T[]; reads: () => number } {
      let reads = 0;
      const array = new Proxy(items, {
        get(target, key, receiver) {
          if (typeof key === 'string' && /^\d+$/.test(key)) reads += 1;
          return Reflect.get(target, key, receiver) as unknown;
        },
      });
      return { array, reads: () => reads };
    }

    it('validates 100,000 entries and rejects 100,001 before reading one', () => {
      const atCap = countingElementReads([database(), ...files(99_999)]);
      expect(reasonFor(manifest({ entries: atCap.array }))).toBe('ok');
      expect(atCap.reads()).toBeGreaterThan(0);

      const overCap = countingElementReads([database(), ...files(100_000)]);
      expect(reasonFor(manifest({ entries: overCap.array }))).toBe('manifest');
      expect(overCap.reads()).toBe(0);
    });

    it('validates 100,000 missing files and rejects 100,001 before reading one', () => {
      const missing = (count: number) => Array.from({ length: count }, (_, index) => `m/${index}`);
      const atCap = countingElementReads(missing(100_000));
      expect(reasonFor(manifest({ missing_files: atCap.array }))).toBe('ok');
      expect(atCap.reads()).toBeGreaterThan(0);

      const overCap = countingElementReads(missing(100_001));
      expect(reasonFor(manifest({ missing_files: overCap.array }))).toBe('manifest');
      expect(overCap.reads()).toBe(0);
    });

    it.each([
      ['1,000,000 empty entries', { entries: new Array<unknown>(1_000_000).fill({}) }],
      [
        '1,000,000 zeros in missing_files',
        { missing_files: new Array<unknown>(1_000_000).fill(0) },
      ],
    ])('rejects %s without reading an element', (_case, overrides) => {
      const [key, items] = Object.entries(overrides)[0] ?? ['', []];
      const counted = countingElementReads(items);
      expect(reasonFor(manifest({ [key]: counted.array }))).toBe('manifest');
      expect(counted.reads()).toBe(0);
    });

    // Under the caps, but Zod would collect one issue per element and overflow the stack.
    const nested = () => Array.from({ length: 40 }, () => [0]);
    it.each([
      ['100,000 empty entries', { entries: new Array<unknown>(100_000).fill({}) }],
      [
        '100,000 entries with nested 40-element arrays',
        {
          entries: Array.from({ length: 100_000 }, () => ({
            path: nested(),
            size: nested(),
            sha256: nested(),
          })),
        },
      ],
      ['100,000 zeros in missing_files', { missing_files: new Array<unknown>(100_000).fill(0) }],
    ])('rejects %s without throwing', (_case, overrides) => {
      expect(() => readManifestV1(manifest(overrides), Number.MAX_SAFE_INTEGER)).not.toThrow();
      expect(reasonFor(manifest(overrides))).toBe('manifest');
    });

    it('stops checking entries at the first invalid one', () => {
      const counted = countingElementReads<unknown>([database(), {}, ...files(1_000)]);
      expect(reasonFor(manifest({ entries: counted.array }))).toBe('manifest');
      expect(counted.reads()).toBe(2);
    });

    it('stops checking missing files at the first invalid one', () => {
      const counted = countingElementReads<unknown>(['m/0', 1, ...files(1_000)]);
      expect(reasonFor(manifest({ missing_files: counted.array }))).toBe('manifest');
      expect(counted.reads()).toBe(2);
    });

    const storedPath = (length: number) => `${'a'.repeat(100)}/${'b'.repeat(length - 101)}`;

    it('accepts an entry path of 206 characters and rejects 207', () => {
      const atCap = `files/${storedPath(200)}`;
      expect(atCap).toHaveLength(206);
      expect(reasonFor(manifest({ entries: [database(), file(atCap)] }))).toBe('ok');
      const overCap = `files/${storedPath(201)}`;
      expect(reasonFor(manifest({ entries: [database(), file(overCap)] }))).toBe('manifest');
    });

    it('accepts a missing file of 200 characters and rejects 201', () => {
      expect(reasonFor(manifest({ missing_files: [storedPath(200)] }))).toBe('ok');
      expect(reasonFor(manifest({ missing_files: [storedPath(201)] }))).toBe('manifest');
    });
  });

  describe('a schema that throws', () => {
    /** A manifest whose `format` getter throws `error`, standing in for an engine stack overflow. */
    const throwingManifest = (error: Error) => {
      const json = manifest();
      Object.defineProperty(json, 'format', {
        enumerable: true,
        get: () => {
          throw error;
        },
      });
      return json;
    };

    it('maps a RangeError to reason manifest', () => {
      expect(reasonFor(throwingManifest(new RangeError('Maximum call stack size exceeded')))).toBe(
        'manifest',
      );
    });

    it('rethrows any other error', () => {
      const bug = new TypeError('a bug');
      expect(() => readManifestV1(throwingManifest(bug), 0)).toThrow(bug);
    });
  });

  describe('entry order and paths', () => {
    it.each([
      ['database.sqlite is missing', [file(`files/${PHOTO}`)]],
      ['database.sqlite is second', [file(`files/${PHOTO}`), database()]],
      ['database.sqlite appears twice', [database(), database()]],
      ['a file path repeats', [database(), file(`files/${PHOTO}`), file(`files/${PHOTO}`)]],
    ])('rejects with reason manifest when %s', (_case, entries) => {
      expect(reasonFor(manifest({ entries }))).toBe('manifest');
    });

    // R2 would fail such a backup anyway: a restore creates every entry as a regular file.
    it.each([
      ['a path is a file and a folder', ['files/photo/a', 'files/photo/a/b']],
      ['a path is a folder and a file', ['files/photo/a/b', 'files/photo/a']],
      ['a file is an inner folder', ['files/photo/a/b/c.jpg', 'files/photo/a/b']],
      ['a file lies deep below another', ['files/photo/a', 'files/photo/a/b/c/d.jpg']],
    ])('rejects with reason path when %s', (_case, paths) => {
      const entries = [database(), ...paths.map((path) => file(path))];
      expect(reasonFor(manifest({ entries }))).toBe('path');
    });

    it('accepts entry paths that only start alike', () => {
      const paths = ['files/photo/a.jpg', 'files/photo/ab', 'files/photo/a-b/c.jpg'];
      const entries = [database(), ...paths.map((path) => file(path)), file('files/photo/a/b')];
      expect(reasonFor(manifest({ entries }))).toBe('ok');
    });

    it.each([
      ['no files/ prefix', PHOTO],
      ['the prefix without a path', 'files/'],
      ['a `..` segment', 'files/../home.db'],
      ['upper case', 'files/Photo/a.jpg'],
      ['a backslash', 'files/photo\\a.jpg'],
      ['an empty path', ''],
      ['another root entry', 'home.db-wal'],
    ])('rejects with reason path an entry with %s', (_case, path) => {
      expect(reasonFor(manifest({ entries: [database(), file(path)] }))).toBe('path');
    });
  });

  describe('missing_files', () => {
    it.each([
      ['an invalid path', ['../a']],
      ['an empty path', ['']],
      ['a leading `/`', ['/pdf/a.pdf']],
    ])('rejects with reason path %s', (_case, missingFiles) => {
      expect(reasonFor(manifest({ missing_files: missingFiles }))).toBe('path');
    });

    // A restore never creates a missing file, so such a backup restores; rejecting it would
    // tighten the permanent v1 rules (decision of the `architect` on #57).
    it.each([
      ['below a present file', ['files/photo/a'], ['photo/a/b.jpg']],
      ['above a present file', ['files/photo/a/b.jpg'], ['photo/a']],
      ['above and below each other', [], ['photo/a', 'photo/a/b.jpg']],
    ])('accepts a missing file %s', (_case, present, missingFiles) => {
      const entries = [database(), ...present.map((path) => file(path))];
      expect(reasonFor(manifest({ entries, missing_files: missingFiles }))).toBe('ok');
    });

    it.each([
      ['a duplicate', ['pdf/a.pdf', 'pdf/a.pdf']],
      ['a path that is also an entry', [PHOTO]],
    ])('rejects with reason manifest %s', (_case, missingFiles) => {
      expect(reasonFor(manifest({ missing_files: missingFiles }))).toBe('manifest');
    });
  });

  describe('sizes against the picked file', () => {
    it('accepts entries whose sizes add up to exactly the file size', () => {
      expect(reasonFor(manifest(), 6144)).toBe('ok');
    });

    it('rejects entries whose sizes add up to more than the file size', () => {
      expect(reasonFor(manifest(), 6143)).toBe('size');
    });

    it('rejects two entries of the largest safe integer without overflowing', () => {
      const entries = [
        database(Number.MAX_SAFE_INTEGER),
        file(`files/${PHOTO}`, Number.MAX_SAFE_INTEGER),
      ];
      expect(reasonFor(manifest({ entries }), Number.MAX_SAFE_INTEGER)).toBe('size');
    });

    it('accepts an empty database entry in an empty file', () => {
      expect(reasonFor(manifest({ entries: [database(0)] }), 0)).toBe('ok');
    });
  });
});
