/**
 * One delete at a time on the backup screen, for its two lists (`use-deletion.ts` #513,
 * `use-safety-deletion.ts` #514): asks the user first, then deletes. A tap while one runs starts nothing.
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
export type NotDeletedReason = Exclude<LiveBackupDeletion['status'], 'done'>;

/** How a delete ended. `declined`: the user said no to a further question, so there is nothing to say. */
export type DeletionOutcome = LiveBackupDeletion | { readonly status: 'declined' };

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

/** What `useConfirmedDeletion` needs. */
export interface ConfirmedDeletionOptions {
  readonly ask: AskDialog;
  /** Whether something else runs, such as a backup, a share or a copy: nothing may be deleted then. */
  readonly isBlocked: boolean;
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

export function useConfirmedDeletion<Facts>({
  ask,
  isBlocked,
  onEnd,
}: ConfirmedDeletionOptions): ConfirmedDeletion<Facts> {
  const [view, setView] = useState<DeletionView<Facts>>(NONE);
  /** Each entry whose last delete failed, with what its confirmation said. */
  const [failed, setFailed] = useState<ReadonlyMap<string | number, Facts>>(new Map());
  /** The signal of the running delete, its question included; a ref, so a second tap sees it at once. */
  const running = useRef<{ aborted: boolean } | null>(null);
  const latest = useRef({ isBlocked, onEnd });
  useEffect(() => {
    latest.current = { isBlocked, onEnd };
  }, [isBlocked, onEnd]);

  // The cleanup runs when the screen loses the focus. Nothing was deleted by then, or this delete would
  // have ended: from its last check on it is one synchronous step.
  useFocusEffect(
    useCallback(
      () => () => {
        if (running.current === null) return;
        running.current.aborted = true;
        running.current = null;
        setView({ kind: 'not-deleted', reason: 'cancelled' });
      },
      [],
    ),
  );

  const start = useCallback(
    ({ key, facts, question, remove }: ConfirmedDeletionStart<Facts>) => {
      if (running.current !== null || latest.current.isBlocked) return;
      const signal = { aborted: false };
      running.current = signal;

      const run = async (): Promise<void> => {
        const choice = question === null ? 'delete' : await ask(question);
        if (signal.aborted) return;
        if (choice === 'cancel') {
          running.current = null;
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
        running.current = null;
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
    [ask, failed],
  );

  const failedFacts = useCallback((key: string | number) => failed.get(key), [failed]);
  const clear = useCallback(() => setView(NONE), []);
  return { view, start, failedFacts, clear };
}
