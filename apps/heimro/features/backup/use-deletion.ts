/**
 * Deleting a manual backup or a further copy from the backup screen (#513, ADR-0034 §4). How it asks, waits
 * and is called off is in `use-confirmed-deletion.ts`.
 */
import { useCallback } from 'react';

import type { DeletionFacts } from '../../services/backup/deletion-facts';
import type {
  BackupDeleteRequest,
  LiveBackupDeletion,
} from '../../services/backup/expo-shown-backup-deletion';
import type { ShownManualBackups } from '../../services/backup/shown-backup-deletion';
import {
  useConfirmedDeletion,
  type ConfirmedDeletion,
  type ConfirmedDeletionOptions,
  type ConfirmedDeletionStart,
  type DeletionTurn,
} from './use-confirmed-deletion';

/** What deleting needs from the device; must be stable. */
export interface DeletionService {
  /**
   * Deletes one backup or further copy once the data lock is free (`deleteLiveManualBackup`). If it
   * rejects, nothing was deleted.
   */
  deleteBackup(request: BackupDeleteRequest): Promise<LiveBackupDeletion>;
}

/** One delete, ready to run. */
export interface DeletionStart extends Pick<
  ConfirmedDeletionStart<DeletionFacts>,
  'facts' | 'question'
> {
  readonly shown: ShownManualBackups;
}

/** What `useDeletion` needs. */
export interface DeletionOptions extends ConfirmedDeletionOptions {
  readonly service: DeletionService;
}

/** The state and what the screen's buttons do; `failedFacts` takes the `<ms>` of a folder. */
export interface Deletion extends Omit<ConfirmedDeletion<DeletionFacts>, 'start'> {
  readonly start: (deletion: DeletionStart) => void;
}

/** It does not wait for the safety backups' delete yet, nor that one for this (#702). */
const TURN: DeletionTurn = { list: 'manual', blockedBy: ['folders'] };

export function useDeletion({ service, ...options }: DeletionOptions): Deletion {
  const deletion = useConfirmedDeletion<DeletionFacts>(TURN, options);
  const { start: startConfirmed } = deletion;
  const start = useCallback(
    ({ facts, shown, question }: DeletionStart) =>
      startConfirmed({
        key: facts.takenAt,
        facts,
        question,
        remove: (signal) => service.deleteBackup({ facts, shown, signal }),
      }),
    [service, startConfirmed],
  );
  return { ...deletion, start };
}
