/**
 * R8 within a running restore (ADR-0012 R8, ADR-0013 §6): picks the connection `runSafetyBackup`
 * reads, and owns the one it opens itself.
 *
 * - The slot names a connection: R8 reads exactly that one, the app's, and does not close it.
 *   Nothing is opened. Two connections would share a native one in expo-sqlite, and R10 could not
 *   show it closed.
 *   The one exception is a start that failed in the connection setup (ADR-0052, addendum point 5):
 *   if B2 then ends with damage of the database or an `error` that no stored file caused, R8 closes
 *   the connection, shows it closed, takes it out of the slot and goes on as in the next case. If it
 *   cannot be shown closed, R8 marks the slot, opens nothing and ends as `restart-required`. After an
 *   error no step's contract names, the connection stays.
 * - The slot holds a start that failed to open `data/home.db`: R8 opens it, without a migration.
 *   That connection never reaches the slot or a repository. After `done` it goes to the caller;
 *   after every other end it is closed here, and shown closed. If SQLite says that it cannot read
 *   the file, R8 opens it exactly once more, and only the same answer again offers the folder
 *   fallback (addendum point 1); full storage and every other cause end as `failed` (ADR-0052).
 * - Any other slot: nothing is opened. An empty slot could still get a start of its own, and
 *   `data-folder-unexpected` and `restore-recovery-failed` forbid opening `data/home.db`. R0 lets
 *   no restore begin there, so R8 ends as `failed`.
 *
 * If R8 fails because something in `data/` cannot be read, the outcome names its kind (`unreadable`,
 * addendum point 3): `data/home.db` itself, or a file in `data/files/`. Such a file is tried once
 * more first, and named only if it fails again.
 *
 * Every R8 first takes the note of the last one (`restore-blocked-note.ts`, addendum point 4) and
 * deletes it. It writes a new one only if something cannot be read while enough storage is known to be
 * free and `data/` is in place. At the first such failure the outcome is `failed` and says that a full
 * restart comes first. If the same failure already ended the last R8 before a restart, R8 offers the
 * chosen folder way instead (addendum point 2), and offers it again in this process as long as nothing
 * ended the note. The offer changes nothing in `data/`; after an explicit yes only
 * `commitChosenFolder` (`restore-chosen-folder.ts`) may write the marker.
 *
 * Pure over injected dependencies; `expo-restore-safety-backup.ts` wires the device. The caller
 * holds the data lock, with writes blocked, and ran R0 to R7: `restore-to-marker.ts` runs it as its
 * R8, locks the slot after `restart-required` and closes the connection of `done` if the restore
 * ends before R10.
 */
import { DatabaseError, STORAGE_RESERVE_BYTES } from '@nordbrise/home-core';

import { tryClose } from '../database/close-connection';
import { RestoredConnectionNotClosedError } from '../database/close-confirmed';
import { heldDatabase, replaceHeldDatabase, type SlotScope } from '../database/live-database-slot';
import { requiresRestart } from '../database/start-after-restore';
import type { OpenedDatabase, StartedDatabase, SyncDatabase } from '../database/start-database';
import { reportingThatNeverThrows } from '../report-safely';
import {
  CANCELLED,
  failed,
  FOLDER_FAILURE,
  type BackupSteps,
  type ReportBackup,
} from './backup-service';
import { databaseStartReport } from './restore-recovery-log';
import type { TakenBlockedNote } from './restore-blocked-note';
import {
  runSafetyBackup,
  type ReopenResult,
  type SafetyBackupOptions,
  type SafetyBackupOutcome,
  type SafetyBackupSource,
} from './safety-backup';
import type { StoredFileFailure } from './stored-file-failures';
import type { UnreadableKind } from './unreadable-database';

/** What the steps of one safety backup are bound to. */
export interface SafetyBackupStepsSource {
  /** The connection to read; null once it may not be used any more. */
  readonly liveDatabase: () => SyncDatabase | null;
  /** Called when a look at or read of a file in `data/files/` fails in B2, B4, B6 or B7. */
  readonly onStoredFileFailure: (failure: StoredFileFailure) => void;
}

/** The note of a blocked restore (`restore-blocked-note.ts`). No call throws. */
export interface BlockedNotePort {
  /** Reads the note of the last R8 and deletes it. */
  readonly take: () => TakenBlockedNote;
  /**
   * Writes the note for the next process; only after `take` or `end` said that nothing is left.
   * Returns whether it can count there.
   */
  readonly write: (kind: UnreadableKind) => boolean;
  /** Remembers for this process that `kind` outlived a restart, until the next `take` or `end`. */
  readonly rememberOutlived: (kind: UnreadableKind) => void;
  /** Deletes the note and what this process remembers; whether nothing is left at its name. */
  readonly end: () => boolean;
}

