import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { APP_SCHEMA_VERSION } from '../migrations/bundle-version';
import { runMigrations } from '../migrations/runner';
import { createHintRepository, type HintRepository } from '../repositories/hint-repository';
import { ensureDeviceId } from '../store/device-id';
import type { Clock } from '../sync';
import {
  fillPropertyWithAllEntities,
  MISSING_FILE,
  ORPHAN_FILE,
  SEEDED_TABLES,
  writeSourceFiles,
} from '../testing/all-entities-seed';
import { memorySource } from '../testing/backup-archive';
import {
  fileDigests,
  readNodeStagedHeader,
  stageBackupArchive,
  tableDigests,
  writeBackupArchive,
  type WrittenBackupArchive,
} from '../testing/backup-round-trip';
import { nodeCheckCopies, type CheckCopyDriver } from '../testing/check-copy';
import { openFileDatabase, type TestDatabase } from '../testing/file-database';
import { nodeBackupFiles } from '../testing/node-backup-files';
import { openNodeScratchDatabase } from '../testing/scratch-database';
import { insertRawRow } from '../testing/upgrade-fixtures';
import { checkRestoreHeader } from './checks/header';
import { DATABASE_ENTRY, FILES_PREFIX } from './format';
import { restoreNumberOf, writeRestoreNumber } from './restore-number';
import { createBackupSnapshot } from './snapshot';
import { checkStagedBackup, type CheckedStagedBackup } from './staged-backup';

// A-Q-1 as a unit test (spec → "Acceptance", ADR-0012 §13; #160): a Property with every entity
// that can be stored today, trash, `change_log`, events and their links included, goes through
// snapshot → archive → strict reader → staging → `checkStagedBackup` onto a fresh install, and
// comes out identical by hash. Synthetic data only; the seed and what it leaves out are in
// `src/testing/all-entities-seed.ts`.

const NOW = Date.parse('2026-11-28T12:00:00.000Z');
const clock: Clock = { now: () => new Date(NOW) };
const noCopy = { clock, copyBeforeMigrating: { kind: 'none' } } as const;

/** The fresh install the backup is restored onto. */
const TARGET_DEVICE_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000b2';

/** R1's estimate for the whole restore; only `insufficient-storage` would report it. */
const BYTES_NEEDED = 50_000_000;

let directory: string;
let sourceFilesDir: string;
let stagingDir: string;
let source: TestDatabase;
let target: TestDatabase;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'home-core-round-trip-'));
  sourceFilesDir = join(directory, 'source', 'data', 'files');
  stagingDir = join(directory, 'target', 'restore-staging');
  mkdirSync(join(directory, 'source', 'backup-work'), { recursive: true });
  mkdirSync(join(directory, 'target', 'data'), { recursive: true });
  mkdirSync(stagingDir);
  writeSourceFiles(sourceFilesDir);
  source = openFileDatabase(join(directory, 'source', 'data', 'home.db'));
  runMigrations(source, noCopy);
  fillPropertyWithAllEntities(source.$client);
  // The fresh install after "delete app → reinstall": the app's schema, its own device ID.
  target = openFileDatabase(join(directory, 'target', 'data', 'home.db'));
  runMigrations(target, noCopy);
  insertRawRow(target.$client, 'device_local', { key: 'device_id', value: TARGET_DEVICE_ID });
});

afterEach(() => {
  source.$client.close();
  target.$client.close();
  rmSync(directory, { recursive: true, force: true });
});

/** B2–B7 on the source device: the checked snapshot and its archive. */
async function backUp(
  driver: CheckCopyDriver,
  schemaVersion?: number,
): Promise<WrittenBackupArchive> {
  const snapshot = await createBackupSnapshot(source, {
    snapshotPath: join(directory, 'source', 'backup-work', 'database.sqlite'),
    clock,
    files: nodeBackupFiles({ filesDir: sourceFilesDir }),
    openCheckCopy: nodeCheckCopies({ driver }).open,
    openScratchDatabase: openNodeScratchDatabase,
  });
  return writeBackupArchive(snapshot, {
    filesDir: sourceFilesDir,
    ...(schemaVersion === undefined ? {} : { schemaVersion }),
  });
}

