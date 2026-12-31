/**
 * Deleting a manual backup or a further copy from the backup screen (#513, ADR-0034 §4): asks the user
 * first, then deletes one at a time. A tap while one runs starts nothing.
 *
 * The delete can wait for the data lock. Leaving the screen calls it off, so nothing goes while the user
 * is not there to see it. If the wait never ends, that is also the way out where the app cannot tell
 * (`stuck-check.ts` tells of the known cases).
 */
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';

import type { DeletionFacts } from '../../services/backup/deletion-facts';
import type {
  BackupDeleteRequest,
  LiveBackupDeletion,
} from '../../services/backup/expo-shown-backup-deletion';
import type { ShownManualBackups } from '../../services/backup/shown-backup-deletion';
import type { AskDialog, Dialog } from '../../services/dialog';

/** What deleting needs from the device; must be stable. */
export interface DeletionService {
  /**
   * Deletes one backup or further copy once the data lock is free (`deleteLiveManualBackup`). If it
   * rejects, nothing was deleted.
   */
  deleteBackup(request: BackupDeleteRequest): Promise<LiveBackupDeletion>;
}

/** The answer to the confirmation. */
export type DeletionChoice = 'delete' | 'cancel';

/** How far a delete is, or how the last one ended. */
export type DeletionView =
  | { readonly kind: 'none' }
  /** Confirmed; it waits for the data lock or deletes. */
  | { readonly kind: 'deleting' }
  /** Deleted; `leavesEntries`: entries that are not from the app stay in its folder. */
  | { readonly kind: 'deleted'; readonly facts: DeletionFacts; readonly leavesEntries: boolean }
  /** It may still be there in full or in part. `again`: an earlier try failed too. */
  | { readonly kind: 'failed'; readonly facts: DeletionFacts; readonly again: boolean }
  /** Nothing was deleted, for this reason. */
  | { readonly kind: 'not-deleted'; readonly reason: NotDeletedReason };

/** Why nothing was deleted. */
export type NotDeletedReason = Exclude<LiveBackupDeletion['status'], 'done'>;

/** One delete, ready to run. */
export interface DeletionStart {
  readonly facts: DeletionFacts;
  readonly shown: ShownManualBackups;
  /** The question before it, or null to repeat a delete with these `facts` that failed. */
  readonly question: Dialog<DeletionChoice> | null;
}

/** What `useDeletion` needs. */
export interface DeletionOptions {
  readonly service: DeletionService;
  readonly ask: AskDialog;
  /** Whether a backup, a share or a copy runs: nothing may be deleted then. */
  readonly isBlocked: boolean;
  /** Called after each delete; `ran`: something may have been deleted. */
  readonly onEnd: (ran: boolean) => void;
}

/** The state and what the screen's buttons do. */
export interface Deletion {
  readonly view: DeletionView;
  readonly start: (deletion: DeletionStart) => void;
  /** The facts of the last delete of this folder if it failed, else undefined. */
  readonly failedFacts: (takenAt: number) => DeletionFacts | undefined;
  /** Drops the message of the last delete. */
  readonly clear: () => void;
}

const NONE: DeletionView = Object.freeze({ kind: 'none' });

/** A delete that rejected: nothing was deleted, so the entry is still there. */
const NOTHING_ERASED: LiveBackupDeletion = Object.freeze({ status: 'done', remains: 'zip' });

export function useDeletion({ service, ask, isBlocked, onEnd }: DeletionOptions): Deletion {
  const [view, setView] = useState<DeletionView>(NONE);
  /** Each folder whose last delete failed, with what its confirmation said. */
  const [failed, setFailed] = useState<ReadonlyMap<number, DeletionFacts>>(new Map());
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
    ({ facts, shown, question }: DeletionStart) => {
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
        let outcome: LiveBackupDeletion;
        if (latest.current.isBlocked) {
          // Something began behind the question.
          outcome = { status: 'reload' };
        } else {
          setView({ kind: 'deleting' });
          outcome = await service
            .deleteBackup({ facts, shown, signal })
            .catch(() => NOTHING_ERASED);
        }
        if (signal.aborted) return;
        running.current = null;
        if (outcome.status !== 'done') {
          setView({ kind: 'not-deleted', reason: outcome.status });
          latest.current.onEnd(false);
          return;
        }
        const { remains } = outcome;
        const { takenAt } = facts;
        setFailed((earlier) => {
          const next = new Map(earlier);
          if (remains === 'zip') next.set(takenAt, facts);
          else next.delete(takenAt);
          return next;
        });
        setView(
          remains === 'zip'
            ? { kind: 'failed', facts, again: failed.has(takenAt) }
            : { kind: 'deleted', facts, leavesEntries: remains === 'refused-entries' },
        );
        latest.current.onEnd(true);
      };
      void run();
    },
    [service, ask, failed],
  );

  const failedFacts = useCallback((takenAt: number) => failed.get(takenAt), [failed]);
  const clear = useCallback(() => setView(NONE), []);
  return { view, start, failedFacts, clear };
}
