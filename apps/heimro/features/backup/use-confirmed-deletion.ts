/**
 * One delete at a time in each list of the backup screen (`use-deletion.ts` #513, `use-safety-deletion.ts`
 * #514, `use-data-folder-deletion.ts` #515, `use-copies-before-restore-deletion.ts` #735): asks the user first,
 * then deletes. A tap while one runs starts nothing, and none starts while a list of its `blockedBy` asks or
 * deletes.
 *
 * The delete can wait for the data lock. Leaving the screen calls it off, so nothing goes while the user
 * is not there to see it. If the wait never ends, that is also the way out where the app cannot tell
 * (`stuck-check.ts` tells of the known cases).
 */
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';

import type { CancelSignal } from '../../services/backup/backup-service';
import type { LiveBackupDeletion } from '../../services/backup/expo-shown-backup-deletion';
import type { AskDialog, Dialog } from '../../services/dialog';

/** The answer to the confirmation. */
export type DeletionChoice = 'delete' | 'cancel';

/** How far a delete is, or how the last one ended. `Facts`: what its confirmation said. */
export type DeletionView<Facts> =
  | { readonly kind: 'none' }
  /** Confirmed; it waits for the data lock or deletes. */
  | { readonly kind: 'deleting' }
  /** Deleted; `leavesEntries`: entries that are not from the app stay in its folder. */
  | { readonly kind: 'deleted'; readonly facts: Facts; readonly leavesEntries: boolean }
  /** It may still be there in full or in part. `again`: an earlier try failed too. */
  | { readonly kind: 'failed'; readonly facts: Facts; readonly again: boolean }
  /** Nothing was deleted, for this reason. */
  | { readonly kind: 'not-deleted'; readonly reason: NotDeletedReason };

/** Why nothing was deleted. */
export type NotDeletedReason =
  | Exclude<LiveBackupDeletion['status'], 'done'>
  /** Only for a data folder and the copies from before a restore: nothing shows that it is the chosen one. */
  | 'not-recognisable'
  /** Only for the same two: the app could not look at what is on the device. */
  | 'not-checked';

/** How a delete ended. `declined`: the user said no to a further question, so there is nothing to say. */
export type DeletionOutcome =
  LiveBackupDeletion | { readonly status: 'declined' | 'not-recognisable' | 'not-checked' };

/** The lists of the screen that can delete. */
export type DeletionList = 'manual' | 'safety' | 'folders' | 'copies';

/** The lists that ask or delete right now: one ref for the whole screen. */
export interface RunningDeletions {
  readonly current: Set<DeletionList>;
}

/** Which list deletes, and which ones it never runs next to; must be stable. */
export interface DeletionTurn {
  readonly list: DeletionList;
  readonly blockedBy: readonly DeletionList[];
}

/** One delete, ready to run. */
export interface ConfirmedDeletionStart<Facts> {
  /** What the entry is recognised by after a failure. */
  readonly key: string | number;
  readonly facts: Facts;
  /** The question before it, or null to repeat a delete with these `facts` that failed. */
  readonly question: Dialog<DeletionChoice> | null;
  /** Deletes, once the user agreed. If it rejects, nothing was deleted. */
  readonly remove: (signal: CancelSignal) => Promise<DeletionOutcome>;
}

/** What the screen passes for each list. */
export interface ConfirmedDeletionOptions {
  readonly ask: AskDialog;
  /** Whether something else runs, such as a backup, a share or a copy: nothing may be deleted then. */
  readonly isBlocked: boolean;
  readonly runningDeletions: RunningDeletions;
  /** Called after each delete; `ran`: something may have been deleted. */
  readonly onEnd: (ran: boolean) => void;
}

/** The state and what the screen's buttons do. */
export interface ConfirmedDeletion<Facts> {
  readonly view: DeletionView<Facts>;
  readonly start: (deletion: ConfirmedDeletionStart<Facts>) => void;
  /** The facts of the last delete of the entry `key` if it failed, else undefined. */
  readonly failedFacts: (key: string | number) => Facts | undefined;
  /** Drops the message of the last delete. */
  readonly clear: () => void;
}

