import { describe, expect, it } from '@jest/globals';
import {
  crc32,
  STORAGE_RESERVE_BYTES,
  ZIP_READ_CHUNK_BYTES,
  type BackupManifestEntry,
} from '@nordbrise/home-core';

import type { ReadableFile } from '../../../services/backup/backup-archive';
import type { BackupReport } from '../../../services/backup/backup-service';
import {
  restoreBytesNeeded,
  RestoreStagingError,
  stageBackup,
  type PickedBackupFile,
  type RestoreStagingSource,
  type RestoreStagingStep,
  type StageBackupOptions,
} from '../../../services/backup/restore-staging';
import { createNobleSha256, type CreateSha256 } from '../../../services/backup/sha256';
import type { StagingFiles } from '../../../services/backup/staging-entry-sink';
import type { EntryKind } from '../../../services/database/data-folder';
import type { EntryStat, FileStat } from '../../../services/files/file-stat';
import {
  craftBackup,
  craftDatabase,
  HEADER_OFFSETS,
  type ArchiveEntry,
} from '../../../test-support/crafted-backup';
import { createFakeBackupExclusion } from '../../../test-support/fake-backup-exclusion';

const DOCUMENT = '/doc';
const STAGING = `${DOCUMENT}/restore-staging`;
const STAGED_DATABASE = `${STAGING}/home.db`;
const PHOTO = 'files/photo/0194f3a2-7c1e-7abc-8def-0123456789ab.jpg';
const STAGED_PHOTO = `${STAGING}/${PHOTO}`;
const SAFETY_BACKUP_BYTES = 1_000;
const PLENTY_OF_SPACE = 10 * STORAGE_RESERVE_BYTES;
/** A schema version every app knows; older than the latest, so R5 would migrate it. */
const OLD_SCHEMA_VERSION = 1;
/** Higher than any schema version this app knows. */
const NEWER_SCHEMA_VERSION = 9_999;

/** Synthetic bytes of `length`, different for each `seed`. */
function bytes(length: number, seed: number): Uint8Array {
  return new Uint8Array(length).map((_, index) => (index * 31 + seed) % 256);
}

const DATABASE_BYTES = craftDatabase(300);
const PHOTO_BYTES = bytes(200, 2);

const GOOD_ENTRIES: readonly ArchiveEntry[] = [
  { name: 'database.sqlite', data: DATABASE_BYTES },
  { name: PHOTO, data: PHOTO_BYTES },
];

/** A backup archive in format v1 for `entries`. */
function buildArchive(
  entries: readonly ArchiveEntry[] = GOOD_ENTRIES,
  schemaVersion = OLD_SCHEMA_VERSION,
): Uint8Array {
  return craftBackup(entries, { schemaVersion });
}

type DiskEntry = { readonly type: 'directory' } | { readonly type: 'file'; bytes: number[] };

/** A disk operation a test can make fail. */
type DiskOperation = 'createDirectory' | 'createNew' | 'write' | 'removeDirectory';

/** An in-memory disk without links, with every call recorded. */
interface Disk {
  readonly entries: Map<string, DiskEntry>;
  readonly calls: string[];
  readonly failures: Set<DiskOperation>;
  readonly stagingFiles: StagingFiles;
  readonly cleanupFiles: StageBackupOptions['cleanupFiles'];
}

function disk(): Disk {
  const entries = new Map<string, DiskEntry>([[DOCUMENT, { type: 'directory' }]]);
  const calls: string[] = [];
  const failures = new Set<DiskOperation>();
  const failIf = (operation: DiskOperation): void => {
    if (failures.has(operation)) throw new Error(`fake: ${operation} failed at ${DOCUMENT}`);
  };
  const fileStat: FileStat = {
    lstat: (path): EntryStat | null => {
      const entry = entries.get(path);
      if (entry === undefined) return null;
      return entry.type === 'file' ? { type: 'file', size: entry.bytes.length } : entry;
    },
    realpath: (path) => {
      if (!entries.has(path)) throw new Error('fake: ENOENT');
      return path;
    },
  };
  const kind = (path: string): EntryKind => entries.get(path)?.type ?? 'missing';
  return {
    entries,
    calls,
    failures,
    stagingFiles: {
      documentDirectory: DOCUMENT,
      fileStat,
      createDirectory: (path) => {
        calls.push(`mkdir ${path}`);
        failIf('createDirectory');
        if (entries.has(path)) throw new Error('fake: exists');
        entries.set(path, { type: 'directory' });
      },
      createNew: (path) => {
        calls.push(`create ${path}`);
        failIf('createNew');
        if (entries.has(path)) throw new Error('fake: exists');
        const file: DiskEntry = { type: 'file', bytes: [] };
        entries.set(path, file);
        return {
          writeBytes: (chunk) => {
            failIf('write');
            // One by one: a chunk of the reader's full size is too long for the arguments of a call.
            for (const byte of chunk) file.bytes.push(byte);
            return Promise.resolve();
          },
          close: () => undefined,
        };
      },
    },
    cleanupFiles: {
      kind,
      removeDirectory: (path) => {
        calls.push(`rmdir ${path}`);
        failIf('removeDirectory');
        for (const key of [...entries.keys()]) {
          if (key === path || key.startsWith(`${path}/`)) entries.delete(key);
        }
      },
    },
  };
}

