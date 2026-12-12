/**
 * Test-only: the backup of the synthetic measurement data set (ADR-0018 §3, #54), as a device
 * writes it, and a command that saves it for the on-device measurement
 * (`docs/backup-check-measurement.md`). Synthetic data only. Runs on Node only; import it from
 * `*.test.ts`, never from source or `src/index.ts`.
 *
 * From the package folder:
 *
 *     pnpm exec tsx src/testing/measurement-backup.ts --out <file.zip> [--seed <n>]
 *
 * It prints the row counts, the database size and the archive size – never row contents, stored
 * file paths or URIs (ADR-0018 §3, "What is published").
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createBackupSnapshot } from '../backup/snapshot';
import { runMigrations } from '../migrations/runner';
import type { Clock } from '../sync';
import { writeBackupArchive } from './backup-round-trip';
import { nodeCheckCopies } from './check-copy';
import { openFileDatabase } from './file-database';
import {
  generateMeasurementData,
  MEASUREMENT_TABLES,
  type GeneratedMeasurementData,
  type MeasurementDataOptions,
} from './measurement-data';
import { nodeBackupFiles } from './node-backup-files';
import { openNodeScratchDatabase } from './scratch-database';

/** The backup's snapshot time, its manifest's `created_at`: fixed, so reruns write the same. */
const MEASUREMENT_BACKUP_AT = Date.parse('2026-11-02T09:00:00.000Z');
const measurementClock: Clock = { now: () => new Date(MEASUREMENT_BACKUP_AT) };

/** What `createMeasurementBackup` generates; the files go into its own work folder. */
export type MeasurementBackupOptions = Omit<MeasurementDataOptions, 'filesDir'>;

/** A backup of the measurement data set. */
export interface MeasurementBackup {
  /** What the generator wrote: counts, trash, database size, files. */
  readonly generated: GeneratedMeasurementData;
  /** The manifest's `schema_version`: the app's latest. */
  readonly schemaVersion: number;
  /** The whole archive, the manifest entry first. */
  readonly bytes: Uint8Array;
}

/**
 * The measurement data set backed up as a device does it: a fresh install migrated by the bundled
 * migrations, filled by `generateMeasurementData`, then B2–B4 (`createBackupSnapshot`, with B3's
 * checks) and B6–B7 (`writeBackupArchive`). `workDir` must exist and be empty; it stands for the
 * device's document folder, and the caller deletes it.
 */
export async function createMeasurementBackup(
  workDir: string,
  options: MeasurementBackupOptions = {},
): Promise<MeasurementBackup> {
  const filesDir = join(workDir, 'data', 'files');
  mkdirSync(join(workDir, 'backup-work'));
  mkdirSync(join(workDir, 'data'));
  const source = openFileDatabase(join(workDir, 'data', 'home.db'));
  try {
    runMigrations(source, { clock: measurementClock, copyBeforeMigrating: { kind: 'none' } });
    const generated = generateMeasurementData(source.$client, { ...options, filesDir });
    const snapshot = await createBackupSnapshot(source, {
      snapshotPath: join(workDir, 'backup-work', 'database.sqlite'),
      clock: measurementClock,
      files: nodeBackupFiles({ filesDir }),
      openCheckCopy: nodeCheckCopies().open,
      openScratchDatabase: openNodeScratchDatabase,
    });
    const { bytes } = writeBackupArchive(snapshot, { filesDir });
    return { generated, schemaVersion: snapshot.schemaVersion, bytes };
  } finally {
    source.$client.close();
  }
}

/** The arguments of the command. */
export interface MeasurementBackupArgs {
  /** Where the archive goes; never overwritten. */
  readonly out: string;
  readonly seed?: number;
}

/** The largest seed: mulberry32 keeps 32 bits, so a larger one would repeat a smaller one's data. */
export const MAX_MEASUREMENT_SEED = 2 ** 32 - 1;

