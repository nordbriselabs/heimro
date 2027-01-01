/**
 * Deleting all the copies from before a restore that the backup screen shows (#735, ADR-0061 §2). How it asks,
 * waits and is called off is in `use-confirmed-deletion.ts`.
 *
 * They go together or not at all up to the first one. After an error some can be gone: then another try asks
 * again, about the ones the new list has.
 */
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import type { CopyBeforeRestore } from '../../services/backup/copies-before-restore';
import type {
  CopiesBeforeRestoreDeleteRequest,
  LiveCopiesBeforeRestoreDeletion,
} from '../../services/backup/expo-copies-before-restore-deletion';
import { copiesDeletionQuestion } from './copies-before-restore-texts';
import { nextFrame } from './next-frame';
import {
  useConfirmedDeletion,
  type ConfirmedDeletion,
  type ConfirmedDeletionOptions,
  type DeletionOutcome,
  type DeletionTurn,
} from './use-confirmed-deletion';

/** What deleting these copies needs from the device; must be stable. */
export interface CopiesBeforeRestoreDeletionService {
  /**
   * Deletes the copies shown once the data lock is free (`deleteLiveCopiesBeforeRestore`). If it rejects,
   * nothing was deleted.
   */
  deleteCopiesBeforeRestore(
    request: CopiesBeforeRestoreDeleteRequest,
  ): Promise<LiveCopiesBeforeRestoreDeletion>;
}

/** All the copies of the list, as the question names them. */
export type ShownCopies = readonly CopyBeforeRestore[];

/** What `useCopiesBeforeRestoreDeletion` needs. */
export interface CopiesBeforeRestoreDeletionOptions extends ConfirmedDeletionOptions {
  readonly service: CopiesBeforeRestoreDeletionService;
}

/** The state and what the screen's buttons do. */
export interface CopiesBeforeRestoreDeletion extends Pick<
  ConfirmedDeletion<ShownCopies>,
  'view' | 'clear'
> {
  /** Asks, then deletes all of `copies`. Also for another try: what the user agreed to has changed. */
  readonly ask: (copies: ShownCopies) => void;
}

const TURN: DeletionTurn = { list: 'copies', blockedBy: ['manual', 'safety', 'folders'] };

/** There is only one delete for the whole list. */
const KEY = 'copies';

export function useCopiesBeforeRestoreDeletion({
  service,
  ...options
}: CopiesBeforeRestoreDeletionOptions): CopiesBeforeRestoreDeletion {
  const { t } = useTranslation();
  const { view, start, clear } = useConfirmedDeletion<ShownCopies>(TURN, options);

  const ask = useCallback(
    (copies: ShownCopies) => {
      start({
        key: KEY,
        facts: copies,
        question: copiesDeletionQuestion(copies, t),
        remove: async (signal): Promise<DeletionOutcome> => {
          // The delete blocks the JS thread, so the screen says that it waits before it.
          await nextFrame();
          const deletion = await service
            .deleteCopiesBeforeRestore({ shown: copies, signal })
            .catch(() => ({ status: 'not-checked' }) as const);
          if (deletion.status !== 'done') return deletion;
          // `zip` stands for whatever may still be there.
          return { status: 'done', remains: deletion.remains === 'copies' ? 'zip' : 'nothing' };
        },
      });
    },
    [service, start, t],
  );
  return { view, ask, clear };
}