/** How the picked file's fake handle behaves. */
interface PickedOptions {
  readonly openError?: Error;
  /** Every read after this many successful ones rejects. */
  readonly failAfterReads?: number;
  readonly closeError?: Error;
  /** The most bytes one read returns; by default as many as asked for. */
  readonly readLength?: number;
  /** The handle's size; defaults to the archive's length. */
  readonly size?: number | null;
}

/** The picked file over `archive`, recording opens and closes. */
function picked(archive: Uint8Array, options: PickedOptions = {}) {
  const calls: string[] = [];
  const file: PickedBackupFile = {
    open: (): ReadableFile => {
      calls.push('open');
      if (options.openError !== undefined) throw options.openError;
      let offset = 0;
      let reads = 0;
      return {
        size: options.size === undefined ? archive.length : options.size,
        get offset() {
          return offset;
        },
        set offset(value: number | null) {
          offset = value ?? 0;
        },
        readBytes: (length: number) => {
          reads += 1;
          if (options.failAfterReads !== undefined && reads > options.failAfterReads) {
            return Promise.reject(new Error(`fake: read failed at ${DOCUMENT}`));
          }
          const most = Math.min(length, options.readLength ?? length);
          const chunk = archive.slice(offset, offset + most);
          offset += chunk.length;
          return Promise.resolve(chunk);
        },
        close: () => {
          calls.push('close');
          if (options.closeError !== undefined) throw options.closeError;
        },
      };
    },
  };
  return { file, calls };
}

/** The options of one run on `state`, collecting every report. */
function options(
  state: Disk,
  file: PickedBackupFile,
  overrides: Partial<StageBackupOptions> = {},
): StageBackupOptions & { readonly reports: BackupReport[] } {
  const reports: BackupReport[] = [];
  return {
    picked: file,
    stagingFiles: state.stagingFiles,
    cleanupFiles: state.cleanupFiles,
    createSha256: createNobleSha256,
    availableDiskSpace: () => PLENTY_OF_SPACE,
    safetyBackupBytes: SAFETY_BACKUP_BYTES,
    backupExclusion: createFakeBackupExclusion(),
    signal: { aborted: false },
    report: (report) => reports.push(report),
    reports,
    ...overrides,
  };
}

function stagedBytes(state: Disk, path: string): number[] | undefined {
  const entry = state.entries.get(path);
  return entry?.type === 'file' ? entry.bytes : undefined;
}

/** Every path below the document directory, sorted. */
function pathsOn(state: Disk): string[] {
  return [...state.entries.keys()].filter((path) => path !== DOCUMENT).sort();
}

async function expectStagingError(
  promise: Promise<unknown>,
  step: RestoreStagingStep,
  source: RestoreStagingSource,
): Promise<RestoreStagingError> {
  const error = await promise.then(
    () => null,
    (failure: unknown) => failure,
  );
  expect(error).toBeInstanceOf(RestoreStagingError);
  expect(error).toMatchObject({ code: 'restore-staging-failed', step, source });
  if (!(error instanceof RestoreStagingError)) throw new Error('unreachable');
  // The detail of ADR-0030 §1: codes only, without the cause.
  expect(error.detail).toEqual({ code: 'restore-staging-failed', step, source });
  // Fixed identifiers only: no path in the message, the cause hidden from serialisation.
  expect(error.message).not.toContain('/');
  expect(JSON.stringify(error)).not.toContain('/');
  return error;
}

/** No report holds a path, a message or a cause: only fixed identifiers. */
function expectFixedIdentifiers(reports: readonly BackupReport[]): void {
  for (const report of reports) {
    expect(Object.keys(report).sort()).toEqual(['code', 'name', 'step']);
    expect(JSON.stringify(report)).not.toContain('/');
  }
}

