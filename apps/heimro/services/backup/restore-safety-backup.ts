/**
 * R8 within a running restore (ADR-0012 R8, ADR-0013 §6): picks the connection `runSafetyBackup`
 * reads, and owns the one it opens itself.
 *
 * - The slot names a connection: R8 reads exactly that one, the app's, and never closes it. Nothing
 *   is opened. Two connections would share a native one in expo-sqlite, and R10 could not show it
 *   closed.
 * - The slot holds a start that failed to open `data/home.db`: R8 opens it once, without a
 *   migration. That connection never reaches the slot or a repository. After `done` it goes to the
 *   caller; after every other end it is closed here, and shown closed. If opening fails again, only
 *   SQLite's word that it cannot read the file offers the folder fallback; full storage and every
 *   other cause end as `failed` (ADR-0052).
 * - Any other slot: nothing is opened. An empty slot could still get a start of its own, and
 *   `data-folder-unexpected` and `restore-recovery-failed` forbid opening `data/home.db`. R0 lets
 *   no restore begin there, so R8 ends as `failed`.
 *
 * Pure over injected dependencies; `expo-restore-safety-backup.ts` wires the device. The caller
 * holds the data lock, with writes blocked, and ran R0 to R7. Nothing calls it yet (#363).
 */
import { DatabaseError, STORAGE_RESERVE_BYTES } from '@nordbrise/home-core';

import { tryClose } from '../database/close-connection';
import { RestoredConnectionNotClosedError } from '../database/close-confirmed';
import { heldDatabase, type SlotScope } from '../database/live-database-slot';
import { requiresRestart } from '../database/start-after-restore';
import type { OpenedDatabase, StartedDatabase, SyncDatabase } from '../database/start-database';
import { reportingThatNeverThrows } from '../report-safely';
import { failed, FOLDER_FAILURE, type BackupSteps, type ReportBackup } from './backup-service';
import { databaseStartReport } from './restore-recovery-log';
import {
  runSafetyBackup,
  type ReopenResult,
  type SafetyBackupOptions,
  type SafetyBackupOutcome,
  type SafetyBackupSource,
} from './safety-backup';

/** What `runRestoreSafetyBackup` needs. */
export interface RestoreSafetyBackupOptions extends Omit<SafetyBackupOptions, 'source'> {
  /**
   * The steps of the manual backup (`createExpoBackupSteps`), reading `liveDatabase`, which is null
   * once the connection may not be used any more.
   */
  readonly createSteps: (liveDatabase: () => SyncDatabase | null) => BackupSteps;
  /**
   * Loads what opening needs, and opens nothing itself. If it throws, that says nothing about the
   * user's data, so R8 ends as `failed` and never offers the folder fallback.
   *
   * The function it returns opens the existing `data/home.db` with ADR-0011's connection setup and
   * without a migration. It rejects if that fails, with nothing left open; with a
   * `RestoredConnectionNotClosedError` if that could not be shown. `close` of the result is the
   * confirmed one.
   */
  readonly loadOpener: () => () => Promise<OpenedDatabase>;
  /** Where the slot lives; `globalThis` in the app. */
  readonly scope?: SlotScope;
}

type DoneOutcome = Extract<SafetyBackupOutcome, { readonly status: 'done' }>;
type UnfinishedOutcome = Exclude<SafetyBackupOutcome, DoneOutcome>;

/** How R8 ended, and what is open afterwards besides the connection the slot names. */
export type RestoreSafetyBackupOutcome =
  /**
   * `pending.zip` is complete and verified. `safetyBackupConnection` is the connection opened only
   * for it, or null: the caller closes it in R10 (`closeBeforeSwap`), or itself if the restore ends
   * before.
   */
  | (DoneOutcome & { readonly safetyBackupConnection: OpenedDatabase | null })
  /** No safety backup, and no connection of R8 is open. */
  | UnfinishedOutcome
  /**
   * No safety backup, and a connection to `data/home.db` may be open that could not be shown closed:
   * open and rename nothing any more, lock the slot and ask for a full restart.
   */
  | {
      readonly status: 'restart-required';
      /** How R8 itself ended. */
      readonly ended: UnfinishedOutcome;
      /** The connection that may be open; null if nobody can name it. */
      readonly connection: OpenedDatabase | null;
    };

/** What R8 opened itself. */
interface Reopened {
  connection: OpenedDatabase | null;
  /** True if opening failed and left a connection that could not be shown closed. */
  leftOpen: boolean;
}

const REFUSED: UnfinishedOutcome = Object.freeze({ status: 'failed', failure: FOLDER_FAILURE });

/** The `name` reported if the slot allows no backup, which no error caused. */
const REFUSED_NAME = 'RestoreSafetyBackupRefused';

/** The step reported for opening and closing R8's own connection. */
const REOPEN_STEP = 'R8-reopen';

/**
 * R8 of a restore, see the module comment. Never rejects: an error no step's contract names ends
 * as `failed` with `snapshot-failed`, after `runBackupSteps` deleted the partial outputs, so the
 * caller always learns what is open. What `report` throws is dropped.
 */
