/**
 * Test-only: creates golden backups (ADR-0012 §12, #163). A golden backup is a synthetic backup
 * of format v1 at one schema version, written by the real writer, checked in under
 * `src/backup/golden/` and never changed afterwards; every later app version restores it in CI
 * (`src/backup/golden-backups.test.ts`). Per the founder's decision on #163 (F3, option a) the
 * first one is at schema version 3, and every merged migration adds one at its version. Runs on
 * Node only; import it from `*.test.ts`, never from source or `src/index.ts`.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { SnapshotChecks } from '../backup/check-copy';
import { createBackupSnapshot } from '../backup/snapshot';
import { runMigrations } from '../migrations/runner';
import type { Clock } from '../sync';
import { fillPropertyWithAllEntities, writeSourceFiles } from './all-entities-seed';
import { sha256Hex, writeBackupArchive } from './backup-round-trip';
import { nodeCheckCopies } from './check-copy';
import { openFileDatabase } from './file-database';
import { nodeBackupFiles } from './node-backup-files';
import { openNodeScratchDatabase } from './scratch-database';

/** The first schema version with a golden backup (founder decision on #163, F3, option a). */
export const FIRST_GOLDEN_SCHEMA_VERSION = 3;

/** The folder of the checked-in golden backups, relative to the package root. */
export const GOLDEN_BACKUP_FOLDER = 'src/backup/golden';

/** The time a golden backup's snapshot is taken: its manifest's `created_at`. */
const GOLDEN_CREATED_AT = Date.parse('2026-11-28T12:00:00.000Z');
const goldenClock: Clock = { now: () => new Date(GOLDEN_CREATED_AT) };

/** A golden backup as `createGoldenBackup` wrote it, before anyone checked it in. */
export interface GoldenBackupCandidate {
  /** The manifest's `schema_version`: the app's latest, `APP_SCHEMA_VERSION`. */
  readonly schemaVersion: number;
  /** Which checks B3 ran on the snapshot; `full` at the app's latest schema. */
  readonly checks: SnapshotChecks;
  /** The whole archive, the manifest entry first. */
  readonly bytes: Uint8Array;
  /** The SHA-256 of `bytes`, lowercase hex, which the golden backup test pins. */
  readonly sha256: string;
}

/** The file name of the golden backup of format v1 at `schemaVersion`. */
export function goldenBackupFileName(schemaVersion: number): string {
  return `format-v1-schema-v${schemaVersion}.zip`;
}

/**
 * A golden backup at the app's latest schema, as a device writes it: a fresh install migrated by
 * the bundled migrations, filled with the synthetic A-Q-1 data (`all-entities-seed.ts`), then B2–B4
 * (`createBackupSnapshot`, its checks under `trusted_schema = OFF`) and B6–B7
 * (`writeBackupArchive`). `workDir` must exist and be empty; it stands for the device's document
 * folder, and the caller deletes it.
 */
export async function createGoldenBackup(workDir: string): Promise<GoldenBackupCandidate> {
  const filesDir = join(workDir, 'data', 'files');
  mkdirSync(join(workDir, 'backup-work'));
  writeSourceFiles(filesDir);
  const source = openFileDatabase(join(workDir, 'data', 'home.db'));
  try {
    runMigrations(source, { clock: goldenClock, copyBeforeMigrating: { kind: 'none' } });
    fillPropertyWithAllEntities(source.$client);
    const snapshot = await createBackupSnapshot(source, {
      snapshotPath: join(workDir, 'backup-work', 'database.sqlite'),
      clock: goldenClock,
      files: nodeBackupFiles({ filesDir }),
      openCheckCopy: nodeCheckCopies().open,
      openScratchDatabase: openNodeScratchDatabase,
    });
    const { bytes } = writeBackupArchive(snapshot, { filesDir });
    return {
      schemaVersion: snapshot.schemaVersion,
      checks: snapshot.checks,
      bytes,
      sha256: sha256Hex(bytes),
    };
  } finally {
    source.$client.close();
  }
}
