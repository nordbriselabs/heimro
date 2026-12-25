/**
 * Locks `data/home.db` for this runtime after a restore could not be finished (ADR-0012 §5,
 * ADR-0046 §5): the database slot holds the failed status `restore-recovery-failed`. While it does,
 * neither the start (`startDatabaseOnce`) nor the retry of safe mode (`retryCanHelp`) opens the
 * file. The slot survives Fast Refresh, but not a JavaScript reload; for that ADR-0046 §5 has the
 * latch in process memory.
 *
 * For the repair at start and for the running restore: both lock through `lockForRestoreRecovery` when
 * they could not finish (`run-restore-recovery.ts`, `run-restore.ts`). R10 of the running restore holds
 * the same start through `restoreRecoveryFailedStart` (`close-before-swap.ts`).
 */
import { heldDatabase, holdDatabase, releaseDatabase, type SlotScope } from './live-database-slot';
import type { OpenedDatabase, StartedDatabase } from './start-database';

/** What `holdRestoreRecoveryFailed` needs. */
export interface HoldRestoreRecoveryFailedOptions {
  /** True if a connection may still be open, so only a full restart of the app helps. */
  readonly restartRequired: boolean;
  /** Where the slot lives; `globalThis` in the app. */
  readonly scope?: SlotScope;
}

/**
 * The slot holds a ready database, and the caller did not say that its connection may be open
 * after a failed close. A programming error: the database is in use, and nothing was replaced.
 */
export class DatabaseInUseError extends Error {
  override readonly name = 'DatabaseInUseError';
  readonly code = 'databaseInUse';

  constructor() {
    super('the database is in use; its start must not be replaced');
  }
}

/**
 * Puts `restore-recovery-failed` into the slot in one synchronous step, so no other code sees it
 * empty: into an empty slot, instead of a failed start, or, only with `restartRequired`, instead of
 * a ready start whose connection the caller could not show closed. Returns what the slot holds.
 *
 * Closes nothing. A connection the slot names may still be open, so it stays named there, and the
 * status then has `restartRequired` whatever the caller passed. A restart the held status already
 * required stays required too.
 *
 * The caller holds the data lock, or runs before anything else can use the database. Repositories
 * built over a replaced ready start refuse every call from now on (`liveConnectionState`); the
 * caller hands out new ones with `renewLiveDataAccess`.
 *
 * @throws {DatabaseInUseError} for a ready start without `restartRequired`; the slot stays as it is.
 */
export function holdRestoreRecoveryFailed(
  options: HoldRestoreRecoveryFailedOptions,
): StartedDatabase {
  const scope = options.scope ?? globalThis;
  const held = heldDatabase(scope);
  if (held?.status.kind === 'ready' && !options.restartRequired) throw new DatabaseInUseError();

  const connection = held?.connection ?? null;
  const alreadyRequired = held?.status.kind === 'failed' && held.status.restartRequired;
  const locked = restoreRecoveryFailedStart(
    options.restartRequired || alreadyRequired || connection !== null,
    connection,
  );
  releaseDatabase(scope);
  holdDatabase(locked, scope);
  return locked;
}

/**
 * `holdRestoreRecoveryFailed` for the end of a start repair or of a restore that could not be
 * finished: never throws. A database that became ready next to it is a second connection nobody
 * planned, so the slot then asks for a restart instead of that database being taken for usable.
 */
export function lockForRestoreRecovery(options: HoldRestoreRecoveryFailedOptions): StartedDatabase {
  const besideReady = heldDatabase(options.scope)?.status.kind === 'ready';
  return holdRestoreRecoveryFailed({
    ...options,
    restartRequired: options.restartRequired || besideReady,
  });
}

/**
 * The failed start `restore-recovery-failed`, for the slot: `connection` is one that may still be
 * open, and then `restartRequired` is true. Also what R10 of a running restore holds
 * (`close-before-swap.ts`). Changes nothing itself.
 */
export function restoreRecoveryFailedStart(
  restartRequired: boolean,
  connection: OpenedDatabase | null,
): StartedDatabase {
  return {
    status: {
      kind: 'failed',
      reason: 'restore-recovery-failed',
      restartRequired,
      storageFull: false,
      bytesNeeded: null,
    },
    connection,
    // Never `ready`: the start cleanup and the housekeeping run only after a normal start.
    dataFolder: 'unexpected',
  };
}