export async function runRestoreSafetyBackup(
  options: RestoreSafetyBackupOptions,
): Promise<RestoreSafetyBackupOutcome> {
  const scope = options.scope ?? globalThis;
  const report: ReportBackup = (entry) =>
    reportingThatNeverThrows(() => options.report(entry))(entry);
  const guarded = { ...options, report };
  const held = heldDatabase(scope);

  if (held !== undefined && requiresRestart(held)) {
    reportRefusal(report);
    return { status: 'restart-required', ended: REFUSED, connection: held.connection };
  }
  if (held !== undefined && held.connection !== null) {
    const { database } = held.connection;
    // Asked again when B2 starts: a failed ROLLBACK may have closed the connection meanwhile.
    const liveDatabase = () => (heldDatabase(scope) === held ? database : null);
    const ended = await runMapped(guarded, () => ({
      kind: 'handle',
      steps: options.createSteps(liveDatabase),
    }));
    return ended.status === 'done' ? { ...ended, safetyBackupConnection: null } : ended;
  }
  if (!failedToOpen(held)) {
    reportRefusal(report);
    return REFUSED;
  }
  return runReopened(guarded);
}

/** R8 on a connection of its own, which ends closed or with the caller. */
async function runReopened(
  options: RestoreSafetyBackupOptions,
): Promise<RestoreSafetyBackupOutcome> {
  const reopened: Reopened = { connection: null, leftOpen: false };
  const ended = await runMapped(options, () => ({
    kind: 'no-handle',
    reopen: () => reopen(options, reopened),
  }));
  const { connection } = reopened;
  if (ended.status === 'done') return { ...ended, safetyBackupConnection: connection };
  if (reopened.leftOpen) return { status: 'restart-required', ended, connection: null };
  if (connection === null) return ended;
  const close = tryClose(connection);
  if (close.closed) return ended;
  reportReopen(options.report, close.error);
  return { status: 'restart-required', ended, connection };
}

/**
 * Opens `data/home.db` and notes the connection before anything else can fail. A failure to open is
 * reported and classified; never with a connection that may still be open, which rejects.
 */
async function reopen(
  options: RestoreSafetyBackupOptions,
  reopened: Reopened,
): Promise<ReopenResult> {
  const open = options.loadOpener();
  let connection: OpenedDatabase;
  try {
    connection = await open();
  } catch (error) {
    reopened.leftOpen = error instanceof RestoredConnectionNotClosedError;
    if (reopened.leftOpen) throw error;
    reportReopen(options.report, error);
    return classifyOpenError(error);
  }
  reopened.connection = connection;
  return { status: 'opened', steps: options.createSteps(() => connection.database) };
}

/**
 * What a failure to open `data/home.db` says (ADR-0052). Only a result code that home-core read
 * during the connection setup counts: expo-sqlite's own open names none, and an error of the file
 * facts or a value that did not read back is no word of SQLite about the file.
 *
 * `bytesNeeded` is the reserve alone: without a connection there is no estimate, and a lower bound
 * is what home-core reports too if storage runs out before its own (`BackupSnapshotFailure`).
 */
function classifyOpenError(error: unknown): Exclude<ReopenResult, { readonly status: 'opened' }> {
  const resultCode = setupResultCode(error);
  if (resultCode === 'SQLITE_CORRUPT' || resultCode === 'SQLITE_NOTADB') {
    return { status: 'unreadable' };
  }
  const step = { code: 'snapshot-failed', step: 'B2' } as const;
  const failure =
    resultCode === 'SQLITE_FULL'
      ? ({ ...step, reason: 'storage-full', bytesNeeded: STORAGE_RESERVE_BYTES } as const)
      : ({ ...step, reason: 'error', resultCode } as const);
  return { status: 'failed', failure };
}

/** The result code of a `connection-setup-failed` whose driver threw, or null. */
function setupResultCode(error: unknown) {
  if (!(error instanceof DatabaseError)) return null;
  const { detail } = error;
  if (detail.code !== 'connection-setup-failed' || detail.reason !== 'error') return null;
  return detail.resultCode;
}

/** `runSafetyBackup` on `source`; whatever is thrown becomes a reported failure. */
async function runMapped(
  options: RestoreSafetyBackupOptions,
  source: () => SafetyBackupSource,
): Promise<SafetyBackupOutcome> {
  try {
    const { files, deviceBackup, signal, report } = options;
    return await runSafetyBackup({ files, deviceBackup, signal, report, source: source() });
  } catch (error) {
    return failed(options, { failure: FOLDER_FAILURE, error, phase: 'B2' });
  }
}

/** True for a failed start without a connection that did not refuse to open `data/home.db`. */
function failedToOpen(held: StartedDatabase | undefined): boolean {
  if (held === undefined || held.status.kind !== 'failed') return false;
  const { reason } = held.status;
  return reason !== 'data-folder-unexpected' && reason !== 'restore-recovery-failed';
}

function reportRefusal(report: ReportBackup): void {
  report({ name: REFUSED_NAME, code: FOLDER_FAILURE.code, step: REOPEN_STEP });
}

/** Only fixed names: a driver error can carry a path even in its `name`. */
function reportReopen(report: ReportBackup, error: unknown): void {
  report({ ...databaseStartReport(error), step: REOPEN_STEP });
}