/**
 * R1–R7 on the fresh install: staging, then `checkStagedBackup` with `target` as the live
 * database. The staging result if it fails, else what the check returned.
 */
async function restore(archive: Uint8Array, driver: CheckCopyDriver) {
  const staged = await stageBackupArchive(memorySource(archive), stagingDir);
  if (!staged.ok) return staged;
  const checked: CheckedStagedBackup = await checkStagedBackup({
    stagedPath: staged.value.stagedPath,
    manifest: staged.value.verdict.manifest,
    live: target,
    readStagedHeader: readNodeStagedHeader,
    openCheckCopy: nodeCheckCopies({ driver }).open,
    openScratchDatabase: openNodeScratchDatabase,
    clock,
    bytesNeeded: BYTES_NEEDED,
  });
  return { ok: true as const, value: { ...staged.value, checked } };
}

/** The hints of `db`, which already has the app's schema and a device ID. */
function hintsOf(db: TestDatabase): HintRepository {
  const { database } = runMigrations(db, noCopy);
  if (database === null) throw new Error('expected a database at the latest schema');
  const deviceId = ensureDeviceId(database, () => {
    throw new Error('expected a stored device ID');
  });
  return createHintRepository({ db: database, clock, deviceId });
}

/** Every table of `client` but `device_local`, which R7 replaces with the device's own rows. */
function digestsWithoutDeviceLocal(client: Database.Database): Record<string, string> {
  const { device_local: _deviceLocal, ...rest } = tableDigests(client);
  return rest;
}

/** Reads `path` on a connection of its own, closed afterwards. */
function withDatabase<T>(path: string, read: (client: Database.Database) => T): T {
  const db = openFileDatabase(path);
  try {
    return read(db.$client);
  } finally {
    db.$client.close();
  }
}

/** The byte offset right after the data of `entryName` in `archive`. */
function dataEndOf(archive: WrittenBackupArchive, entryName: string): number {
  const index = archive.plan.entries.findIndex(({ name }) => name === entryName);
  const next = archive.plan.entries[index + 1];
  return next === undefined ? archive.plan.centralDirectoryOffset : next.localHeaderOffset;
}