describe('restoreBytesNeeded', () => {
  const entries: BackupManifestEntry[] = [
    { path: 'database.sqlite', size: 300, sha256: 'a'.repeat(64) },
    { path: PHOTO, size: 200, sha256: 'b'.repeat(64) },
  ];

  it('adds the staged entries, the database again, the safety backup and the reserve', () => {
    expect(restoreBytesNeeded({ entries }, 1_000)).toBe(300 + 200 + 300 + 1_000 + 200_000_000);
  });

  it('caps the sum at the largest safe integer', () => {
    const huge = [{ path: 'database.sqlite', size: Number.MAX_SAFE_INTEGER - 1, sha256: 'a' }];
    expect(restoreBytesNeeded({ entries: huge }, 5)).toBe(Number.MAX_SAFE_INTEGER);
  });

  it.each([-1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1])(
    'refuses a safety backup estimate of %p',
    (value) => {
      expect(() => restoreBytesNeeded({ entries }, value)).toThrow(RangeError);
    },
  );

  it('refuses a manifest without a database entry', () => {
    expect(() => restoreBytesNeeded({ entries: entries.slice(1) }, 0)).toThrow(RangeError);
  });
});

describe('stageBackup', () => {
  it('stages and verifies every entry and is then ready for R4', async () => {
    const state = disk();
    const pick = picked(buildArchive());
    const run = options(state, pick.file);

    const outcome = await stageBackup(run);

    expect(outcome).toEqual({
      status: 'verified',
      verdict: expect.objectContaining({ kind: 'needs-migration', fromVersion: 1 }),
      bytesNeeded: 300 + 200 + 300 + SAFETY_BACKUP_BYTES + STORAGE_RESERVE_BYTES,
      stagingDirectory: STAGING,
      databasePath: STAGED_DATABASE,
    });
    expect(stagedBytes(state, STAGED_DATABASE)).toEqual([...DATABASE_BYTES]);
    expect(stagedBytes(state, STAGED_PHOTO)).toEqual([...PHOTO_BYTES]);
    expect(pick.calls).toEqual(['open', 'close']);
    expect(state.calls.filter((call) => call.startsWith('rmdir'))).toEqual([]);
    expect(run.reports).toEqual([]);
  });

  it('takes the file size from the opened handle, not from elsewhere', async () => {
    const archive = buildArchive();
    const state = disk();
    // The handle reports the file one byte shorter than the archive: the layout no longer fits.
    const run = options(state, picked(archive, { size: archive.length - 1 }).file);

    const outcome = await stageBackup(run);

    expect(outcome).toMatchObject({ status: 'failed', failure: { code: 'backup-corrupted' } });
    expect(pathsOn(state)).toEqual([]);
  });

  describe('R1', () => {
    it('refuses a file that is no backup and creates nothing', async () => {
      const state = disk();
      const pick = picked(bytes(500, 3));
      const run = options(state, pick.file);

      expect(await stageBackup(run)).toEqual({
        status: 'failed',
        step: 'R1',
        failure: { code: 'backup-not-recognized' },
      });
      expect(state.calls).toEqual([]);
      expect(pick.calls).toEqual(['open', 'close']);
      expect(run.reports).toEqual([
        { name: 'RestoreStagingFailure', code: 'backup-not-recognized', step: 'R1' },
      ]);
    });

    it('refuses a backup of a newer app and creates nothing', async () => {
      const state = disk();
      const run = options(state, picked(buildArchive(GOOD_ENTRIES, NEWER_SCHEMA_VERSION)).file);

      expect(await stageBackup(run)).toMatchObject({
        status: 'failed',
        step: 'R1',
        failure: { code: 'backup-newer', schemaVersion: NEWER_SCHEMA_VERSION },
      });
      expect(state.calls).toEqual([]);
    });

    it('refuses manifest sizes that do not fit in the picked file', async () => {
      const archive = buildArchive();
      const state = disk();
      // Cut inside the database entry: the manifest is intact, its sizes are not.
      const run = options(state, picked(archive.slice(0, 400)).file);

      expect(await stageBackup(run)).toMatchObject({
        status: 'failed',
        step: 'R1',
        failure: { code: 'backup-corrupted' },
      });
      expect(state.calls).toEqual([]);
    });

    it('stops with insufficient-storage before anything is written', async () => {
      const state = disk();
      const needed = 300 + 200 + 300 + SAFETY_BACKUP_BYTES + STORAGE_RESERVE_BYTES;
      const run = options(state, picked(buildArchive()).file, {
        availableDiskSpace: () => needed - 1,
      });

      expect(await stageBackup(run)).toEqual({
        status: 'failed',
        step: 'R1',
        failure: { code: 'insufficient-storage', bytesNeeded: needed, bytesAvailable: needed - 1 },
      });
      expect(state.calls).toEqual([]);
    });

    it('passes with exactly the needed space free', async () => {
      const needed = 300 + 200 + 300 + SAFETY_BACKUP_BYTES + STORAGE_RESERVE_BYTES;
      const run = options(disk(), picked(buildArchive()).file, {
        availableDiskSpace: () => needed,
      });
      expect(await stageBackup(run)).toMatchObject({ status: 'verified' });
    });

    it('fails as free-storage when the platform reports none', async () => {
      const state = disk();
      const run = options(state, picked(buildArchive()).file, { availableDiskSpace: () => null });
      await expectStagingError(stageBackup(run), 'R1', 'free-storage');
      expect(state.calls).toEqual([]);
    });

    it('fails as picked-file when the file can no longer be opened', async () => {
      const state = disk();
      const run = options(state, picked(buildArchive(), { openError: new Error('gone') }).file);
      await expectStagingError(stageBackup(run), 'R1', 'picked-file');
      expect(state.calls).toEqual([]);
      expect(run.reports).toEqual([
        { name: 'RestoreStagingError', code: 'restore-staging-failed', step: 'R1' },
      ]);
    });

    it('fails as picked-file when the handle is closed already', async () => {
      const pick = picked(buildArchive(), { size: null });
      const error = await expectStagingError(
        stageBackup(options(disk(), pick.file)),
        'R1',
        'picked-file',
      );
      expect(error.cause).toMatchObject({ code: 'invalidFileHandle' });
      expect(pick.calls).toEqual(['open', 'close']);
    });

    it('fails as internal for a bad safety backup estimate, a bug of the caller', async () => {
      const run = options(disk(), picked(buildArchive()).file, { safetyBackupBytes: -1 });
      const error = await expectStagingError(stageBackup(run), 'R1', 'internal');
      expect(error.cause).toBeInstanceOf(RangeError);
    });
  });

  describe('R2 and R3', () => {
    it('never verifies a wrong digest and deletes the staging, so SQLite never opens it', async () => {
      const state = disk();
      const entries: ArchiveEntry[] = [
        { name: 'database.sqlite', data: DATABASE_BYTES, sha256: 'f'.repeat(64) },
        { name: PHOTO, data: PHOTO_BYTES },
      ];
      const run = options(state, picked(buildArchive(entries)).file);

      const outcome = await stageBackup(run);

      expect(outcome).toEqual({
        status: 'failed',
        step: 'R3',
        failure: { code: 'backup-corrupted', reason: 'hash', count: 1 },
      });
      expect(outcome).not.toHaveProperty('databasePath');
      expect(state.calls).toContain(`rmdir ${STAGING}`);
      expect(pathsOn(state)).toEqual([]);
      expect(run.reports).toEqual([
        { name: 'RestoreStagingFailure', code: 'backup-corrupted', step: 'R3' },
      ]);
    });

    it('fails on a CRC-32 error even when every digest matches', async () => {
      const state = disk();
      const entries: ArchiveEntry[] = [
        { name: 'database.sqlite', data: DATABASE_BYTES, crc32: (crc32(DATABASE_BYTES) ^ 1) >>> 0 },
        { name: PHOTO, data: PHOTO_BYTES },
      ];
      const run = options(state, picked(buildArchive(entries)).file);

      // No `count`: this is the reader's result, checked before the digests.
      expect(await stageBackup(run)).toEqual({
        status: 'failed',
        step: 'R2',
        failure: { code: 'backup-corrupted', reason: 'hash' },
      });
      expect(pathsOn(state)).toEqual([]);
    });

    // ADR-0055 §2: a backup never brings a number of a passed restore onto the device.
    it.each([
      ['a value in application_id', craftDatabase(300, { [HEADER_OFFSETS.applicationId]: 1 })],
      ['a value in user_version', craftDatabase(300, { [HEADER_OFFSETS.userVersion]: 1 })],
      ['no database header', bytes(300, 1)],
      ['fewer than 100 bytes', craftDatabase(100).slice(0, 99)],
      ['no bytes', new Uint8Array(0)],
    ])('refuses a database with %s before home.db is created', async (_label, data) => {
      const state = disk();
      const entries: ArchiveEntry[] = [
        { name: 'database.sqlite', data },
        { name: PHOTO, data: PHOTO_BYTES },
      ];
      const pick = picked(buildArchive(entries));
      const run = options(state, pick.file);

      expect(await stageBackup(run)).toEqual({
        status: 'failed',
        step: 'R2',
        failure: { code: 'backup-corrupted', reason: 'header' },
      });
      expect(state.calls).toEqual([`mkdir ${STAGING}`, `rmdir ${STAGING}`]);
      expect(pathsOn(state)).toEqual([]);
      expect(pick.calls).toEqual(['open', 'close']);
      expect(run.reports).toEqual([
        { name: 'RestoreStagingFailure', code: 'backup-corrupted', step: 'R2' },
      ]);
    });

    it.each([1, 40, 99])(
      'refuses the number of a crafted backup whose bytes come %d at a time',
      async (readLength) => {
        const state = disk();
        const data = craftDatabase(300, { [HEADER_OFFSETS.applicationId]: 418 });
        const entries: ArchiveEntry[] = [{ name: 'database.sqlite', data }];
        const pick = picked(buildArchive(entries), { readLength });

        expect(await stageBackup(options(state, pick.file))).toMatchObject({
          status: 'failed',
          step: 'R2',
          failure: { code: 'backup-corrupted', reason: 'header' },
        });
        expect(state.calls).toEqual([`mkdir ${STAGING}`, `rmdir ${STAGING}`]);
      },
    );

    it('stages a good database whose bytes come a few at a time', async () => {
      const state = disk();
      const run = options(state, picked(buildArchive(), { readLength: 7 }).file);

      expect(await stageBackup(run)).toMatchObject({ status: 'verified' });
      expect(stagedBytes(state, STAGED_DATABASE)).toEqual([...DATABASE_BYTES]);
      expect(stagedBytes(state, STAGED_PHOTO)).toEqual([...PHOTO_BYTES]);
    });

    it('never writes an entry that the manifest does not list', async () => {
      const state = disk();
      const entries: ArchiveEntry[] = [
        { name: 'database.sqlite', data: DATABASE_BYTES },
        { name: 'home.db-wal', data: bytes(50, 4), listed: false },
        { name: PHOTO, data: PHOTO_BYTES },
      ];
      const run = options(state, picked(buildArchive(entries)).file);

      expect(await stageBackup(run)).toEqual({
        status: 'failed',
        step: 'R2',
        failure: { code: 'backup-corrupted', reason: 'container' },
      });
      expect(state.calls.filter((call) => call.startsWith('create'))).toEqual([]);
      expect(state.calls.join('\n')).not.toContain('wal');
      expect(pathsOn(state)).toEqual([]);
    });

    it('stops at a local header that names another entry than the manifest', async () => {
      const state = disk();
      // Same length and size as the listed photo, so only its name tells it apart.
      const unlisted = PHOTO.replace('ab.jpg', 'ac.jpg');
      const entries: ArchiveEntry[] = [
        { name: 'database.sqlite', data: DATABASE_BYTES },
        { name: PHOTO, zipName: unlisted, data: PHOTO_BYTES },
      ];
      const run = options(state, picked(buildArchive(entries)).file);

      expect(await stageBackup(run)).toEqual({
        status: 'failed',
        step: 'R2',
        failure: { code: 'backup-corrupted', reason: 'container' },
      });
      expect(state.calls.filter((call) => call.startsWith('create'))).toEqual([
        `create ${STAGED_DATABASE}`,
      ]);
      expect(state.calls.join('\n')).not.toContain('ac.jpg');
      expect(pathsOn(state)).toEqual([]);
    });

    it('gives a second run a new sink and a new staging folder', async () => {
      const state = disk();
      const wrong: ArchiveEntry[] = [
        { name: 'database.sqlite', data: DATABASE_BYTES },
        { name: PHOTO, data: PHOTO_BYTES, sha256: 'f'.repeat(64) },
      ];
      const first = await stageBackup(options(state, picked(buildArchive(wrong)).file));
      expect(first).toMatchObject({ status: 'failed', step: 'R3' });

      const second = await stageBackup(options(state, picked(buildArchive()).file));

      // A reused sink would still count the first run's entries and fail the digests.
      expect(second).toMatchObject({ status: 'verified' });
      expect(state.calls.filter((call) => call === `mkdir ${STAGING}`)).toHaveLength(2);
      expect(stagedBytes(state, STAGED_PHOTO)).toEqual([...PHOTO_BYTES]);
    });

    it('refuses a staging folder another run left and never deletes it', async () => {
      const state = disk();
      state.entries.set(STAGING, { type: 'directory' });
      const run = options(state, picked(buildArchive()).file);

      const error = await expectStagingError(stageBackup(run), 'R2', 'staging');

      expect(error.cause).toMatchObject({ reason: 'staging-exists' });
      expect(state.calls).toEqual([]);
      expect(pathsOn(state)).toEqual([STAGING]);
    });

    it('fails as staging when the folder cannot be created, with nothing to delete', async () => {
      const state = disk();
      state.failures.add('createDirectory');
      await expectStagingError(
        stageBackup(options(state, picked(buildArchive()).file)),
        'R2',
        'staging',
      );
      expect(state.calls).toEqual([`mkdir ${STAGING}`]);
    });

    it('never deletes a folder that appeared between the check and the create', async () => {
      const state = disk();
      const run = options(state, picked(buildArchive()).file, {
        stagingFiles: {
          ...state.stagingFiles,
          createDirectory: (path) => {
            // Another process creates the folder first; this run's create then fails.
            state.entries.set(path, { type: 'directory' });
            state.stagingFiles.createDirectory(path);
          },
        },
      });

      const error = await expectStagingError(stageBackup(run), 'R2', 'staging');

      expect(error.cause).toMatchObject({ message: 'fake: exists' });
      expect(state.calls).toEqual([`mkdir ${STAGING}`]);
      expect(pathsOn(state)).toEqual([STAGING]);
    });

    it('deletes the folder it created when a check after the create refuses it', async () => {
      const state = disk();
      const run = options(state, picked(buildArchive()).file, {
        stagingFiles: {
          ...state.stagingFiles,
          fileStat: {
            ...state.stagingFiles.fileStat,
            // The created folder resolves elsewhere: a link appeared on the way.
            realpath: (path) => (path === STAGING ? '/elsewhere' : path),
          },
        },
      });

      const error = await expectStagingError(stageBackup(run), 'R2', 'staging');

      expect(error.cause).toMatchObject({ reason: 'redirected' });
      expect(state.calls).toEqual([`mkdir ${STAGING}`, `rmdir ${STAGING}`]);
      expect(pathsOn(state)).toEqual([]);
    });

    it.each<[DiskOperation]>([['createNew'], ['write']])(
      'fails as staging when %s fails, and deletes the staging',
      async (operation) => {
        const state = disk();
        state.failures.add(operation);
        const pick = picked(buildArchive());
        const run = options(state, pick.file);

        await expectStagingError(stageBackup(run), 'R2', 'staging');

        expect(state.calls).toContain(`rmdir ${STAGING}`);
        expect(pathsOn(state)).toEqual([]);
        expect(pick.calls).toEqual(['open', 'close']);
        expectFixedIdentifiers(run.reports);
      },
    );

    it('fails as picked-file when a read of R2 fails, and deletes the staging', async () => {
      const state = disk();
      // R1 reads the whole small archive in its first read; R2 reads it again from byte 0.
      const pick = picked(buildArchive(), { failAfterReads: 1 });

      await expectStagingError(stageBackup(options(state, pick.file)), 'R2', 'picked-file');

      expect(state.calls).toContain(`rmdir ${STAGING}`);
      expect(pathsOn(state)).toEqual([]);
      expect(pick.calls).toEqual(['open', 'close']);
    });

    it('keeps the first failure when the picked file then fails to close', async () => {
      const state = disk();
      const pick = picked(buildArchive(), { failAfterReads: 0, closeError: new Error('close') });
      const error = await expectStagingError(
        stageBackup(options(state, pick.file)),
        'R1',
        'picked-file',
      );
      expect(error.cause).toMatchObject({ message: expect.stringContaining('read failed') });
    });

    it('fails as picked-file in R3 when the file cannot be closed after verifying', async () => {
      const state = disk();
      const pick = picked(buildArchive(), { closeError: new Error('close') });
      await expectStagingError(stageBackup(options(state, pick.file)), 'R3', 'picked-file');
      expect(pathsOn(state)).toEqual([]);
    });

    it('fails as internal when the SHA-256 port throws', async () => {
      const state = disk();
      const broken: CreateSha256 = () => ({
        update: () => {
          throw new TypeError('broken hash');
        },
        digestHex: () => '',
      });
      const run = options(state, picked(buildArchive()).file, { createSha256: broken });
      await expectStagingError(stageBackup(run), 'R2', 'internal');
      expect(pathsOn(state)).toEqual([]);
    });

    it('reports a failed deletion and leaves the staging for the leftover cleanup', async () => {
      const state = disk();
      state.failures.add('write');
      state.failures.add('removeDirectory');
      const run = options(state, picked(buildArchive()).file);

      await expectStagingError(stageBackup(run), 'R2', 'staging');

      expect(pathsOn(state)).toContain(STAGING);
      expect(run.reports).toEqual([
        { name: 'Error', code: 'error', step: 'restore-staging-cleanup' },
        { name: 'RestoreStagingError', code: 'restore-staging-failed', step: 'R2' },
      ]);
      expectFixedIdentifiers(run.reports);
    });

    it('deletes nothing when no folder is at the staging any more', async () => {
      const state = disk();
      state.failures.add('write');
      const run = options(state, picked(buildArchive()).file, {
        // Something else removed or replaced the folder after this run created it.
        cleanupFiles: { ...state.cleanupFiles, kind: () => 'file' },
      });

      await expectStagingError(stageBackup(run), 'R2', 'staging');

      expect(state.calls.filter((call) => call.startsWith('rmdir'))).toEqual([]);
      expect(run.reports).toEqual([
        { name: 'RestoreStagingError', code: 'restore-staging-failed', step: 'R2' },
      ]);
    });

    it('reports a thrown non-error from the deletion by its type', async () => {
      const state = disk();
      state.failures.add('write');
      const run = options(state, picked(buildArchive()).file, {
        cleanupFiles: {
          kind: () => 'directory',
          removeDirectory: () => {
            // A native bridge can throw a value that is no Error.
            throw { native: true };
          },
        },
      });
      await expectStagingError(stageBackup(run), 'R2', 'staging');
      expect(run.reports[0]).toEqual({
        name: 'object',
        code: 'error',
        step: 'restore-staging-cleanup',
      });
    });
  });

  describe('progress', () => {
    const TOTAL = DATABASE_BYTES.length + PHOTO_BYTES.length;

    it('reports the copied bytes from 0 up to the total, never decreasing', async () => {
      const calls: [number, number][] = [];
      const run = options(disk(), picked(buildArchive()).file, {
        onProgress: (copied, total) => calls.push([copied, total]),
      });

      expect(await stageBackup(run)).toMatchObject({ status: 'verified' });

      expect(calls[0]).toEqual([0, TOTAL]);
      expect(calls.at(-1)).toEqual([TOTAL, TOTAL]);
      expect(calls.length).toBeGreaterThan(2);
      for (const [index, [copied, total]] of calls.entries()) {
        expect(total).toBe(TOTAL);
        expect(copied).toBeGreaterThanOrEqual(calls[index - 1]?.[0] ?? 0);
      }
    });

    it('reports only what was written when the copy fails', async () => {
      const state = disk();
      state.failures.add('write');
      const calls: [number, number][] = [];
      const run = options(state, picked(buildArchive()).file, {
        onProgress: (copied, total) => calls.push([copied, total]),
      });

      await expectStagingError(stageBackup(run), 'R2', 'staging');

      expect(calls).toEqual([[0, TOTAL]]);
    });

    it.each([
      ['before the copy', 1],
      ['during the copy', 2],
    ])(
      'fails the run as internal and deletes the staging when it throws %s',
      async (_, failingCall) => {
        const state = disk();
        const pick = picked(buildArchive());
        let call = 0;
        const run = options(state, pick.file, {
          onProgress: () => {
            call += 1;
            if (call === failingCall) throw new TypeError('broken progress');
          },
        });

        const error = await expectStagingError(stageBackup(run), 'R2', 'internal');

        expect(error.cause).toBeInstanceOf(TypeError);
        expect(state.calls).toContain(`rmdir ${STAGING}`);
        expect(pathsOn(state)).toEqual([]);
        expect(pick.calls).toEqual(['open', 'close']);
        expectFixedIdentifiers(run.reports);
      },
    );

    it('is not called when R1 refuses the file', async () => {
      const calls: number[] = [];
      const run = options(disk(), picked(bytes(500, 3)).file, {
        onProgress: (copied) => calls.push(copied),
      });
      expect(await stageBackup(run)).toMatchObject({ status: 'failed', step: 'R1' });
      expect(calls).toEqual([]);
    });
  });
});

