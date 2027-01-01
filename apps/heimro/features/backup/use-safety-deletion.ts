/**
 * Deleting a safety backup from the backup screen (#514, ADR-0055 §4). How it asks, waits and is called off
 * is in `use-confirmed-deletion.ts`.
 *
 * A ZIP that cannot be read may be intact and the only copy, and nothing shows which one it is. It goes only
 * after a second question of its own, each time: also when a delete that failed is repeated.
 */
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import type {
  LiveSafetyBackupDeletion,
  SafetyBackupDeleteRequest,
} from '../../services/backup/expo-safety-backup-deletion';
import type { SafetyDeletionFacts } from '../../services/backup/safety-deletion-facts';
import { safetyDeletionQuestion, unreadableZipQuestion } from './safety-deletion-texts';
import {
  choiceOf,
  useConfirmedDeletion,
  type ConfirmedDeletion,
  type ConfirmedDeletionOptions,
  type DeletionOutcome,
  type DeletionTurn,
} from './use-confirmed-deletion';

/** What deleting a safety backup needs from the device; must be stable. */
export interface SafetyDeletionService {
  /**
   * Deletes one safety backup once the data lock is free (`deleteLiveSafetyBackup`). If it rejects, nothing
   * was deleted.
   */
  deleteSafetyBackup(request: SafetyBackupDeleteRequest): Promise<LiveSafetyBackupDeletion>;
}

/** The entry to delete with the facts of its confirmation. */
export interface SafetyDeletionTarget {
  readonly facts: SafetyDeletionFacts;
  /** What the list called it. */
  readonly name: string;
}

/** What `useSafetyDeletion` needs. */
export interface SafetyDeletionOptions extends ConfirmedDeletionOptions {
  readonly service: SafetyDeletionService;
}

/** The state and what the screen's buttons do. */
export interface SafetyDeletion extends Pick<
  ConfirmedDeletion<SafetyDeletionTarget>,
  'view' | 'clear'
> {
  /** Asks, then deletes. */
  readonly ask: (target: SafetyDeletionTarget) => void;
  /** Repeats a delete that failed, without the first question. */
  readonly repeat: (target: SafetyDeletionTarget) => void;
}

const TURN: DeletionTurn = { list: 'safety', blockedBy: ['manual', 'folders', 'copies'] };

export function useSafetyDeletion({ service, ...options }: SafetyDeletionOptions): SafetyDeletion {
  const { t } = useTranslation();
  const { ask: askUser } = options;
  const { view, start, clear } = useConfirmedDeletion<SafetyDeletionTarget>(TURN, options);

  const begin = useCallback(
    (target: SafetyDeletionTarget, asksFirst: boolean) => {
      const { facts } = target;
      const { backup } = facts.entry;
      start({
        key: backup === 'safety' ? backup : backup.keptAt,
        facts: target,
        question: asksFirst ? safetyDeletionQuestion(target, t) : null,
        remove: async (signal): Promise<DeletionOutcome> => {
          const first = await service.deleteSafetyBackup({ facts, signal });
          if (first.status !== 'confirm-unreadable') return first;
          const { zip } = first;
          if (signal.aborted) return { status: 'declined' };
          const choice = await choiceOf(askUser, unreadableZipQuestion(target, zip, t));
          if (choice === 'cancel' || signal.aborted) return { status: 'declined' };
          const second = await service.deleteSafetyBackup({
            facts,
            confirmedUnreadable: zip,
            signal,
          });
          // It never asks twice for the same ZIP. If it did, nothing was deleted.
          return second.status === 'confirm-unreadable' ? { status: 'reload' } : second;
        },
      });
    },
    [service, askUser, start, t],
  );
  const ask = useCallback((target: SafetyDeletionTarget) => begin(target, true), [begin]);
  const repeat = useCallback((target: SafetyDeletionTarget) => begin(target, false), [begin]);
  return { view, ask, repeat, clear };
}
