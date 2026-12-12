import { afterEach, describe, expect, it, vi } from 'vitest';
import { bundledMigrations } from '../migrations/bundle.generated';
import type { BackupTooLargeDetail } from './errors';
import { MANIFEST_MAX_BYTES, MAX_ENTRIES, MAX_MISSING_FILES, TIMESTAMP_LIMIT } from './format';
import { readBackupManifest, readManifest } from './manifest';
import type { BackupManifest } from './manifest-types';
import {
  checkBackupManifestCaps,
  encodeBackupManifest,
  InvalidBackupAppError,
  InvalidManifestDigestError,
  InvalidManifestPathError,
  InvalidManifestSizeError,
  isManifestOf,
  ManifestPathOverlapError,
  measureBackupManifest,
  ManifestRoundTripError,
  type BackupManifestInput,
  type ManifestCapsSnapshot,
} from './manifest-writer';

const DIGEST_A = 'a'.repeat(64);
const DIGEST_B = '0123456789abcdef'.repeat(4);
const APP = { id: 'de.nordbriselabs.wallory', version: '1.0.0' };
const CREATED_AT = 1_798_761_600_000;
const DATABASE_SIZE = 1_048_576;
const PHOTO_SIZE = 1_834_201;
const PHOTO = 'photo/0194f3a2-7c1e-7abc-8def-0123456789ab.jpg';
const DOCUMENT = 'document/0194f3a2-7c1e-7abc-8def-0123456789ac.pdf';
const APP_SCHEMA_VERSION = Math.max(...bundledMigrations.map((migration) => migration.version));

const DATABASE_ENTRY = { path: 'database.sqlite', size: DATABASE_SIZE, sha256: DIGEST_A };
const PHOTO_ENTRY = { path: `files/${PHOTO}`, size: PHOTO_SIZE, sha256: DIGEST_B };

/** App fields of the most characters, with every sign their patterns allow. */
const LONGEST_APP = {
  id: `de.nordbrise_labs-${'x'.repeat(237)}`,
  version: `1.0.0-beta.1+${'9'.repeat(51)}`,
};

/** A synthetic manifest input: the database, one photo and one missing document. */
function input(overrides: Partial<BackupManifestInput> = {}): BackupManifestInput {
  return {
    schemaVersion: 3,
    createdAt: CREATED_AT,
    app: APP,
    entries: [DATABASE_ENTRY, PHOTO_ENTRY],
    missingFiles: [DOCUMENT],
    ...overrides,
  };
}

/** A snapshot with `files` present and `missing` missing files under short paths. */
function snapshot({ files = 0, missing = 0 } = {}): ManifestCapsSnapshot {
  return {
    schemaVersion: 3,
    createdAt: CREATED_AT,
    files: Array.from({ length: files }, (_, index) => ({
      storedPath: `photo/${index}.jpg`,
      size: 1,
    })),
    missingFiles: Array.from({ length: missing }, (_, index) => `document/${index}.pdf`),
  };
}

/** What the app writes for `of` after hashing (B6): the database first, then its files. */
function hashed(of: ManifestCapsSnapshot, app = APP): BackupManifestInput {
  return {
    schemaVersion: of.schemaVersion,
    createdAt: of.createdAt,
    app,
    entries: [
      { path: 'database.sqlite', size: DATABASE_SIZE, sha256: DIGEST_B },
      ...of.files.map(({ storedPath, size }) => ({
        path: `files/${storedPath}`,
        size,
        sha256: DIGEST_B,
      })),
    ],
    missingFiles: of.missingFiles,
  };
}

/** A snapshot with these present and missing stored paths, and the input hashed from it. */
function withFiles(present: readonly string[], missing: readonly string[] = []) {
  const of: ManifestCapsSnapshot = {
    ...snapshot(),
    files: present.map((storedPath) => ({ storedPath, size: 1 })),
    missingFiles: missing,
  };
  return { of, input: hashed(of) };
}

/** A stored file path of 200 bytes, the most the path rule allows, unique by `index`. */
function longStoredPath(index: number): string {
  // Two segments of 100 and 99 bytes, the index at the start of the first.
  return `${String(index).padStart(8, '0')}${'a'.repeat(92)}/${'b'.repeat(99)}`;
}

type Encoded = ReturnType<typeof encodeBackupManifest>;

