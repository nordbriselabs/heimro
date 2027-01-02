/**
 * The rules every form shares for what may follow a save (#401): "Zuhause anlegen", "Zuhause
 * bearbeiten" and the name form of Rooms, Floors and Walls. One place, so no form can forget a path
 * that writes – button, suggestion or keyboard:
 *
 * - After an error without a button (a failed rollback, an unreadable stored value) nothing
 *   saves again: the message asks for a restart or an update, and after a failed rollback the
 *   connection may still be inside the transaction (home-core docs). The data access stops a
 *   failed rollback app-wide as well (`guarded-repositories.ts`, #403): every later call of any
 *   screen throws `RestartRequiredError`, which maps to its own restart message, also without a
 *   button, so this lock closes too.
 * - After an error whose button is "Neu laden" (an uncertain commit, a Room gone, …) what is
 *   stored is open: nothing saves until "Neu laden" has read it, and a failed read keeps it so.
 * - Once the screen is being left, nothing saves again.
 */
import { useRef, useState } from 'react';

import {
  repositoryErrorKeys,
  type RepositoryErrorKeys,
} from '../../services/data-access/repository-error-message';
import { isRollbackFailed } from '../../services/database/rollback-failed';

/** A save, or a read of "Neu laden", that threw; `repositoryErrorKeys` maps its error. */
export interface FailedSave {
  readonly kind: 'failed';
  readonly error: unknown;
}

/**
 * "Neu laden" found that what is stored differs from the input: the form says so, and saving is
 * open again. Not that nothing is stored: the save may have landed and the input changed since
 * (#753).
 */
export interface NotSaved {
  readonly kind: 'not-saved';
}

/**
 * What "Neu laden" found after an uncertain or refused save: leave the screen because the entity
 * it belongs to is gone (`leave`) or because the save landed after all (`saved`), say that what is
 * stored differs from the input (`not-saved`, see `NotSaved`), stay with the input without a notice
 * where the stored state cannot tell (`stay`), or show a failed read or that the entry itself or what
 * it belongs to is deleted (`EntryDeletedError`, `ParentDeletedError`).
 */
export type SaveRecheck =
  | { readonly kind: 'leave' }
  | { readonly kind: 'saved' }
  | NotSaved
  | { readonly kind: 'stay' }
  | FailedSave;

/** What a form shows below its fields: a save's outcome `O`, or what "Neu laden" found. */
export type ShownOutcome<O> = O | NotSaved | FailedSave;

/** Any outcome; only `failed` carries an error. */
interface AnyOutcome {
  readonly kind: string;
}

function isFailedSave(outcome: AnyOutcome): outcome is FailedSave {
  return outcome.kind === 'failed' && 'error' in outcome;
}

/** Not `RestartRequiredError`: a call refused after a failed rollback wrote nothing itself. */
function endedWithRollbackFailed(outcome: AnyOutcome | null): boolean {
  return outcome !== null && isFailedSave(outcome) && isRollbackFailed(outcome.error);
}

/** The message keys of a failed save or read, or null for any other outcome. */
export function saveFailureKeys(outcome: AnyOutcome | null): RepositoryErrorKeys | null {
  if (outcome === null || !isFailedSave(outcome)) return null;
  return repositoryErrorKeys(outcome.error);
}

/**
 * Whether `outcome` leaves open what is stored, so "Neu laden" must read it before the next save
 * ("Speichern nicht bestätigt", "Bereits gespeichert", the entity gone, …): after a try that
 * landed, saving other input under the same ID would answer "Bereits gespeichert" for input never
 * stored. The default of `SaveLockOptions.opensRecheck`.
 */
export function needsRecheck(outcome: AnyOutcome | null): boolean {
  return saveFailureKeys(outcome)?.action?.kind === 'reload';
}

/**
 * Whether no save may follow: while a recheck is pending, or after an error without a button,
 * which asks for a restart or an update – saving again would not help and could write on a
 * broken connection.
 */
function writesLocked(outcome: AnyOutcome | null, recheckPending: boolean): boolean {
  if (recheckPending) return true;
  const failure = saveFailureKeys(outcome);
  return failure !== null && failure.action === null;
}

/** Options of `useSaveLock`. */
export interface SaveLockOptions<O> {
  /** Leaves the screen; `useSaveLock` calls it at most once. */
  readonly leave: () => void;
  /**
   * Strategy: which shown outcome leaves what is stored open until "Neu laden". Defaults to
   * `needsRecheck`; a form whose retry under the same IDs is always safe may narrow it.
   */
  readonly opensRecheck?: (outcome: ShownOutcome<O> | null) => boolean;
}

/** What a form reads and calls; see `useSaveLock`. */
export interface SaveLock<O> {
  /** What the form shows below its fields, or null. */
  readonly outcome: ShownOutcome<O> | null;
  /** The message keys of `outcome` if it failed, else null. */
  readonly failure: RepositoryErrorKeys | null;
  /** Set while what is stored is open; "Erneut versuchen" of a failed read then reads again. */
  readonly recheckPending: boolean;
  /**
   * Whether the shown save may have landed although it reported an error: while `recheckPending`,
   * and after a failed rollback, which can follow a commit that lands later (ADR-0058).
   */
  readonly maybeSaved: boolean;
  /** Whether the form hides every way to save (button, suggestions) in this render. */
  readonly writesHidden: boolean;
  /** Whether a save may start now; reads the lock set at once, not the last render's. */
  readonly mayWrite: () => boolean;
  /** Shows `next`; the lock follows it at once. */
  readonly show: (next: ShownOutcome<O> | null) => void;
  /** Marks the screen as left, then leaves it; later saves and rechecks do nothing. */
  readonly leaveOnce: () => void;
  /** "Neu laden": runs `read` (unless the screen is being left) and acts on what it found. */
  readonly recheck: (read: () => SaveRecheck) => void;
}

/**
 * The shown outcome of a form with the shared lock rules (see the file comment). The lock is kept
 * in a ref as well, set with the state, so a second tap before the next render cannot write.
 */
export function useSaveLock<O extends AnyOutcome>({
  leave,
  opensRecheck = needsRecheck,
}: SaveLockOptions<O>): SaveLock<O> {
  const [outcome, setOutcome] = useState<ShownOutcome<O> | null>(null);
  const [recheckPending, setRecheckPending] = useState(false);
  const left = useRef(false);
  const writesLockedNow = useRef(false);

  const showWith = (next: ShownOutcome<O> | null, pending: boolean) => {
    writesLockedNow.current = writesLocked(next, pending);
    setOutcome(next);
    setRecheckPending(pending);
  };

  const leaveOnce = () => {
    left.current = true;
    leave();
  };

  const recheck = (read: () => SaveRecheck) => {
    if (left.current) return;
    const checked = read();
    switch (checked.kind) {
      case 'leave':
      case 'saved':
        leaveOnce();
        return;
      case 'not-saved':
        // What is stored differs from the input: saving again is the step, so the lock opens.
        showWith(checked, false);
        return;
      case 'stay':
        showWith(null, false);
        return;
      case 'failed':
        // What is stored is still open: the lock stays until a read succeeds.
        showWith(checked, true);
        return;
    }
  };

  return {
    outcome,
    failure: saveFailureKeys(outcome),
    recheckPending,
    maybeSaved: recheckPending || endedWithRollbackFailed(outcome),
    writesHidden: writesLocked(outcome, recheckPending),
    mayWrite: () => !left.current && !writesLockedNow.current,
    show: (next) => showWith(next, opensRecheck(next)),
    leaveOnce,
    recheck,
  };
}