const NONE = Object.freeze({ kind: 'none' });

/** A delete that rejected: nothing was deleted, so the entry is still there. */
const NOTHING_ERASED: LiveBackupDeletion = Object.freeze({ status: 'done', remains: 'zip' });

/** The answer to `question`. One that could not be asked counts as "Abbrechen", so nothing stays locked. */
export async function choiceOf(
  ask: AskDialog,
  question: Dialog<DeletionChoice>,
): Promise<DeletionChoice> {
  try {
    return await ask(question);
  } catch {
    return 'cancel';
  }
}

export function useConfirmedDeletion<Facts>(
  { list, blockedBy }: DeletionTurn,
  { ask, isBlocked, runningDeletions, onEnd }: ConfirmedDeletionOptions,
): ConfirmedDeletion<Facts> {
  const [view, setView] = useState<DeletionView<Facts>>(NONE);
  /** Each entry whose last delete failed, with what its confirmation said. */
  const [failed, setFailed] = useState<ReadonlyMap<string | number, Facts>>(new Map());
  /** The signal of the running delete, its question included; a ref, so a second tap sees it at once. */
  const running = useRef<{ aborted: boolean } | null>(null);
  const latest = useRef({ isBlocked, onEnd });
  useEffect(() => {
    latest.current = { isBlocked, onEnd };
  }, [isBlocked, onEnd]);

  const end = useCallback(() => {
    running.current = null;
    runningDeletions.current.delete(list);
  }, [runningDeletions, list]);

  // The cleanup runs when the screen loses the focus. Nothing was deleted by then, or this delete would
  // have ended: from its last check on it is one synchronous step.
  useFocusEffect(
    useCallback(
      () => () => {
        if (running.current === null) return;
        running.current.aborted = true;
        end();
        setView({ kind: 'not-deleted', reason: 'cancelled' });
      },
      [end],
    ),
  );

  const start = useCallback(
    ({ key, facts, question, remove }: ConfirmedDeletionStart<Facts>) => {
      if (running.current !== null || latest.current.isBlocked) return;
      if (blockedBy.some((other) => runningDeletions.current.has(other))) return;
      const signal = { aborted: false };
      running.current = signal;
      runningDeletions.current.add(list);

      const run = async (): Promise<void> => {
        const choice = question === null ? 'delete' : await choiceOf(ask, question);
        if (signal.aborted) return;
        if (choice === 'cancel') {
          end();
          return;
        }
        let outcome: DeletionOutcome;
        if (latest.current.isBlocked) {
          // Something began behind the question.
          outcome = { status: 'reload' };
        } else {
          setView({ kind: 'deleting' });
          outcome = await remove(signal).catch(() => NOTHING_ERASED);
        }
        if (signal.aborted) return;
        end();
        if (outcome.status !== 'done') {
          setView(
            outcome.status === 'declined' ? NONE : { kind: 'not-deleted', reason: outcome.status },
          );
          latest.current.onEnd(false);
          return;
        }
        const { remains } = outcome;
        setFailed((earlier) => {
          const next = new Map(earlier);
          if (remains === 'zip') next.set(key, facts);
          else next.delete(key);
          return next;
        });
        setView(
          remains === 'zip'
            ? { kind: 'failed', facts, again: failed.has(key) }
            : { kind: 'deleted', facts, leavesEntries: remains === 'refused-entries' },
        );
        latest.current.onEnd(true);
      };
      void run();
    },
    [ask, failed, list, blockedBy, runningDeletions, end],
  );

  const failedFacts = useCallback((key: string | number) => failed.get(key), [failed]);
  const clear = useCallback(() => setView(NONE), []);
  return { view, start, failedFacts, clear };
}