function bytesOf(result: Encoded): Uint8Array {
  if (!result.ok) throw new Error(`expected bytes, got ${JSON.stringify(result.error)}`);
  return result.value;
}

/** Decodes as UTF-8, failing on any byte sequence that is not well-formed. */
const decode = (bytes: Uint8Array) => new TextDecoder('utf-8', { fatal: true }).decode(bytes);

/** The error `run` throws, or null if it returns. */
function catchError(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  return null;
}

/**
 * The error `run` throws, and how often it called `JSON.stringify` before: zero means it refused
 * before building any manifest text.
 */
function refusal(run: () => unknown): { readonly thrown: unknown; readonly texts: number } {
  const stringify = vi.spyOn(JSON, 'stringify');
  const thrown = catchError(run);
  const texts = stringify.mock.calls.length;
  stringify.mockRestore();
  return { thrown, texts };
}

const tooLarge = (
  cap: BackupTooLargeDetail['cap'],
  actual: number,
  limit: number,
): BackupTooLargeDetail => ({ code: 'backup-too-large', cap, actual, limit });

afterEach(() => {
  vi.restoreAllMocks();
});

describe('encodeBackupManifest', () => {
  describe('format v1 (P6-1)', () => {
    it('writes the fields of format v1 in their order, snake_case and without spaces', () => {
      expect(decode(bytesOf(encodeBackupManifest(input())))).toBe(
        '{"format":"nordbrise-home-backup","format_version":1,"schema_version":3,' +
          '"app":{"id":"de.nordbriselabs.wallory","version":"1.0.0"},"created_at":1798761600000,' +
          `"entries":[{"path":"database.sqlite","size":1048576,"sha256":"${DIGEST_A}"},` +
          `{"path":"files/${PHOTO}","size":1834201,"sha256":"${DIGEST_B}"}],` +
          `"missing_files":["${DOCUMENT}"]}`,
      );
    });

    it('reads back through readManifest as the same values', () => {
      const bytes = bytesOf(encodeBackupManifest(input()));
      const verdict = readManifest(bytes, {
        fileSize: DATABASE_SIZE + PHOTO_SIZE,
        appSchemaVersion: 3,
      });
      expect(verdict).toStrictEqual({
        ok: true,
        value: { kind: 'current', manifest: { formatVersion: 1, ...input() } },
      });
    });

    it('gives identical bytes for equal input, whatever order its keys were set in', () => {
      const reordered: BackupManifestInput = {
        missingFiles: [DOCUMENT],
        entries: [
          { sha256: DIGEST_A, size: DATABASE_SIZE, path: 'database.sqlite' },
          { size: PHOTO_SIZE, sha256: DIGEST_B, path: `files/${PHOTO}` },
        ],
        app: { version: '1.0.0', id: 'de.nordbriselabs.wallory' },
        createdAt: CREATED_AT,
        schemaVersion: 3,
      };
      expect(bytesOf(encodeBackupManifest(reordered))).toStrictEqual(
        bytesOf(encodeBackupManifest(input())),
      );
    });

    it("writes only the format's fields, whatever else the input's objects carry", () => {
      const withExtras = {
        ...input(),
        checks: 'full',
        databasePath: '/data/backup-work/database.sqlite',
        app: { ...APP, deviceId: 'device-1' },
        entries: [
          { ...DATABASE_ENTRY, crc32: 7 },
          { ...PHOTO_ENTRY, storedPath: PHOTO },
        ],
      };
      expect(decode(bytesOf(encodeBackupManifest(withExtras)))).toBe(
        decode(bytesOf(encodeBackupManifest(input()))),
      );
    });

    it('writes an empty missing_files list', () => {
      const text = decode(bytesOf(encodeBackupManifest(input({ missingFiles: [] }))));
      expect(text.endsWith('"missing_files":[]}')).toBe(true);
    });
  });

  describe('text encoding (P6-3)', () => {
    it('writes only ASCII: every byte of a full manifest is below 0x80', () => {
      const full = input({
        app: LONGEST_APP,
        entries: [
          { ...DATABASE_ENTRY, size: Number.MAX_SAFE_INTEGER - PHOTO_SIZE },
          PHOTO_ENTRY,
          { ...PHOTO_ENTRY, path: `files/${longStoredPath(0)}`, size: 0 },
        ],
        missingFiles: [DOCUMENT, longStoredPath(1)],
      });
      const bytes = bytesOf(encodeBackupManifest(full));
      expect(bytes.length).toBeGreaterThan(1_000);
      expect(bytes.every((byte) => byte < 0x80)).toBe(true);
    });
  });

  describe('any schema version, as a safe-mode backup has', () => {
    // A safe-mode backup keeps the schema of the database it copies, older or newer than the app's.
    it.each([
      ['0', 0, { ok: true, kind: 'needs-migration' }],
      ['one above the app', APP_SCHEMA_VERSION + 1, { ok: false, code: 'backup-newer' }],
    ])('writes schema version %s, whatever the app schema version is', (_case, version, read) => {
      const bytes = bytesOf(encodeBackupManifest(input({ schemaVersion: version })));
      const verdict = readBackupManifest(bytes, { fileSize: DATABASE_SIZE + PHOTO_SIZE });
      expect(
        verdict.ok
          ? { ok: true, kind: verdict.value.kind }
          : { ok: false, code: verdict.error.code },
      ).toStrictEqual(read);
      expect(
        checkBackupManifestCaps({ ...snapshot(), schemaVersion: version }, APP, DATABASE_SIZE),
      ).toBeNull();
    });
  });

  describe('app fields: plain ASCII only', () => {
    const refusedTexts: readonly (readonly [string, string])[] = [
      ['the empty text', ''],
      ['a non-ASCII letter', '1.0\u00e4'],
      ['a lone surrogate', '1.0\ud800'],
      ['a space', '1.0 beta'],
      ['a control character (BEL)', '1.0\u0007'],
      ['NUL', '1.0\u0000'],
      ['a line break', '1.0\n'],
      ['a bidi override (U+202E)', '1.0\u202e'],
      ['a line separator (U+2028)', '1.0\u2028'],
      ['a zero-width space (U+200B)', '1.0\u200b'],
      ['a byte order mark (U+FEFF)', '\ufeff1.0'],
      ['a build number in parentheses', '1.0.0 (42)'],
      ['a leading dot', '.1.0'],
    ];
    const refusedApps = (['id', 'version'] as const).flatMap((field) =>
      refusedTexts.map(([label, text]) => [field, label, { ...APP, [field]: text }] as const),
    );

    it.each(refusedApps)('refuses app.%s with %s before any text', (_field, _label, app) => {
      for (const run of [
        () => encodeBackupManifest(input({ app })),
        () => checkBackupManifestCaps(snapshot(), app, DATABASE_SIZE),
      ]) {
        const { thrown, texts } = refusal(run);
        expect(thrown).toBeInstanceOf(InvalidBackupAppError);
        expect(texts).toBe(0);
      }
    });

    it.each([
      ['an app.id of 256 characters', { ...APP, id: 'a'.repeat(256) }],
      ['an app.version of 65 characters', { ...APP, version: '1'.repeat(65) }],
      ['a "+" in app.id', { ...APP, id: 'de.nordbriselabs.wallory+dev' }],
      ['a "_" in app.version', { ...APP, version: '1.0_0' }],
    ])('refuses %s in both functions', (_case, app) => {
      expect(() => encodeBackupManifest(input({ app }))).toThrow(InvalidBackupAppError);
      expect(() => checkBackupManifestCaps(snapshot(), app, DATABASE_SIZE)).toThrow(
        InvalidBackupAppError,
      );
    });

    it('accepts app fields of the most characters with every allowed sign', () => {
      const bytes = bytesOf(encodeBackupManifest(input({ app: LONGEST_APP })));
      const verdict = readManifest(bytes, {
        fileSize: Number.MAX_SAFE_INTEGER,
        appSchemaVersion: 3,
      });
      expect(verdict.ok && verdict.value.manifest.app).toStrictEqual(LONGEST_APP);
      expect(checkBackupManifestCaps(snapshot(), LONGEST_APP, DATABASE_SIZE)).toBeNull();
    });
  });

  describe('paths, checked before any text', () => {
    it.each<[string, Partial<BackupManifestInput>]>([
      ['no entries', { entries: [] }],
      ['no database entry first', { entries: [PHOTO_ENTRY, DATABASE_ENTRY] }],
      [
        'a second database entry',
        { entries: [DATABASE_ENTRY, { ...PHOTO_ENTRY, path: 'database.sqlite' }] },
      ],
      [
        'a file entry outside files/',
        { entries: [DATABASE_ENTRY, { ...PHOTO_ENTRY, path: PHOTO }] },
      ],
      [
        'an entry path outside the path rule',
        { entries: [DATABASE_ENTRY, { ...PHOTO_ENTRY, path: 'files/Photo/A.jpg' }] },
      ],
      [
        'an entry path of a million characters',
        { entries: [DATABASE_ENTRY, { ...PHOTO_ENTRY, path: `files/${'a'.repeat(1_000_000)}` }] },
      ],
      ['a missing file outside the path rule', { missingFiles: ['../home.db'] }],
    ])('encodeBackupManifest refuses %s before any text', (_case, overrides) => {
      const { thrown, texts } = refusal(() => encodeBackupManifest(input(overrides)));
      expect(thrown).toBeInstanceOf(InvalidManifestPathError);
      expect(texts).toBe(0);
    });

    it.each<[string, ManifestCapsSnapshot]>([
      [
        'a file path outside the path rule',
        { ...snapshot(), files: [{ storedPath: 'Photo/A.jpg', size: 1 }] },
      ],
      [
        'a file path of a million characters',
        { ...snapshot(), files: [{ storedPath: 'a'.repeat(1_000_000), size: 1 }] },
      ],
      ['a missing file outside the path rule', { ...snapshot(), missingFiles: ['../home.db'] }],
    ])('checkBackupManifestCaps refuses %s before any text', (_case, of) => {
      const { thrown, texts } = refusal(() => checkBackupManifestCaps(of, APP, DATABASE_SIZE));
      expect(thrown).toBeInstanceOf(InvalidManifestPathError);
      expect(texts).toBe(0);
    });
  });

  describe('a present file and a folder at one path', () => {
    it.each<[string, string[]]>([
      ['two present files', ['photo/a', 'photo/a/b.jpg']],
      ['a folder two levels up', ['photo/x/y/z.jpg', 'photo']],
      [
        'paths that sort between the two',
        ['photo/a', 'photo/a-b.jpg', 'photo/a.jpg', 'photo/a/b.jpg'],
      ],
    ])('refuses %s in both functions', (_case, present) => {
      const { of, input: hashedInput } = withFiles(present);
      expect(() => encodeBackupManifest(hashedInput)).toThrow(ManifestPathOverlapError);
      expect(() => checkBackupManifestCaps(of, APP, DATABASE_SIZE)).toThrow(
        ManifestPathOverlapError,
      );
    });

    // A missing file is never created, so a restore completes such a backup; every later backup
    // of that data must still work.
    it.each<[string, string[], string[]]>([
      ['a present file and a missing file below it', ['photo/a'], ['photo/a/b.jpg']],
      ['a missing file and a present file below it', ['photo/a/b.jpg'], ['photo/a']],
      ['two missing files', [], ['photo/a', 'photo/a/b.jpg']],
    ])('accepts %s, as a restore can leave it', (_case, present, missing) => {
      const { of, input: hashedInput } = withFiles(present, missing);
      expect(checkBackupManifestCaps(of, APP, DATABASE_SIZE)).toBeNull();
      const bytes = bytesOf(encodeBackupManifest(hashedInput));
      const verdict = readManifest(bytes, {
        fileSize: Number.MAX_SAFE_INTEGER,
        appSchemaVersion: 3,
      });
      expect(verdict.ok && verdict.value.kind).toBe('current');
    });

    it('accepts paths that only start alike', () => {
      const { of, input: hashedInput } = withFiles(
        ['photo/a.jpg', 'photo/ab', 'photo/a-b/c.jpg', 'photo/a/b.jpg'],
        ['photo/a/c.jpg', 'photo/abc/d.jpg'],
      );
      expect(encodeBackupManifest(hashedInput).ok).toBe(true);
      expect(checkBackupManifestCaps(of, APP, DATABASE_SIZE)).toBeNull();
    });
  });

  describe('digests and sizes, checked before any text', () => {
    it.each<[string, string]>([
      ['20,000,000 characters', 'a'.repeat(20_000_000)],
      ['128 characters', 'a'.repeat(128)],
      ['upper-case hex', 'A'.repeat(64)],
    ])('refuses a digest of %s instead of measuring the text', (_case, sha256) => {
      const { thrown, texts } = refusal(() =>
        encodeBackupManifest(input({ entries: [DATABASE_ENTRY, { ...PHOTO_ENTRY, sha256 }] })),
      );
      expect(thrown).toBeInstanceOf(InvalidManifestDigestError);
      expect(texts).toBe(0);
    });

    it.each<[string, number]>([
      ['NaN', Number.NaN],
      ['-1', -1],
      ['a fraction', 1.5],
      ['beyond the safe integer range', Number.MAX_SAFE_INTEGER + 1],
    ])('refuses a database or file size of %s in both functions', (_case, size) => {
      for (const run of [
        () => encodeBackupManifest(input({ entries: [{ ...DATABASE_ENTRY, size }, PHOTO_ENTRY] })),
        () => encodeBackupManifest(input({ entries: [DATABASE_ENTRY, { ...PHOTO_ENTRY, size }] })),
        () => checkBackupManifestCaps(snapshot(), APP, size),
        () =>
          checkBackupManifestCaps(
            { ...snapshot(), files: [{ storedPath: PHOTO, size }] },
            APP,
            DATABASE_SIZE,
          ),
      ]) {
        const { thrown, texts } = refusal(run);
        expect(thrown).toBeInstanceOf(InvalidManifestSizeError);
        expect(texts).toBe(0);
      }
    });
  });

  describe('other rules of format v1, caught by the read-back', () => {
    it.each<[string, Partial<BackupManifestInput>]>([
      ['a path twice', { entries: [DATABASE_ENTRY, PHOTO_ENTRY, PHOTO_ENTRY] }],
      ['a missing file that is also an entry', { missingFiles: [PHOTO] }],
      ['a missing file twice', { missingFiles: [DOCUMENT, DOCUMENT] }],
      [
        'sizes beyond the safe integer range in total',
        {
          entries: [
            { ...DATABASE_ENTRY, size: Number.MAX_SAFE_INTEGER },
            { ...PHOTO_ENTRY, size: 1 },
          ],
        },
      ],
      ['a negative schema version', { schemaVersion: -1 }],
      ['a fractional schema version', { schemaVersion: 2.5 }],
      ['a created_at beyond the timestamp limit', { createdAt: TIMESTAMP_LIMIT + 1 }],
      ['a created_at that is no number', { createdAt: Number.NaN }],
    ])('throws for %s instead of returning a manifest', (_case, overrides) => {
      expect(() => encodeBackupManifest(input(overrides))).toThrow(ManifestRoundTripError);
    });
  });

  describe('internal errors', () => {
    it.each<[string, () => unknown, Record<string, string>]>([
      [
        'InvalidBackupAppError',
        () => encodeBackupManifest(input({ app: { ...APP, version: 'secret value' } })),
        {
          name: 'InvalidBackupAppError',
          code: 'invalidBackupApp',
          message: 'app.id and app.version must match the patterns of app-fields.ts',
        },
      ],
      [
        'InvalidManifestPathError',
        () => encodeBackupManifest(input({ missingFiles: ['Secret/Value.jpg'] })),
        {
          name: 'InvalidManifestPathError',
          code: 'invalidManifestPath',
          message: 'a backup manifest path breaks the path rule or the order of the entries',
        },
      ],
      [
        'ManifestPathOverlapError',
        () => encodeBackupManifest(withFiles(['secret', 'secret/value.jpg']).input),
        {
          name: 'ManifestPathOverlapError',
          code: 'manifestPathOverlap',
          message: 'a stored file path of the backup names a folder of another',
        },
      ],
      [
        'InvalidManifestSizeError',
        () => encodeBackupManifest(input({ entries: [{ ...DATABASE_ENTRY, size: -7 }] })),
        {
          name: 'InvalidManifestSizeError',
          code: 'invalidManifestSize',
          message: 'every backup entry size must be a non-negative safe integer',
        },
      ],
      [
        'InvalidManifestDigestError',
        () => encodeBackupManifest(input({ entries: [{ ...DATABASE_ENTRY, sha256: 'secret' }] })),
        {
          name: 'InvalidManifestDigestError',
          code: 'invalidManifestDigest',
          message: 'every backup entry digest must be 64 lower-case hex characters',
        },
      ],
      [
        'ManifestRoundTripError',
        () => encodeBackupManifest(input({ missingFiles: [PHOTO] })),
        {
          name: 'ManifestRoundTripError',
          code: 'manifestRoundTripFailed',
          message: 'the written backup manifest does not read back as its input',
        },
      ],
    ])('%s holds a fixed message and no value of the input', (_case, run, expected) => {
      expect(catchError(run)).toMatchObject(expected);
    });
  });
});

