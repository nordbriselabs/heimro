import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkStagedBackup } from '../backup/staged-backup';
import { APP_SCHEMA_VERSION } from '../migrations/bundle-version';
import { runMigrations } from '../migrations/runner';
import type { Clock } from '../sync';
import { memorySource } from './backup-archive';
import {
  fileDigests,
  readNodeStagedHeader,
  sha256Hex,
  stageBackupArchive,
  tableDigests,
} from './backup-round-trip';
import { nodeCheckCopies, type CheckCopyDriver } from './check-copy';
import { openFileDatabase, type TestDatabase } from './file-database';
import {
  createMeasurementBackup,
  MAX_MEASUREMENT_SEED,
  MEASUREMENT_BACKUP_USAGE,
  measurementSummary,
  outputProblem,
  parseMeasurementBackupArgs,
  runMeasurementBackupCommand,
  type MeasurementBackupOptions,
} from './measurement-backup';
import { MEASUREMENT_TABLES, type MeasurementCounts } from './measurement-data';
import { openNodeScratchDatabase } from './scratch-database';
import { insertRawRow } from './upgrade-fixtures';

// The backup of the ADR-0018 §3 measurement data (#54): a backup and a restore of the generated
// data run through, as on the device, and the command that saves the archive for the measurement.
// Small counts keep it fast. Synthetic data only.

const clock: Clock = { now: () => new Date(Date.parse('2026-11-28T12:00:00.000Z')) };

/** The fresh install the backup is restored onto. */
const TARGET_DEVICE_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000d4';

/** R1's estimate for the whole restore; only `insufficient-storage` would report it. */
const BYTES_NEEDED = 50_000_000;

const SMALL_COUNTS: MeasurementCounts = {
  property: 1,
  floor: 2,
  room: 10,
  wall: 20,
  photo: 60,
  contact: 10,
  device: 5,
  material: 10,
  document: 20,
  reminder: 10,
  event: 10,
  event_photo: 20,
  event_material: 10,
  event_document: 10,
  change_log: 100,
};
const SMALL: MeasurementBackupOptions = { counts: SMALL_COUNTS, minimumDatabaseBytes: 0 };

let directory: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'home-core-measurement-backup-'));
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

