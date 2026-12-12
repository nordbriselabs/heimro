import { afterEach, describe, expect, it, vi } from 'vitest';
import { bundledMigrations } from '../migrations/bundle.generated';
import type { BackupErrorDetail } from './errors';
import {
  readBackupManifest,
  readBackupManifestAtSchemaVersion,
  readManifest,
  type ManifestVerdict,
} from './manifest';

const HASH = 'a'.repeat(64);
const DATABASE_SIZE = 4096;
const BUNDLED_SCHEMA_VERSION = Math.max(...bundledMigrations.map((migration) => migration.version));

/** A valid synthetic v1 manifest; `overrides` replace top-level fields. */
function manifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    format: 'nordbrise-home-backup',
    format_version: 1,
    schema_version: 3,
    app: { id: 'de.nordbriselabs.wallory', version: '1.2.0' },
    created_at: 1_798_761_600_000,
    entries: [{ path: 'database.sqlite', size: DATABASE_SIZE, sha256: HASH }],
    missing_files: [],
    ...overrides,
  };
}

const bytesOf = (text: string) => new TextEncoder().encode(text);
const jsonBytes = (value: unknown) => bytesOf(JSON.stringify(value));

/** Reads `bytes` against schema version 3 in a file large enough for every entry. */
function read(bytes: Uint8Array, appSchemaVersion = 3) {
  return readManifest(bytes, { fileSize: 1_000_000, appSchemaVersion });
}

function errorOf(result: ReturnType<typeof read>): BackupErrorDetail {
  if (result.ok) throw new Error(`expected a failure, got ${result.value.kind}`);
  return result.error;
}

function verdictOf(result: ReturnType<typeof read>): ManifestVerdict {
  if (!result.ok) throw new Error(`expected a verdict, got ${JSON.stringify(result.error)}`);
  return result.value;
}

const CORRUPTED_MANIFEST = { code: 'backup-corrupted', reason: 'manifest' };
const NOT_RECOGNIZED = { code: 'backup-not-recognized' };

afterEach(() => {
  vi.restoreAllMocks();
});

