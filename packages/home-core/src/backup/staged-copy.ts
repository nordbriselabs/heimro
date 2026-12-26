/**
 * R4 of a restore (ADR-0012 §8, with amendment 8 to ADR-0011): checks the staged copy of a backup,
 * `restore-staging/home.db`, at the schema version its manifest names, before R5 migrates it
 * (#151, part 57-A of #57). Internal: `checkStagedBackup` (`staged-backup.ts`) runs it after it
 * checked the version and the header bytes itself, before the open (ADR-0014 §5).
 *
 * Only findings from the file are returned, as `backup-corrupted`. Every other failure propagates
 * as it is, unmapped: a driver error on the copy or on the scratch database of the reference, the
 * `DatabaseError` of `setUpConnection`, an `UnhardenedCheckCopyError` of a faulty adapter.
 * `checkStagedBackup` maps them through `runStep`. Their `message` and `cause` can hold content of the file – SQLite
 * quotes a crafted name in `malformed database schema (…)` – so they never go into error data,
 * logs, the UI or support data (ADR-0012 §11).
 */
import { setUpConnection } from '../database/connection';
import { bundledMigrations } from '../migrations/bundle.generated';
import { requireHardenedConnection, type CheckCopy } from './check-copy';
import type { CheckFailure, CheckRunner, DatabaseCheck } from './checks/check-failure';
import { checkRestoreHeader } from './checks/header';
import { buildReferenceSchema, type OpenScratchDatabase } from './checks/reference-schema';
import { checkCopyStructure } from './checks/structure';
import type { BackupCorruptedDetail } from './errors';

/** What `checkStagedCopy` needs besides the copy. */
export interface CheckStagedCopyOptions {
  /**
   * The manifest's `schema_version` (`BackupManifest.schemaVersion`): the reference is built at
   * it, and the copy must have exactly this version.
   */
  readonly schemaVersion: number;
  /** Opens the scratch database the reference schema is built on. */
  readonly openScratchDatabase: OpenScratchDatabase;
  /**
   * Wraps each step that runs SQL (`StagedCopyStepRunner`); by default it only runs it.
   * `checkStagedBackup` passes its own to tell a failure of the scratch database from one on the
   * copy.
   */
  readonly runStep?: StagedCopyStepRunner;
}

/**
 * Where a step of `checkStagedCopy` runs SQL: `setup` on the copy (the pragma read-back and
 * `setUpConnection`), `reference` on the scratch database only (`buildReferenceSchema`, never the
 * backup's fault), and each check of R4 (c)–(e) on the copy.
 */
export type StagedCopySite = 'setup' | 'reference' | DatabaseCheck;

/**
 * Runs one step of `checkStagedCopy` at `site` and returns what it returns, so a caller knows
 * where a driver error came from and maps it there (ADR-0013 §2), as B3 does with its
 * `CheckRunner`. It must return `run()`'s result unchanged.
 */
export type StagedCopyStepRunner = <T>(site: StagedCopySite, run: () => T) => T;

/** The `StagedCopyStepRunner` that only runs each step. */
const runStepPlainly: StagedCopyStepRunner = (_site, run) => run();

/**
 * The finding for a manifest whose `schema_version` is none of the bundled migrations' versions:
 * no reference can be built at it. `readBackupManifest` already refuses a newer version as
 * `backup-newer`, so this only guards a caller that skipped it. Shared with `checkStagedBackup`.
 */
export const UNBUNDLED_VERSION: BackupCorruptedDetail = Object.freeze({
  code: 'backup-corrupted',
  reason: 'manifest',
});

/**
 * Template Method: R4 on `copy`, which the app's adapter opened as `CheckCopy` says, in this fixed
 * order; the first finding ends it:
 * 1. `options.schemaVersion` is a bundled version, else `manifest`; nothing runs on the copy.
 *    So the `RangeError` that `buildReferenceSchema` and `checkHistory` throw for any other
 *    version never reaches the caller;
 * 2. R4 (b) on the header bytes, the restore's rules (`checkRestoreHeader`): bytes that are no
 *    SQLite header (a 0-byte file, a wrong magic), a field other than the reference's, a file
 *    format version other than 2 or a schema format outside 1–4 are `header`. In a restore this
 *    duplicates the check `checkStagedBackup` ran on the same bytes before the open port was
 *    called (ADR-0014 §5), so it only guards a caller that skipped it. Checked before any
 *    statement of home-core, since after the WAL switch of the setup even a 0-byte file has a
 *    valid header;
 * 3. `trusted_schema` reads back 0 and `cell_size_check` 1 (`requireHardenedConnection`);
 * 4. `setUpConnection`;
 * 5. the reference schema built at `options.schemaVersion` (its scratch database closed again);
 * 6. R4 (c)–(e) (`checkCopyStructure`): (c) refuses a copy at any other version whose schema
 *    differs, and (e) a history that is not exactly that version's, so also a copy at a version
 *    that only a comment-only migration (ADR-0041 §7) separates from it.
 *
 * Steps 3–6 run inside `options.runStep`: 3 and 4 as `setup`, 5 as `reference`, and each check of
 * step 6 as its own `DatabaseCheck`. Steps 1 and 2 run no SQL and are not wrapped.
 *
 * It writes no row, and the setup changes no journal mode: step 2 lets only a copy in WAL mode
 * through. It does not close the copy.
 *
 * @returns the finding as `backup-corrupted`, or null when the copy passes R4.
 * @throws whatever steps 3–6 throw, as it is (see the module comment).
 */
export function checkStagedCopy(
  copy: Pick<CheckCopy, 'header' | 'db'>,
  options: CheckStagedCopyOptions,
): BackupCorruptedDetail | null {
  if (!isBundledVersion(options.schemaVersion)) return UNBUNDLED_VERSION;
  const headerFailure = checkRestoreHeader(copy.header);
  if (headerFailure !== null) return backupCorrupted(headerFailure);
  const runStep = options.runStep ?? runStepPlainly;
  runStep('setup', () => {
    requireHardenedConnection(copy.db);
    setUpConnection(copy.db);
  });
  const reference = runStep('reference', () =>
    buildReferenceSchema(options.openScratchDatabase, options.schemaVersion),
  );
  const runCheck: CheckRunner = (check, run) => runStep(check, run);
  const failure = checkCopyStructure(copy.db, reference, runCheck);
  return failure === null ? null : backupCorrupted(failure);
}

/**
 * Maps a finding of a check to `backup-corrupted` with the check as its reason. A part the finding
 * does not know (null) is left out, so the detail carries only the parts the app can show.
 * Shared with R6 of the restore (#156).
 */
export function backupCorrupted(failure: CheckFailure): BackupCorruptedDetail {
  return Object.freeze({
    code: 'backup-corrupted',
    reason: failure.check,
    ...(failure.table === null ? {} : { table: failure.table }),
    ...(failure.column === null ? {} : { column: failure.column }),
    ...(failure.count === null ? {} : { count: failure.count }),
  });
}

/**
 * True if `version` is the version of a bundled migration. Shared with `checkStagedBackup`, which
 * checks it before it reads the header (ADR-0014 §4, §5).
 */
export const isBundledVersion = (version: number): boolean =>
  bundledMigrations.some((migration) => migration.version === version);
