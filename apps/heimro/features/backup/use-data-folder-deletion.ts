/**
 * Deleting a data folder set aside from the backup screen (#515, ADR-0055 §4). How it asks, waits and is
 * called off is in `use-confirmed-deletion.ts`.
 *
 * If the delete sees no data of the app (`confirm-without-data`), the folder may be all that is left. It goes
 * only after a second question of its own, for this very entry, each time.
 */
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import type { DataFolderDeletionFacts } from '../../services/backup/data-folder-deletion-facts';
import type {
  DataFolderDeleteRequest,
  LiveDataFolderDeletion,
} from '../../services/backup/expo-data-folder-aside-deletion';
import { folderDeletionQuestion, folderWithoutDataQuestion } from './data-folder-texts';
import { nextFrame } from './next-frame';
import {
  choiceOf,
  useConfirmedDeletion,
  type ConfirmedDeletion,
  type ConfirmedDeletionOptions,
  type DeletionOutcome,
  type DeletionTurn,
} from './use-confirmed-deletion';

/** What deleting a data folder needs from the device; must be stable. */
export interface DataFolderDeletionService {
  /**
   * Deletes one data folder set aside once the data lock is free (`deleteLiveDataFolderAside`). If it
   * rejects, nothing was deleted.
   */
  deleteDataFolderAside(request: DataFolderDeleteRequest): Promise<LiveDataFolderDeletion>;
}

/** The folder to delete with the facts of its confirmation. */
export interface DataFolderDeletionTarget {
  readonly facts: DataFolderDeletionFacts;
  /** What the list called it. */
  readonly name: string;
}

/** What `useDataFolderDeletion` needs. */
export interface DataFolderDeletionOptions extends ConfirmedDeletionOptions {
  readonly service: DataFolderDeletionService;
}

/** The state and what the screen's buttons do. */
export interface DataFolderDeletion extends Pick<
  ConfirmedDeletion<DataFolderDeletionTarget>,
  'view' | 'clear'
> {
  /** Asks, then deletes. Also for another try: a part may be gone, so what the user agreed to has changed. */
  readonly ask: (target: DataFolderDeletionTarget) => void;
}

const TURN: DeletionTurn = { list: 'folders', blockedBy: ['manual', 'safety', 'copies'] };

export function useDataFolderDeletion({
  service,
  ...options
}: DataFolderDeletionOptions): DataFolderDeletion {
  const { t } = useTranslation();
  const { ask: askUser } = options;
  const { view, start, clear } = useConfirmedDeletion<DataFolderDeletionTarget>(TURN, options);

  const ask = useCallback(
    (target: DataFolderDeletionTarget) => {
      const { facts } = target;
      const remove = async (
        request: DataFolderDeleteRequest,
      ): Promise<LiveDataFolderDeletion | { readonly status: 'not-checked' }> => {
        // The delete blocks the JS thread, so the screen says that it waits before it.
        await nextFrame();
        return service.deleteDataFolderAside(request).catch(() => ({ status: 'not-checked' }));
      };
      start({
        key: facts.folder.deletableName ?? '',
        facts: target,
        question: folderDeletionQuestion(target, t),
        remove: async (signal): Promise<DeletionOutcome> => {
          const first = await remove({ facts, signal });
          if (first.status !== 'confirm-without-data') return outcomeOf(first);
          if (signal.aborted) return { status: 'declined' };
          const choice = await choiceOf(askUser, folderWithoutDataQuestion(target, t));
          if (choice === 'cancel' || signal.aborted) return { status: 'declined' };
          return outcomeOf(await remove({ facts, confirmedWithoutData: true, signal }));
        },
      });
    },
    [service, askUser, start, t],
  );
  return { view, ask, clear };
}

function outcomeOf(
  deletion: LiveDataFolderDeletion | { readonly status: 'not-checked' },
): DeletionOutcome {
  // It never asks twice. If it did, nothing was deleted.
  if (deletion.status === 'confirm-without-data') return { status: 'reload' };
  if (deletion.status !== 'done') return deletion;
  const { remains } = deletion;
  // `zip` stands for whatever may still be there.
  return { status: 'done', remains: remains === 'folder' ? 'zip' : remains };
}