describe.each<CheckCopyDriver>(['better-sqlite3', 'expo-like'])(
  'A-Q-1 backup → restore round trip (%s)',
  (driver) => {
    it('restores every record and file identically, by hash, and leaves the live data as it was', async () => {
      const sourceDigests = digestsWithoutDeviceLocal(source.$client);
      const targetBefore = tableDigests(target.$client);
      const archive = await backUp(driver);

      const restored = await restore(archive.bytes, driver);

      expect(restored.ok).toBe(true);
      if (!restored.ok) return;
      expect(restored.value.verdict.kind).toBe('current');
      expect(restored.value.checked).toEqual({
        appliedVersions: [],
        unreferencedPaths: [],
        deviceLocalRows: 1,
      });
      const staged = withDatabase(restored.value.stagedPath, (client) => ({
        digests: digestsWithoutDeviceLocal(client),
        deviceLocal: client.prepare('SELECT key, value FROM device_local').all(),
        counts: Object.fromEntries(
          [...SEEDED_TABLES, 'setting'].map((table) => [
            table,
            client.prepare(`SELECT count(*) FROM "${table}"`).pluck().get(),
          ]),
        ),
        trashed: client
          .prepare('SELECT count(*) FROM photo WHERE deleted_at IS NOT NULL')
          .pluck()
          .get(),
      }));
      // Every record, trash, `change_log`, events, links and `schema_migration` included.
      expect(staged.digests).toEqual(sourceDigests);
      expect(Object.keys(staged.digests)).toEqual(
        expect.arrayContaining([...SEEDED_TABLES, 'schema_migration', 'sqlite_sequence']),
      );
      for (const table of SEEDED_TABLES) expect(staged.counts[table]).toBeGreaterThan(0);
      expect(staged.counts['setting']).toBe(0);
      expect(staged.trashed).toBe(1);
      // R7: the device keeps its own ID, not the one the backup brought.
      expect(staged.deviceLocal).toEqual([{ key: 'device_id', value: TARGET_DEVICE_ID }]);
      // Every referenced file that existed, trashed rows' files included; no orphan.
      const { [ORPHAN_FILE]: _orphan, ...referencedFiles } = fileDigests(sourceFilesDir);
      expect(fileDigests(join(stagingDir, 'files'))).toEqual(referencedFiles);
      expect(restored.value.verdict.manifest.missingFiles).toEqual([MISSING_FILE]);
      expect(tableDigests(target.$client)).toEqual(targetBefore);
    });

    it("keeps the device's seen hints, not those of the backup (R7)", async () => {
      hintsOf(source).markSeen('hint_seen.first_drawing');
      hintsOf(target).markSeen('hint_seen.overlay_photo_tip');
      const archive = await backUp(driver);

      const restored = await restore(archive.bytes, driver);

      expect(restored).toMatchObject({ ok: true, value: { checked: { deviceLocalRows: 2 } } });
      if (!restored.ok) return;
      const staged = openFileDatabase(restored.value.stagedPath);
      try {
        const hints = hintsOf(staged);
        expect(hints.isSeen('hint_seen.overlay_photo_tip')).toBe(true);
        expect(hints.isSeen('hint_seen.first_drawing')).toBe(false);
      } finally {
        staged.$client.close();
      }
    });

    // ADR-0055 §5: format v1 refuses a header with a number, so a backup must never carry one.
    it.each(['full', 'reduced'] as const)(
      'backs up a restored database without its restore number (%s checks)',
      async (checks) => {
        const sourcePath = join(directory, 'source', 'data', `${checks}.db`);
        source.$client.close();
        source = openFileDatabase(sourcePath);
        // An older schema makes B3 run safe mode's checks, and this app can still restore it.
        const targetVersion = checks === 'full' ? APP_SCHEMA_VERSION : APP_SCHEMA_VERSION - 1;
        runMigrations(source, { ...noCopy, targetVersion });
        insertRawRow(source.$client, 'property', {
          id: '019a8f3c-5e2b-7d41-9c3a-000000000001',
          name: 'Haus',
          created_at: 1,
          updated_at: 1,
        });
        writeRestoreNumber(source, NOW);
        const snapshotPath = join(directory, 'source', 'backup-work', 'database.sqlite');

        const archive = await backUp(driver);
        const copyHeader = await readNodeStagedHeader(snapshotPath);
        const restored = await restore(archive.bytes, driver);

        expect(checkRestoreHeader(copyHeader)).toBeNull();
        expect(restoreNumberOf(copyHeader)).toBeNull();
        // R1–R7 passed: the staged file went through `checkRestoreHeader` and every check after it.
        expect(restored).toMatchObject({
          ok: true,
          value: { checked: { appliedVersions: checks === 'full' ? [] : [APP_SCHEMA_VERSION] } },
        });
        expect(restoreNumberOf(await readNodeStagedHeader(sourcePath))).toBe(NOW);
        expect(source.$client.pragma('application_id', { simple: true })).toBe(
          Math.floor(NOW / 2 ** 32),
        );
      },
    );

    it.each([DATABASE_ENTRY, `${FILES_PREFIX}photo/trashed.jpg`])(
      'aborts on a damaged %s entry and leaves the live data as it was',
      async (entryName) => {
        const targetBefore = tableDigests(target.$client);
        const archive = await backUp(driver);
        const damaged = archive.bytes.slice();
        const lastDataByte = dataEndOf(archive, entryName) - 1;
        damaged[lastDataByte] = (damaged[lastDataByte] ?? 0) ^ 0xff;

        const restored = await restore(damaged, driver);

        expect(restored).toEqual({
          ok: false,
          error: { code: 'backup-corrupted', reason: 'hash' },
        });
        expect(tableDigests(target.$client)).toEqual(targetBefore);
      },
    );

    it('rejects a backup of a newer schema before staging anything, and leaves the live data as it was', async () => {
      const targetBefore = tableDigests(target.$client);
      const archive = await backUp(driver, APP_SCHEMA_VERSION + 1);

      const restored = await restore(archive.bytes, driver);

      expect(restored).toEqual({
        ok: false,
        error: {
          code: 'backup-newer',
          formatVersion: 1,
          schemaVersion: APP_SCHEMA_VERSION + 1,
          appVersion: '1.0.0',
        },
      });
      expect(fileDigests(stagingDir)).toEqual({});
      expect(tableDigests(target.$client)).toEqual(targetBefore);
    });
  },
);