describe('stageBackup and a cancel', () => {
  it('opens nothing when it was cancelled before', async () => {
    const state = disk();
    const pick = picked(buildArchive());
    const run = options(state, pick.file, { signal: { aborted: true } });

    expect(await stageBackup(run)).toEqual({ status: 'cancelled' });

    expect(pick.calls).toEqual([]);
    expect(state.calls).toEqual([]);
  });

  it('stops in the middle of an entry of R2 and deletes the staging', async () => {
    const state = disk();
    const signal = { aborted: false };
    const large = craftDatabase(3 * ZIP_READ_CHUNK_BYTES);
    const pick = picked(buildArchive([{ name: 'database.sqlite', data: large }]));
    let copiedAtCancel = 0;
    let copied = 0;
    const run = options(state, pick.file, {
      signal,
      onProgress: (bytesCopied) => {
        copied = bytesCopied;
        if (bytesCopied > 0 && !signal.aborted) {
          signal.aborted = true;
          copiedAtCancel = bytesCopied;
        }
      },
    });

    expect(await stageBackup(run)).toEqual({ status: 'cancelled' });

    expect(copiedAtCancel).toBeLessThan(large.length);
    // What was read already may still be written, but no further read follows.
    expect(copied).toBeLessThan(large.length);
    expect(state.calls).toContain(`rmdir ${STAGING}`);
    expect(pathsOn(state)).toEqual([]);
    expect(pick.calls).toEqual(['open', 'close']);
    expect(run.reports).toEqual([]);
  });

  it('is cancelled, not verified or failed, when the cancel came with the last bytes', async () => {
    for (const sha256 of [undefined, 'f'.repeat(64)]) {
      const state = disk();
      const signal = { aborted: false };
      const entry = { name: 'database.sqlite', data: DATABASE_BYTES };
      const archive = buildArchive([sha256 === undefined ? entry : { ...entry, sha256 }]);
      const file: PickedBackupFile = {
        open: () =>
          Object.assign(picked(archive).file.open(), {
            close: () => {
              signal.aborted = true;
            },
          }),
      };
      const run = options(state, file, { signal });

      expect(await stageBackup(run)).toEqual({ status: 'cancelled' });

      expect(pathsOn(state)).toEqual([]);
      expect(run.reports).toEqual([]);
    }
  });

  it('reports a staging it cannot delete and leaves it for the leftover cleanup', async () => {
    const state = disk();
    const signal = { aborted: false };
    state.failures.add('removeDirectory');
    const run = options(state, picked(buildArchive()).file, {
      signal,
      onProgress: () => {
        signal.aborted = true;
      },
    });

    expect(await stageBackup(run)).toEqual({ status: 'cancelled' });

    expect(pathsOn(state)).toContain(STAGING);
    expect(run.reports).toEqual([
      { name: 'Error', code: 'error', step: 'restore-staging-cleanup' },
    ]);
  });
});