describe('measureBackupManifest', () => {
  /** One present photo of `size` bytes, and the input hashed from it. */
  function sized(size: number) {
    const of: ManifestCapsSnapshot = { ...snapshot(), files: [{ storedPath: PHOTO, size }] };
    return { of, input: hashed(of) };
  }

  it.each([
    ['no files', withFiles([])],
    ['a photo and a missing document', withFiles([PHOTO], [DOCUMENT])],
    ['a file of a size with many digits', sized(Number.MAX_SAFE_INTEGER - DATABASE_SIZE)],
  ])(
    'predicts the exact size encodeBackupManifest writes for %s',
    (_case, { of, input: hashedInput }) => {
      const written = bytesOf(encodeBackupManifest(hashedInput)).length;
      expect(measureBackupManifest(of, APP, DATABASE_SIZE)).toStrictEqual({
        ok: true,
        value: written,
      });
    },
  );

  it('agrees with checkBackupManifestCaps on a cap', () => {
    const overCap = snapshot({ missing: MAX_MISSING_FILES + 1 });
    const error = tooLarge('missing-files', 100_001, 100_000);
    expect(measureBackupManifest(overCap, APP, DATABASE_SIZE)).toStrictEqual({ ok: false, error });
    expect(checkBackupManifestCaps(overCap, APP, DATABASE_SIZE)).toStrictEqual(error);
  });

  it('refuses what checkBackupManifestCaps refuses', () => {
    expect(() =>
      measureBackupManifest(snapshot(), { id: 'wallory', version: '0.1.0 (42)' }, DATABASE_SIZE),
    ).toThrow(InvalidBackupAppError);
    expect(() => measureBackupManifest(snapshot(), APP, -1)).toThrow(InvalidManifestSizeError);
  });
});