/** What `runRestoreSafetyBackup` needs. */
export interface RestoreSafetyBackupOptions extends Omit<SafetyBackupOptions, 'source'> {
  /** The steps of the manual backup (`createExpoBackupSteps`) over `source`. */
  readonly createSteps: (source: SafetyBackupStepsSource) => BackupSteps;
  /**
   * Loads what opening needs, and opens nothing itself. If it throws, that says nothing about the
   * user's data, so R8 ends as `failed` and never offers the folder fallback.
   *
   * The function it returns opens the existing `data/home.db` on a new connection, with ADR-0011's
   * connection setup and without a migration; R8 may call it a second time after it rejected. It
   * rejects if that fails, with nothing left open; with a
   * `RestoredConnectionNotClosedError` if that could not be shown. `close` of the result is the
   * confirmed one. If the failure says that the file cannot be read (`unreadable-database.ts`), it
   * calls `onUnreadable` before it rejects.
   */
  readonly loadOpener: (
    onUnreadable: (unreadable: UnreadableData) => void,
  ) => () => Promise<OpenedDatabase>;
  readonly blockedNote: Omit<BlockedNotePort, 'end'>;
  /** Whether `data/` is a folder at its own path; false if unknown. Never throws. */
  readonly isDataFolderInPlace: () => boolean;
  /** Where the slot lives; `globalThis` in the app. */
  readonly scope?: SlotScope;
}

type DoneOutcome = Extract<SafetyBackupOutcome, { readonly status: 'done' }>;
type UnfinishedOutcome = Exclude<SafetyBackupOutcome, DoneOutcome>;
type FailedOutcome = Extract<SafetyBackupOutcome, { readonly status: 'failed' }>;

/** What in `data/` could not be read (ADR-0052, addendum point 3). */
export interface UnreadableData {
  /** Something in `data/files/`, also not at a second try; or `data/home.db`. */
  readonly kind: UnreadableKind;
  /** The free storage right after the failure, for `stored-files` the first; null if unknown. */
  readonly bytesAvailable: number | null;
}

/** No safety backup, because something in `data/` cannot be read. No connection of R8 is open. */
type UnreadableOutcome = FailedOutcome & { readonly unreadable: UnreadableData };

/** How R8 ended, and what is open afterwards besides the connection the slot names. */
export type RestoreSafetyBackupOutcome =
  | Exclude<OutcomeWithoutNote, UnreadableOutcome>
  | (UnreadableOutcome & {
      /**
       * True if the user should close the app completely and try again: if the same failure comes
       * back then, R8 offers the chosen folder way. False if a restart leads to no offer, because the
       * storage is short or unknown, `data/` is not in place, the last note cannot be deleted, the new
       * one cannot be written, or the build is unknown.
       */
      readonly restartFirst: boolean;
    })
  | ChosenFolderOffer;

/**
 * The chosen folder way (ADR-0052, addendum point 2): the same failure to read `data/` came back after
 * a full restart, enough storage is known to be free, and `data/` is in place. The caller asks the user
 * whether to keep the old data as a folder on the device and to restore without a safety backup. That
 * says nothing about damage: the message never uses the word. Without an explicit yes the restore ends;
 * after it only `commitChosenFolder` writes the marker. No connection of R8 is open, but the slot may
 * name the app's.
 */
export interface ChosenFolderOffer {
  readonly status: 'folder-fallback-offered';
  readonly reason: 'unreadable';
  /** What cannot be read: single files (`stored-files`) or else the database. */
  readonly unreadable: UnreadableData;
  /** How the safety backup failed this time. */
  readonly failure: FailedOutcome['failure'];
}

/** The same, before anyone asked what the note of the last R8 says. */
type OutcomeWithoutNote =
  /**
   * `pending.zip` is complete and verified. `safetyBackupConnection` is the connection opened only
   * for it, or null: the caller closes it in R10 (`closeBeforeSwap`), or itself if the restore ends
   * before.
   */
  | (DoneOutcome & { readonly safetyBackupConnection: OpenedDatabase | null })
  /** No safety backup, and no connection of R8 is open. */
  | UnfinishedOutcome
  | UnreadableOutcome
  /**
   * No safety backup, and a connection to `data/home.db` may be open that could not be shown closed:
   * open and rename nothing any more, lock the slot and ask for a full restart. For the connection
   * the slot names, R8 already marked it there with `restartRequired`.
   */
  | {
      readonly status: 'restart-required';
      /** How R8 itself ended. */
      readonly ended: UnfinishedOutcome;
      /** The connection that may be open; null if nobody can name it. */
      readonly connection: OpenedDatabase | null;
    };

/** The failed look at or read of a file in `data/files/` that ended the backup, or null. */
interface NotedFailure {
  storedFile: StoredFileFailure | null;
}