/** How the command is used, printed with every argument error. */
export const MEASUREMENT_BACKUP_USAGE =
  'usage: tsx src/testing/measurement-backup.ts --out <file.zip> ' +
  `[--seed <whole number from 0 to ${String(MAX_MEASUREMENT_SEED)}>]`;

/** Reads the command's arguments; null if they are not exactly `--out` and maybe `--seed`. */
export function parseMeasurementBackupArgs(args: readonly string[]): MeasurementBackupArgs | null {
  const values = new Map<string, string>();
  for (let index = 0; index < args.length; index += 2) {
    const [name, value] = [args[index], args[index + 1]];
    if ((name !== '--out' && name !== '--seed') || value === undefined || values.has(name)) {
      return null;
    }
    values.set(name, value);
  }
  const out = values.get('--out');
  const seedText = values.get('--seed');
  if (out === undefined || out === '') return null;
  if (seedText === undefined) return { out };
  const seed = Number(seedText);
  if (!/^\d+$/.test(seedText) || seed > MAX_MEASUREMENT_SEED) return null;
  return { out, seed };
}

/** The lines the command prints: counts, sizes and the trash, nothing from the rows. */
export function measurementSummary(backup: MeasurementBackup): readonly string[] {
  const { generated } = backup;
  return [
    `schema version: ${String(backup.schemaVersion)}`,
    ...MEASUREMENT_TABLES.map(
      (table) =>
        `${table}: ${String(generated.counts[table])} rows` +
        (generated.trashed[table] === undefined
          ? ''
          : `, ${String(generated.trashed[table])} in the trash`),
    ),
    `stored files: ${String(generated.files)}`,
    `database (page_count × page_size): ${String(generated.databaseBytes)} bytes`,
    `archive: ${String(backup.bytes.length)} bytes`,
  ];
}

/**
 * Why the archive cannot go to `out`, as a message with the fix; null if it can. Checked before
 * the minute of generating, so a wrong path fails at once.
 */
export function outputProblem(out: string): string | null {
  if (existsSync(out)) {
    return `${out} already exists, and the command never overwrites a file. Choose another --out path or delete the old archive.`;
  }
  const folder = dirname(out);
  if (!existsSync(folder) || !statSync(folder).isDirectory()) {
    return `The folder ${folder} for --out does not exist. Create it first or choose an existing folder.`;
  }
  return null;
}

/** What the command needs besides its arguments. */
export interface MeasurementBackupCommandDeps {
  readonly log: (line: string) => void;
  /** Overrides the reference data set; tests pass small counts. */
  readonly options?: MeasurementBackupOptions;
}

/**
 * The command: creates the measurement backup in a temporary work folder, writes the archive to
 * `--out` (never over an existing file), prints `measurementSummary` and deletes the work folder.
 * Returns the exit code: 0, 1 when `--out` cannot be written (`outputProblem`), or 2 for wrong
 * arguments.
 */
export async function runMeasurementBackupCommand(
  args: readonly string[],
  deps: MeasurementBackupCommandDeps,
): Promise<number> {
  const parsed = parseMeasurementBackupArgs(args);
  if (parsed === null) {
    deps.log(MEASUREMENT_BACKUP_USAGE);
    return 2;
  }
  const problem = outputProblem(parsed.out);
  if (problem !== null) {
    deps.log(problem);
    return 1;
  }
  const workDir = mkdtempSync(join(tmpdir(), 'home-core-measurement-work-'));
  try {
    const backup = await createMeasurementBackup(workDir, {
      ...deps.options,
      ...(parsed.seed === undefined ? {} : { seed: parsed.seed }),
    });
    writeFileSync(parsed.out, backup.bytes, { flag: 'wx' });
    for (const line of measurementSummary(backup)) deps.log(line);
    return 0;
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

/** True when Node runs this file itself, as the command, rather than a test importing it. */
function runAsCommand(): boolean {
  const script = process.argv[1];
  return script !== undefined && import.meta.url === pathToFileURL(script).href;
}

if (runAsCommand()) {
  process.exitCode = await runMeasurementBackupCommand(process.argv.slice(2), {
    log: (line) => console.log(line),
  });
}