describe('isManifestOf', () => {
  const readBack: BackupManifest = { formatVersion: 1, ...input() };

  it('holds for the manifest read back from the input', () => {
    expect(isManifestOf(readBack, input())).toBe(true);
  });

  it.each<[string, Partial<BackupManifest>]>([
    ['another format version', { formatVersion: 2 }],
    ['another schema version', { schemaVersion: 2 }],
    ['another created_at', { createdAt: CREATED_AT + 1 }],
    ['another app.id', { app: { ...APP, id: 'de.nordbriselabs.other' } }],
    ['another app.version', { app: { ...APP, version: '1.0.1' } }],
    ['one entry less', { entries: [DATABASE_ENTRY] }],
    ['another entry path', { entries: [DATABASE_ENTRY, { ...PHOTO_ENTRY, path: 'files/x.jpg' }] }],
    ['another entry size', { entries: [DATABASE_ENTRY, { ...PHOTO_ENTRY, size: 1 }] }],
    ['another digest', { entries: [DATABASE_ENTRY, { ...PHOTO_ENTRY, sha256: DIGEST_A }] }],
    ['no missing file', { missingFiles: [] }],
    ['another missing file', { missingFiles: ['document/other.pdf'] }],
  ])('fails for %s', (_case, change) => {
    expect(isManifestOf({ ...readBack, ...change }, input())).toBe(false);
  });
});