/** What R8 opened itself, and what the backup over it could not read. */
interface Reopened extends NotedFailure {
  connection: OpenedDatabase | null;
  /** True if opening failed and left a connection that could not be shown closed. */
  leftOpen: boolean;
  /** Why the last try to open could not read `data/home.db`; null for every other end of it. */
  database: UnreadableData | null;
}

const REFUSED: UnfinishedOutcome = Object.freeze({ status: 'failed', failure: FOLDER_FAILURE });

/** The `name` reported if the slot allows no backup, which no error caused. */
const REFUSED_NAME = 'RestoreSafetyBackupRefused';

/** The step reported for opening R8's own connection, and for closing it or the start's. */
const REOPEN_STEP = 'R8-reopen';

/**
 * R8 of a restore, see the module comment. Never rejects: an error no step's contract names ends
 * as `failed` with `snapshot-failed`, after `runBackupSteps` deleted the partial outputs, so the
 * caller always learns what is open. What `report` throws is dropped.
 */
export async function runRestoreSafetyBackup(
  options: RestoreSafetyBackupOptions,
): Promise<RestoreSafetyBackupOutcome> {
  const last = options.blockedNote.take();
  const outcome = await runWithoutNote(options);
  if (!('unreadable' in outcome)) return outcome;
  const { unreadable, failure } = outcome;
  const { kind, bytesAvailable } = unreadable;
  // A lack of storage can show as another failure, and R11 could not set a `data/` aside that is no
  // folder at its own path: neither may lead to an offer (ADR-0052, addendum point 2).
  const counts =
    last.gone &&
    bytesAvailable !== null &&
    bytesAvailable >= STORAGE_RESERVE_BYTES &&
    options.isDataFolderInPlace();
  if (!counts) return { ...outcome, restartFirst: false };
  // Also before an offer: after a "no" the next process may offer it at once.
  const noted = options.blockedNote.write(kind);
  if (last.kind !== kind) return { ...outcome, restartFirst: noted };
  options.blockedNote.rememberOutlived(kind);
  return { status: 'folder-fallback-offered', reason: 'unreadable', unreadable, failure };
}

/** R8 itself: picks the connection by what the slot holds. */
async function runWithoutNote(options: RestoreSafetyBackupOptions): Promise<OutcomeWithoutNote> {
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
    return runHeld(guarded, { held, connection: held.connection, scope });
  }
  if (!failedToOpen(held)) {
    reportRefusal(report);
    return REFUSED;
  }
  return runReopened(guarded);
}

/** The start in the slot, whose connection R8 reads. */
interface HeldConnection {
  readonly held: StartedDatabase;
  readonly connection: OpenedDatabase;
  readonly scope: SlotScope;
}

/** R8 on the connection in the slot, and on one of its own if `mayReopen` says so. */
async function runHeld(
  options: RestoreSafetyBackupOptions,
  { held, connection, scope }: HeldConnection,
): Promise<OutcomeWithoutNote> {
  const { database } = connection;
  const noted: NotedFailure = { storedFile: null };
  const { ended, unexpected } = await runMapped(options, () => ({
    kind: 'handle',
    steps: options.createSteps({
      // Asked again when B2 starts: a failed ROLLBACK may have closed the connection meanwhile.
      liveDatabase: () => (heldDatabase(scope) === held ? database : null),
      onStoredFileFailure: (failure) => {
        noted.storedFile = failure;
      },
    }),
  }));
  if (ended.status === 'done') return { ...ended, safetyBackupConnection: null };
  // Whoever put another start into the slot settled what happens to the connection. And a bug says
  // nothing about the connection, so it stays open.
  if (heldDatabase(scope) !== held || unexpected) return ended;
  if (noted.storedFile !== null) return withUnreadable(options, ended, noted.storedFile);
  if (!mayReopen(held, ended)) return ended;

  const close = tryClose(connection);
  replaceHeldDatabase(close.closed ? { ...held, connection: null } : lockedStart(held), scope);
  if (close.closed) return runReopened(options);
  reportReopen(options.report, close.error);
  return { status: 'restart-required', ended, connection };
}

/**
 * True if R8 may close the start's connection and open `data/home.db` anew (ADR-0052, addendum
 * point 5): the start failed in the connection setup, and B2 ended with damage it met itself, or
 * with `error`. Damage that B3 finds in the copy does not count: the database could be read then.
 */
function mayReopen({ status }: StartedDatabase, ended: UnfinishedOutcome): boolean {
  if (status.kind !== 'failed' || status.reason !== 'connection-setup-failed') return false;
  if (ended.status !== 'failed') return false;
  const { failure } = ended;
  if (failure.code === 'snapshot-damaged') return failure.check === 'snapshot';
  return failure.code === 'snapshot-failed' && failure.step === 'B2' && failure.reason === 'error';
}