describe('readManifest', () => {
  describe('verdict against the app schema version', () => {
    it('is current when the schema versions are equal', () => {
      const verdict = verdictOf(read(jsonBytes(manifest())));
      expect(verdict.kind).toBe('current');
      expect(verdict.manifest.schemaVersion).toBe(3);
    });

    it('needs a migration when the backup schema is older', () => {
      const verdict = verdictOf(read(jsonBytes(manifest({ schema_version: 1 })), 3));
      expect(verdict).toMatchObject({ kind: 'needs-migration', fromVersion: 1, toVersion: 3 });
    });

    it('is newer when the backup schema is newer', () => {
      expect(errorOf(read(jsonBytes(manifest({ schema_version: 4 }))))).toStrictEqual({
        code: 'backup-newer',
        formatVersion: 1,
        schemaVersion: 4,
        appVersion: '1.2.0',
      });
    });

    it('drops an app version from a newer v1 manifest that may not be shown', () => {
      const result = read(
        jsonBytes(manifest({ schema_version: 4, app: { id: 'x', version: '1.0‮' } })),
      );
      expect(errorOf(result)).toMatchObject({ code: 'backup-newer', appVersion: null });
    });
  });

  describe('newer format_version', () => {
    it('is newer even when every other field differs', () => {
      const future = {
        format: 'nordbrise-home-backup',
        format_version: 2,
        schema_version: 9,
        app: { version: '3.0.0+build.7' },
        payload: 'encrypted',
      };
      expect(errorOf(read(jsonBytes(future)))).toStrictEqual({
        code: 'backup-newer',
        formatVersion: 2,
        schemaVersion: 9,
        appVersion: '3.0.0+build.7',
      });
    });

    it('reports a missing schema_version and app as null', () => {
      const future = { format: 'nordbrise-home-backup', format_version: 7 };
      expect(errorOf(read(jsonBytes(future)))).toStrictEqual({
        code: 'backup-newer',
        formatVersion: 7,
        schemaVersion: null,
        appVersion: null,
      });
    });

    it.each([
      ['a negative schema_version', { schema_version: -1 }],
      ['a fractional schema_version', { schema_version: 1.5 }],
      ['a string schema_version', { schema_version: '9' }],
      ['an app that is not an object', { app: 'wallory' }],
      ['a numeric app.version', { app: { version: 3 } }],
      ['an app.version with a control character', { app: { version: '3.0\n' } }],
      ['an app.version with a space', { app: { version: '3 0' } }],
      ['an app.version of 65 characters', { app: { version: '1'.repeat(65) } }],
      ['an app.version starting with a dot', { app: { version: '.3' } }],
    ])('reads %s leniently as null', (_case, fields) => {
      const error = errorOf(
        read(jsonBytes({ format: 'nordbrise-home-backup', format_version: 2, ...fields })),
      );
      expect(error).toMatchObject({ code: 'backup-newer', formatVersion: 2 });
      const shown = 'schema_version' in fields ? 'schemaVersion' : 'appVersion';
      expect(error).toHaveProperty(shown, null);
    });

    it('keeps an app.version of exactly 64 characters', () => {
      const version = `1${'0'.repeat(63)}`;
      const error = errorOf(
        read(jsonBytes({ format: 'nordbrise-home-backup', format_version: 2, app: { version } })),
      );
      expect(error).toHaveProperty('appVersion', version);
    });
  });

  describe('foreign files (backup-not-recognized)', () => {
    it.each([
      ['another format', manifest({ format: 'something-else' })],
      ['support data', manifest({ format: 'nordbrise-home-support-data' })],
      ['a missing format', manifest({ format: undefined })],
      ['a format in other case', manifest({ format: 'Nordbrise-Home-Backup' })],
      ['an array', [manifest()]],
      ['null', null],
      ['a string', 'nordbrise-home-backup'],
      ['a number', 1],
    ])('rejects %s', (_case, value) => {
      expect(errorOf(read(jsonBytes(value)))).toStrictEqual(NOT_RECOGNIZED);
    });
  });

  describe('broken manifests (backup-corrupted, reason manifest)', () => {
    it.each([
      ['0', 0],
      ['-1', -1],
      ['1.5', 1.5],
      ['"1"', '1'],
      ['missing', undefined],
      ['null', null],
      ['above the safe integers', 2 ** 53],
    ])('rejects a format_version of %s', (_case, formatVersion) => {
      const result = read(jsonBytes(manifest({ format_version: formatVersion })));
      expect(errorOf(result)).toStrictEqual(CORRUPTED_MANIFEST);
    });

    it.each([
      ['not UTF-8', Uint8Array.of(0x7b, 0xc0, 0x80, 0x7d)],
      ['a byte order mark before the JSON', bytesOf(`﻿${JSON.stringify(manifest())}`)],
      ['not JSON', bytesOf('manifest')],
      ['truncated JSON', bytesOf(JSON.stringify(manifest()).slice(0, -1))],
      ['empty', new Uint8Array(0)],
    ])('rejects a manifest that is %s', (_case, bytes) => {
      expect(errorOf(read(bytes))).toStrictEqual(CORRUPTED_MANIFEST);
    });

    it('passes the reason of the v1 rules on', () => {
      const entries = [{ path: 'database.sqlite', size: DATABASE_SIZE, sha256: HASH }];
      const tooSmall = readManifest(jsonBytes(manifest({ entries })), {
        fileSize: DATABASE_SIZE - 1,
        appSchemaVersion: 3,
      });
      expect(errorOf(tooSmall)).toStrictEqual({ code: 'backup-corrupted', reason: 'size' });

      const badPath = manifest({ missing_files: ['../a'] });
      expect(errorOf(read(jsonBytes(badPath)))).toStrictEqual({
        code: 'backup-corrupted',
        reason: 'path',
      });
    });

    it('rejects a v1 manifest that fails the schema, not as newer', () => {
      const result = read(jsonBytes(manifest({ schema_version: 4, created_at: 'soon' })));
      expect(errorOf(result)).toStrictEqual(CORRUPTED_MANIFEST);
    });
  });

  describe('manifest size cap', () => {
    const CAP = 16 * 1024 * 1024;

    /** A valid manifest padded with spaces to exactly `length` bytes. */
    function padded(length: number): Uint8Array {
      const bytes = new Uint8Array(length).fill(0x20);
      bytes.set(jsonBytes(manifest()));
      return bytes;
    }

    it('reads a manifest of exactly 16 MiB', () => {
      expect(verdictOf(read(padded(CAP))).kind).toBe('current');
    });

    it('rejects a manifest of 16 MiB + 1 before decoding or parsing it', () => {
      const parse = vi.spyOn(JSON, 'parse');
      expect(errorOf(read(padded(CAP + 1)))).toStrictEqual(CORRUPTED_MANIFEST);
      expect(parse).not.toHaveBeenCalled();
    });
  });

  describe('untrusted input', () => {
    it('never puts a value from the manifest into the error', () => {
      const secret = `secret-${'x'.repeat(300)}`;
      const result = read(jsonBytes(manifest({ app: { id: secret, version: '1' } })));
      expect(errorOf(result)).toStrictEqual(CORRUPTED_MANIFEST);
      expect(JSON.stringify(result)).not.toContain('secret');
    });

    it('strips a __proto__ field without polluting any prototype', () => {
      const text = JSON.stringify(manifest()).replace(
        /^\{/,
        '{"__proto__":{"polluted":true},"app":{"id":"x","version":"1","__proto__":{"polluted":true}},',
      );
      const verdict = verdictOf(read(bytesOf(text)));
      expect(Object.getPrototypeOf(verdict.manifest)).toBe(Object.prototype);
      expect(Object.keys(verdict.manifest)).not.toContain('__proto__');
      expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    });

    it('ignores a deeply nested unknown field', () => {
      const depth = 5000;
      const text = JSON.stringify(manifest()).replace(
        /^\{/,
        `{"extra":${'['.repeat(depth)}${']'.repeat(depth)},`,
      );
      expect(verdictOf(read(bytesOf(text))).kind).toBe('current');
    });

    it('reports an engine nesting limit as a broken manifest', () => {
      vi.spyOn(JSON, 'parse').mockImplementation(() => {
        throw new RangeError('Maximum call stack size exceeded');
      });
      expect(errorOf(read(jsonBytes(manifest())))).toStrictEqual(CORRUPTED_MANIFEST);
    });

    it('rethrows an unexpected error from JSON.parse', () => {
      const bug = new TypeError('not a parse failure');
      vi.spyOn(JSON, 'parse').mockImplementation(() => {
        throw bug;
      });
      expect(() => read(jsonBytes(manifest()))).toThrow(bug);
    });
  });

  it.each([
    ['negative', -1],
    ['fractional', 1.5],
    ['above the safe integers', 2 ** 53],
    ['NaN', Number.NaN],
  ])('throws a RangeError for a %s fileSize', (_case, fileSize) => {
    expect(() => readManifest(jsonBytes(manifest()), { fileSize, appSchemaVersion: 3 })).toThrow(
      RangeError,
    );
  });
});

describe('readBackupManifest', () => {
  it('compares with the schema version of the bundled migrations', () => {
    const bytes = jsonBytes(manifest({ schema_version: BUNDLED_SCHEMA_VERSION }));
    const result = readBackupManifest(bytes, { fileSize: DATABASE_SIZE });
    expect(verdictOf(result).kind).toBe('current');
  });

  it('reads a backup from a newer schema version as newer', () => {
    const bytes = jsonBytes(manifest({ schema_version: BUNDLED_SCHEMA_VERSION + 1 }));
    const result = readBackupManifest(bytes, { fileSize: DATABASE_SIZE });
    expect(errorOf(result)).toMatchObject({
      code: 'backup-newer',
      schemaVersion: BUNDLED_SCHEMA_VERSION + 1,
    });
  });
});

describe('readBackupManifestAtSchemaVersion', () => {
  const NEWER = BUNDLED_SCHEMA_VERSION + 1;
  const newerBytes = jsonBytes(
    manifest({
      schema_version: NEWER,
      entries: [
        { path: 'database.sqlite', size: DATABASE_SIZE, sha256: HASH },
        { path: 'files/photo/a.jpg', size: 10, sha256: 'b'.repeat(64) },
      ],
      missing_files: ['document/r.pdf'],
    }),
  );

  // Safe mode with `database-newer-than-app`: the snapshot is newer than the app, and B8 still
  // needs the whole manifest to compare it with what it wrote.
  it('reads back every field of a manifest newer than the app', () => {
    expect(errorOf(readBackupManifest(newerBytes, { fileSize: DATABASE_SIZE + 10 })).code).toBe(
      'backup-newer',
    );

    const result = readBackupManifestAtSchemaVersion(newerBytes, {
      fileSize: DATABASE_SIZE + 10,
      schemaVersion: NEWER,
    });

    expect(result).toStrictEqual({
      ok: true,
      value: {
        formatVersion: 1,
        schemaVersion: NEWER,
        app: { id: 'de.nordbriselabs.wallory', version: '1.2.0' },
        createdAt: 1_798_761_600_000,
        entries: [
          { path: 'database.sqlite', size: DATABASE_SIZE, sha256: HASH },
          { path: 'files/photo/a.jpg', size: 10, sha256: 'b'.repeat(64) },
        ],
        missingFiles: ['document/r.pdf'],
      },
    });
  });

  // B8 wrote the manifest from the snapshot, so another schema version is a broken backup, not
  // one to migrate or to call newer.
  it.each([
    ['older', NEWER + 1],
    ['newer', BUNDLED_SCHEMA_VERSION],
  ])('fails as corrupted when the manifest schema is %s than the snapshot', (_case, version) => {
    const result = readBackupManifestAtSchemaVersion(newerBytes, {
      fileSize: DATABASE_SIZE + 10,
      schemaVersion: version,
    });
    expect(result).toStrictEqual({ ok: false, error: CORRUPTED_MANIFEST });
  });

  it('fails as corrupted for a format_version above the supported one', () => {
    const result = readBackupManifestAtSchemaVersion(
      jsonBytes(manifest({ format_version: 2, schema_version: NEWER })),
      { fileSize: DATABASE_SIZE, schemaVersion: NEWER },
    );
    expect(result).toStrictEqual({ ok: false, error: CORRUPTED_MANIFEST });
  });

  it('keeps every other rule of the format version', () => {
    const result = readBackupManifestAtSchemaVersion(newerBytes, {
      fileSize: DATABASE_SIZE + 9,
      schemaVersion: NEWER,
    });
    expect(result).toStrictEqual({
      ok: false,
      error: { code: 'backup-corrupted', reason: 'size' },
    });
  });

  it('passes on a failure other than backup-newer unchanged', () => {
    const result = readBackupManifestAtSchemaVersion(jsonBytes({ format: 'other' }), {
      fileSize: DATABASE_SIZE,
      schemaVersion: NEWER,
    });
    expect(result).toStrictEqual({ ok: false, error: NOT_RECOGNIZED });
  });

  it.each([
    ['negative', -1],
    ['fractional', 1.5],
    ['above the safe integers', 2 ** 53],
    ['NaN', Number.NaN],
  ])('throws a RangeError for a %s schemaVersion', (_case, schemaVersion) => {
    expect(() =>
      readBackupManifestAtSchemaVersion(newerBytes, { fileSize: DATABASE_SIZE, schemaVersion }),
    ).toThrow(RangeError);
  });

  it('throws a RangeError for an invalid fileSize', () => {
    expect(() =>
      readBackupManifestAtSchemaVersion(newerBytes, { fileSize: -1, schemaVersion: NEWER }),
    ).toThrow(RangeError);
  });
});