// These tests write and read back manifests of 100,000 entries and of 16 MiB, about a second each
// on Node and several under coverage while the other test files run in parallel.
const AT_CAP_TIMEOUT_MS = 30_000;

describe('caps (P6-2)', { timeout: AT_CAP_TIMEOUT_MS }, () => {
  it('accepts 100,000 entries and refuses 100,001 before any text', () => {
    const atCap = snapshot({ files: MAX_ENTRIES - 1 });
    expect(checkBackupManifestCaps(atCap, APP, DATABASE_SIZE)).toBeNull();
    expect(encodeBackupManifest(hashed(atCap)).ok).toBe(true);

    const overCap = snapshot({ files: MAX_ENTRIES });
    const error = tooLarge('entries', 100_001, 100_000);
    expect(checkBackupManifestCaps(overCap, APP, DATABASE_SIZE)).toStrictEqual(error);
    const stringify = vi.spyOn(JSON, 'stringify');
    const result = encodeBackupManifest(hashed(overCap));
    expect(stringify).not.toHaveBeenCalled();
    expect(result).toStrictEqual({ ok: false, error });
  });

  it('accepts 100,000 missing files and refuses 100,001', () => {
    const atCap = snapshot({ missing: MAX_MISSING_FILES });
    expect(checkBackupManifestCaps(atCap, APP, DATABASE_SIZE)).toBeNull();
    expect(encodeBackupManifest(hashed(atCap)).ok).toBe(true);

    const overCap = snapshot({ missing: MAX_MISSING_FILES + 1 });
    const error = tooLarge('missing-files', 100_001, 100_000);
    expect(checkBackupManifestCaps(overCap, APP, DATABASE_SIZE)).toStrictEqual(error);
    expect(encodeBackupManifest(hashed(overCap))).toStrictEqual({ ok: false, error });
  });

  function longPathSnapshot(files: number): ManifestCapsSnapshot {
    return {
      ...snapshot(),
      files: Array.from({ length: files }, (_, index) => ({
        storedPath: longStoredPath(index),
        size: 1,
      })),
    };
  }

  /**
   * A snapshot with long paths and an app whose manifest takes exactly `MANIFEST_MAX_BYTES`:
   * files up to the cap, then the rest made up by the length of `app.id` and `app.version`.
   */
  function snapshotAtByteCap(): { of: ManifestCapsSnapshot; app: BackupManifestInput['app'] } {
    const shortApp = { id: 'a', version: '1' };
    const bytesWith = (files: number) =>
      bytesOf(encodeBackupManifest(hashed(longPathSnapshot(files), shortApp))).length;
    const base = bytesWith(0);
    const perFile = bytesWith(1) - base;
    const files = Math.floor((MANIFEST_MAX_BYTES - base) / perFile);
    const rest = MANIFEST_MAX_BYTES - base - files * perFile;
    // app.id can take 254 more characters and app.version 63, more than one file's bytes.
    const idPadding = Math.min(rest, 254);
    const app = { id: 'a'.repeat(1 + idPadding), version: '1'.repeat(1 + rest - idPadding) };
    return { of: longPathSnapshot(files), app };
  }

  it('accepts a manifest of exactly 16 MiB and refuses one byte more, predicting the size exactly', () => {
    const { of, app } = snapshotAtByteCap();
    expect(checkBackupManifestCaps(of, app, DATABASE_SIZE)).toBeNull();
    expect(bytesOf(encodeBackupManifest(hashed(of, app))).length).toBe(16_777_216);
    expect(measureBackupManifest(of, app, DATABASE_SIZE)).toStrictEqual({
      ok: true,
      value: 16_777_216,
    });

    const longer = { ...app, version: `${app.version}1` };
    const error = tooLarge('manifest-bytes', 16_777_217, 16_777_216);
    expect(checkBackupManifestCaps(of, longer, DATABASE_SIZE)).toStrictEqual(error);
    expect(encodeBackupManifest(hashed(of, longer))).toStrictEqual({ ok: false, error });
  });

  it('counts the digits of the database size', () => {
    const { of, app } = snapshotAtByteCap();
    expect(checkBackupManifestCaps(of, app, DATABASE_SIZE * 10)).toStrictEqual(
      tooLarge('manifest-bytes', 16_777_217, 16_777_216),
    );
  });

  it('reports the first cap exceeded, in the order entries, missing files, bytes', () => {
    const allOver = {
      ...longPathSnapshot(MAX_ENTRIES),
      missingFiles: Array.from({ length: MAX_MISSING_FILES + 1 }, (_, index) =>
        longStoredPath(index),
      ),
    };
    expect(checkBackupManifestCaps(allOver, APP, DATABASE_SIZE)).toMatchObject({ cap: 'entries' });

    const missingAndBytesOver = { ...allOver, files: [] };
    expect(checkBackupManifestCaps(missingAndBytesOver, APP, DATABASE_SIZE)).toMatchObject({
      cap: 'missing-files',
    });
  });
});
