/**
 * R10 of a restore while the app runs (ADR-0012 §4): closes the connection to `data/home.db` and
 * shows it closed, right before R11 renames `data/`. A connection still open then would delete the
 * restored database's `home.db-wal` when it closes (`../backup/restore-swap.ts`).
 *
 * Called by the running restore (`../backup/run-restore.ts`).
 */
import { reportingThatNeverThrows, type ReportError } from '../report-safely';
import { tryClose } from './close-connection';
import { restoreRecoveryFailedStart } from './hold-restore-recovery-failed';
import { heldDatabase, replaceHeldDatabase, type SlotScope } from './live-database-slot';
import { requiresRestart } from './start-after-restore';
import type { OpenedDatabase, StartedDatabase } from './start-database';

/** What `closeBeforeSwap` needs. */
export interface CloseBeforeSwapOptions {
  /**
   * The connection opened only for the safety backup (`SafetyBackupSource.reopen`), which the slot
   * does not know, or null. Closed and confirmed like the held one.
   */
  readonly safetyBackupConnection: OpenedDatabase | null;
  /** Receives every failed close, for logs in development builds only. */
  readonly reportError: ReportError;
  /** Where the slot lives; `globalThis` in the app. */
  readonly scope?: SlotScope;
}

/** How R10 ended. `started` is what the slot holds now; never compare it by identity. */
export type CloseBeforeSwapResult =
  /** No connection to `data/home.db` is open: R11 may rename. The slot holds the placeholder. */
  | { readonly outcome: 'closed'; readonly started: StartedDatabase }
  /**
   * A connection may still be open: rename nothing, keep the marker and the latch (ADR-0046 §5),
   * and ask for a full restart, after which the start-up recovery undoes the restore (#396). The slot
   * is locked: this runtime opens `data/home.db` no more and starts neither repair nor restore.
   */
  | { readonly outcome: 'restart-required'; readonly started: StartedDatabase };

/**
 * Closes the connection the slot names and `safetyBackupConnection`, both with their confirmed
 * `close()`, and replaces what the slot holds in one assignment, all in one synchronous step.
 *
 * - `closed`: the slot holds the placeholder, `restore-recovery-failed` without a connection and
 *   without `restartRequired`. So nothing opens `data/home.db` during the swap, and the handover
 *   after it takes the slot over (`start-after-restore.ts`). "Erneut versuchen" of the repair, which
 *   waits for the data lock, may replace the placeholder by an equal start meanwhile.
 * - `restart-required`: the same status with `restartRequired`, naming the connection that may be
 *   open (the held one if neither closed). Also if the held start already required a restart: a
 *   connection may be open that nobody can name, and the one it names is not touched again. The same
 *   if the held start is ready but names no connection, which no code produces today.
 *
 * The caller holds the data lock, with writes blocked, and wrote the marker (R9). Never throws.
 */
export function closeBeforeSwap(options: CloseBeforeSwapOptions): CloseBeforeSwapResult {
  const scope = options.scope ?? globalThis;
  const held = heldDatabase(scope);
  const heldConnection = held?.connection ?? null;
  // A ready start without a connection is in use through one that nobody can close.
  const isUnnamed = held?.status.kind === 'ready' && heldConnection === null;
  const alreadyRequired = held !== undefined && (requiresRestart(held) || isUnnamed);

  let maybeOpen = alreadyRequired ? heldConnection : null;
  const errors: unknown[] = [];
  for (const connection of [
    alreadyRequired ? null : heldConnection,
    options.safetyBackupConnection,
  ]) {
    if (connection === null) continue;
    const close = tryClose(connection);
    if (close.closed) continue;
    maybeOpen ??= connection;
    errors.push(close.error);
  }

  const restartRequired = alreadyRequired || errors.length > 0;
  const started = restoreRecoveryFailedStart(restartRequired, maybeOpen);
  replaceHeldDatabase(started, scope);
  errors.forEach(reportingThatNeverThrows(options.reportError));
  return { outcome: restartRequired ? 'restart-required' : 'closed', started };
}