/** `held`, marked so that nothing in this runtime opens `data/home.db` or uses its connection. */
function lockedStart(held: StartedDatabase): StartedDatabase {
  const { status } = held;
  return status.kind === 'failed'
    ? { ...held, status: { ...status, restartRequired: true } }
    : held;
}

/** R8 on a connection of its own, which ends closed or with the caller. */
async function runReopened(options: RestoreSafetyBackupOptions): Promise<OutcomeWithoutNote> {
  const reopened: Reopened = {
    connection: null,
    leftOpen: false,
    storedFile: null,
    database: null,
  };
  const { ended, unexpected } = await runMapped(options, () => ({
    kind: 'no-handle',
    reopen: () => reopen(options, reopened),
  }));
  const { connection } = reopened;
  if (ended.status === 'done') return { ...ended, safetyBackupConnection: connection };
  if (reopened.leftOpen) return { status: 'restart-required', ended, connection: null };
  if (connection === null) {
    const { database } = reopened;
    if (unexpected || database === null || ended.status !== 'failed') return ended;
    return { ...ended, unreadable: database };
  }
  const close = tryClose(connection);
  if (close.closed) {
    const { storedFile } = reopened;
    return unexpected || storedFile === null ? ended : withUnreadable(options, ended, storedFile);
  }
  reportReopen(options.report, close.error);
  return { status: 'restart-required', ended, connection };
}

/**
 * `ended` with what cannot be read, if the backup ended on it and it fails a second time, too: a
 * fault that passed leaves no trace. Only reason `error` counts, so neither full storage nor a file
 * that changed does. A cancel during the second read wins over the failure.
 */
async function withUnreadable(
  options: RestoreSafetyBackupOptions,
  ended: UnfinishedOutcome,
  { bytesAvailable, stillFails }: StoredFileFailure,
): Promise<UnfinishedOutcome | UnreadableOutcome> {
  if (ended.status !== 'failed') return ended;
  const { failure } = ended;
  if (!('reason' in failure) || failure.reason !== 'error') return ended;
  const unreadable = await stillFails();
  if (options.signal.aborted) return CANCELLED;
  return unreadable ? { ...ended, unreadable: { kind: 'stored-files', bytesAvailable } } : ended;
}

/**
 * Opens `data/home.db`, and exactly once more if SQLite says that it cannot read the file: a passing
 * read error looks the same (ADR-0052, addendum point 1). `openOnce` returns only after the first
 * connection was shown closed. No second try after a cancel; `runSafetyBackup` then ends R8.
 */
async function reopen(
  options: RestoreSafetyBackupOptions,
  reopened: Reopened,
): Promise<ReopenResult> {
  const open = options.loadOpener((unreadable) => {
    reopened.database = unreadable;
  });
  const first = await openOnce(options, reopened, open);
  if (first.status !== 'unreadable' || options.signal.aborted) return first;
  return openOnce(options, reopened, open);
}

/**
 * Opens `data/home.db` and notes the connection before anything else can fail. A failure to open is
 * reported and classified; never with a connection that may still be open, which rejects.
 */
async function openOnce(
  options: RestoreSafetyBackupOptions,
  reopened: Reopened,
  open: () => Promise<OpenedDatabase>,
): Promise<ReopenResult> {
  let connection: OpenedDatabase;
  // Only the last try counts (addendum point 1).
  reopened.database = null;
  try {
    connection = await open();
  } catch (error) {
    reopened.leftOpen = error instanceof RestoredConnectionNotClosedError;
    if (reopened.leftOpen) throw error;
    reportReopen(options.report, error);
    return classifyOpenError(error);
  }
  reopened.connection = connection;
  const steps = options.createSteps({
    liveDatabase: () => connection.database,
    onStoredFileFailure: (failure) => {
      reopened.storedFile = failure;
    },
  });
  return { status: 'opened', steps };
}

/**
 * What one failure to open `data/home.db` says (ADR-0052). Only a result code that home-core read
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

/** How `runSafetyBackup` ended. */
interface MappedOutcome {
  readonly ended: SafetyBackupOutcome;
  /**
   * True if it threw something no contract names. `ended` then is a failure in B2 only by name: it
   * may come from any step and says nothing about the database or its connection.
   */
  readonly unexpected: boolean;
}

/** `runSafetyBackup` on `source`; whatever is thrown becomes a reported failure. */
async function runMapped(
  options: RestoreSafetyBackupOptions,
  source: () => SafetyBackupSource,
): Promise<MappedOutcome> {
  try {
    const { files, deviceBackup, signal, report } = options;
    const ended = await runSafetyBackup({ files, deviceBackup, signal, report, source: source() });
    return { ended, unexpected: false };
  } catch (error) {
    const ended = failed(options, { failure: FOLDER_FAILURE, error, phase: 'B2' });
    return { ended, unexpected: true };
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