describe('stageBackup and the iOS device backup (ADR-0039 §3)', () => {
  it('excludes restore-staging/ right after creating it, before the first entry', async () => {
    const state = disk();
    const exclusion = createFakeBackupExclusion(state.calls);
    const run = options(state, picked(buildArchive()).file, { backupExclusion: exclusion });

    const outcome = await stageBackup(run);

    expect(outcome.status).toBe('verified');
    expect(state.calls.slice(0, 3)).toEqual([
      `mkdir ${STAGING}`,
      `set ${STAGING} true`,
      `create ${STAGED_DATABASE}`,
    ]);
    expect(exclusion.calls.filter((call) => call.startsWith('set '))).toEqual([
      `set ${STAGING} true`,
    ]);
  });

  it('excludes the new folder again on every run', async () => {
    const state = disk();
    const exclusion = createFakeBackupExclusion(state.calls);
    const archive = buildArchive();

    await stageBackup(options(state, picked(archive).file, { backupExclusion: exclusion }));
    // What R0's leftover cleanup does before the next run.
    for (const key of [...state.entries.keys()]) {
      if (key.startsWith(STAGING)) state.entries.delete(key);
    }
    await stageBackup(options(state, picked(archive).file, { backupExclusion: exclusion }));

    expect(exclusion.calls.filter((call) => call.startsWith('set '))).toEqual([
      `set ${STAGING} true`,
      `set ${STAGING} true`,
    ]);
  });

  it('reports a failing exclusion and still stages and verifies', async () => {
    const state = disk();
    const exclusion = createFakeBackupExclusion();
    exclusion.failOn('set', STAGING, new Error(`fake: set failed at ${STAGING}`));
    const run = options(state, picked(buildArchive()).file, { backupExclusion: exclusion });

    const outcome = await stageBackup(run);

    expect(outcome.status).toBe('verified');
    expect(stagedBytes(state, STAGED_DATABASE)).toEqual([...DATABASE_BYTES]);
    expect(run.reports).toEqual([
      { name: 'Error', code: 'error', step: 'device-backup-restore-staging' },
    ]);
  });

  it('sets nothing when the staging folder could not be created', async () => {
    const state = disk();
    state.failures.add('createDirectory');
    const exclusion = createFakeBackupExclusion();

    await expect(
      stageBackup(options(state, picked(buildArchive()).file, { backupExclusion: exclusion })),
    ).rejects.toMatchObject({ code: 'restore-staging-failed', source: 'staging' });
    expect(exclusion.calls).toEqual([]);
  });
});