/** A new empty folder below the test's directory. */
function folder(name: string): string {
  const path = join(directory, name);
  mkdirSync(path, { recursive: true });
  return path;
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

/** Every table of `client` but `device_local`, which R7 replaces with the device's own rows. */
function digestsWithoutDeviceLocal(client: Database.Database): Record<string, string> {
  const { device_local: _deviceLocal, ...rest } = tableDigests(client);
  return rest;
}

describe('createMeasurementBackup', () => {
  it.each<CheckCopyDriver>(['better-sqlite3', 'expo-like'])(
    'backs up the generated data and restores it onto a fresh install identically (%s)',
    async (driver) => {
      const sourceDir = folder('source');
      const backup = await createMeasurementBackup(sourceDir, SMALL);
      const sourceDigests = withDatabase(join(sourceDir, 'data', 'home.db'), (client) =>
        digestsWithoutDeviceLocal(client),
      );
      const target: TestDatabase = openFileDatabase(join(folder('target'), 'home.db'));
      try {
        runMigrations(target, { clock, copyBeforeMigrating: { kind: 'none' } });
        insertRawRow(target.$client, 'device_local', { key: 'device_id', value: TARGET_DEVICE_ID });
        const targetBefore = tableDigests(target.$client);
        const stagingDir = folder('restore-staging');

        const staged = await stageBackupArchive(memorySource(backup.bytes), stagingDir);
        if (!staged.ok) expect.fail(`staging failed: ${staged.error.code}`);
        const checked = await checkStagedBackup({
          stagedPath: staged.value.stagedPath,
          manifest: staged.value.verdict.manifest,
          live: target,
          readStagedHeader: readNodeStagedHeader,
          openCheckCopy: nodeCheckCopies({ driver }).open,
          openScratchDatabase: openNodeScratchDatabase,
          clock,
          bytesNeeded: BYTES_NEEDED,
        });

        expect(backup.schemaVersion).toBe(APP_SCHEMA_VERSION);
        expect(checked).toEqual({ appliedVersions: [], unreferencedPaths: [], deviceLocalRows: 1 });
        expect(staged.value.verdict.manifest.missingFiles).toEqual([]);
        const restored = withDatabase(staged.value.stagedPath, (client) => ({
          digests: digestsWithoutDeviceLocal(client),
          deviceLocal: client.prepare('SELECT key, value FROM device_local').all(),
        }));
        expect(restored.digests).toEqual(sourceDigests);
        expect(restored.deviceLocal).toEqual([{ key: 'device_id', value: TARGET_DEVICE_ID }]);
        expect(fileDigests(join(stagingDir, 'files'))).toEqual(
          fileDigests(join(sourceDir, 'data', 'files')),
        );
        expect(Object.keys(fileDigests(join(stagingDir, 'files')))).toHaveLength(
          SMALL_COUNTS.photo + SMALL_COUNTS.document,
        );
        expect(tableDigests(target.$client)).toEqual(targetBefore);
      } finally {
        target.$client.close();
      }
    },
  );

  it('writes the same archive for the same options, byte for byte', async () => {
    const first = await createMeasurementBackup(folder('first'), { ...SMALL, seed: 5 });
    const second = await createMeasurementBackup(folder('second'), { ...SMALL, seed: 5 });

    expect(sha256Hex(second.bytes)).toBe(sha256Hex(first.bytes));
    expect(second.generated).toEqual(first.generated);
  });
});

describe('parseMeasurementBackupArgs', () => {
  it('reads --out and an optional --seed in any order', () => {
    expect(parseMeasurementBackupArgs(['--out', 'a.zip'])).toEqual({ out: 'a.zip' });
    expect(parseMeasurementBackupArgs(['--seed', '12', '--out', 'a.zip'])).toEqual({
      out: 'a.zip',
      seed: 12,
    });
  });

  it('accepts seeds up to 2^32 - 1, the range of the generator', () => {
    expect(parseMeasurementBackupArgs(['--out', 'a.zip', '--seed', '4294967295'])).toEqual({
      out: 'a.zip',
      seed: MAX_MEASUREMENT_SEED,
    });
  });

  it.each([
    [[]],
    [['--out']],
    [['--out', '']],
    [['--seed', '1']],
    [['--out', 'a.zip', '--out', 'b.zip']],
    [['--out', 'a.zip', '--seed', '-1']],
    [['--out', 'a.zip', '--seed', '1.5']],
    [['--out', 'a.zip', '--seed', '4294967296']],
    [['--out', 'a.zip', '--seed', '99999999999999999999']],
    [['--out', 'a.zip', '--size', '1']],
  ])('refuses %j', (args) => {
    expect(parseMeasurementBackupArgs(args)).toBeNull();
  });
});

describe('runMeasurementBackupCommand', () => {
  it('writes the archive, prints only counts and sizes, and removes its work folder', async () => {
    const out = join(folder('out'), 'measurement.zip');
    const lines: string[] = [];
    const workFoldersBefore = measurementWorkFolders();

    const code = await runMeasurementBackupCommand(['--out', out, '--seed', '3'], {
      log: (line) => lines.push(line),
      options: SMALL,
    });

    expect(code).toBe(0);
    const expected = await createMeasurementBackup(folder('expected'), { ...SMALL, seed: 3 });
    expect(sha256Hex(readFileSync(out))).toBe(sha256Hex(expected.bytes));
    expect(lines).toEqual(measurementSummary(expected));
    expect(measurementWorkFolders()).toEqual(workFoldersBefore);
  });

  it('refuses an existing file before generating, with the fix, and keeps the file', async () => {
    const out = join(folder('out'), 'measurement.zip');
    writeFileSync(out, 'kept');
    const lines: string[] = [];
    const workFoldersBefore = measurementWorkFolders();

    const code = await runMeasurementBackupCommand(['--out', out], {
      log: (line) => lines.push(line),
      options: SMALL,
    });

    expect(code).toBe(1);
    expect(lines).toEqual([
      `${out} already exists, and the command never overwrites a file. Choose another --out path or delete the old archive.`,
    ]);
    expect(readFileSync(out, 'utf8')).toBe('kept');
    expect(measurementWorkFolders()).toEqual(workFoldersBefore);
  });

  it('refuses a missing folder before generating, with the fix', async () => {
    const missing = join(folder('out'), 'missing');
    const lines: string[] = [];

    const code = await runMeasurementBackupCommand(['--out', join(missing, 'measurement.zip')], {
      log: (line) => lines.push(line),
      options: SMALL,
    });

    expect(code).toBe(1);
    expect(lines).toEqual([
      `The folder ${missing} for --out does not exist. Create it first or choose an existing folder.`,
    ]);
  });

  it('prints the usage and returns 2 for wrong arguments', async () => {
    const lines: string[] = [];

    const code = await runMeasurementBackupCommand(['--seed', '1'], {
      log: (line) => lines.push(line),
    });

    expect(code).toBe(2);
    expect(lines).toEqual([MEASUREMENT_BACKUP_USAGE]);
  });
});

describe('outputProblem', () => {
  it('accepts a new file in an existing folder', () => {
    expect(outputProblem(join(folder('out'), 'measurement.zip'))).toBeNull();
  });

  it('refuses a path whose folder is a file', () => {
    const file = join(folder('out'), 'file');
    writeFileSync(file, 'kept');

    expect(outputProblem(join(file, 'measurement.zip'))).toBe(
      `The folder ${file} for --out does not exist. Create it first or choose an existing folder.`,
    );
  });
});

describe('measurementSummary', () => {
  it('names every table with its rows and trash, and holds no ID or stored path', async () => {
    const backup = await createMeasurementBackup(folder('source'), SMALL);

    const lines = measurementSummary(backup);

    for (const table of MEASUREMENT_TABLES) {
      expect(lines).toContainEqual(expect.stringMatching(new RegExp(`^${table}: \\d+ rows`)));
    }
    expect(lines).toContain('change_log: 100 rows');
    expect(lines).toContain(`stored files: ${String(SMALL_COUNTS.photo + SMALL_COUNTS.document)}`);
    expect(lines.join('\n')).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-|photo\/|document\//);
  });
});

/** The command's work folders in the temporary directory. */
function measurementWorkFolders(): string[] {
  return readdirSync(tmpdir()).filter((name) => name.startsWith('home-core-measurement-work-'));
}
