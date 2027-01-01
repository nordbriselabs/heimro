/** Results of `readKeptManualBackups` for tests of the backup screen. Synthetic data only. */
import type {
  KeptBackup,
  KeptCopy,
  KeptManualBackups,
} from '../services/backup/kept-manual-backups';

/** What a test sets of a backup; the rest is an unprotected one from normal mode. */
export type KeptBackupInput = Partial<KeptBackup> & Pick<KeptBackup, 'takenAt' | 'shareablePath'>;

/** A readable `backups/manual/` with `backups` and what `rest` sets, in the order given. */
export function keptBackupsOf(
  backups: readonly KeptBackupInput[],
  rest: {
    readonly furtherCopies?: readonly (Pick<KeptCopy, 'takenAt' | 'sizeInBytes'> &
      Partial<Pick<KeptCopy, 'mayHoldMissingFiles' | 'mayHoldFinishedPartial'>>)[];
    readonly mayHideCopies?: boolean;
  } = {},
): KeptManualBackups {
  const { furtherCopies = [], mayHideCopies = false } = rest;
  return {
    status: 'read',
    backups: backups.map((backup) => ({
      sizeInBytes: 12_300_000,
      keepReasons: [],
      // As the real list: a protected one says so by its reasons.
      mayHoldMissingFiles: backup.keepReasons?.includes('may-hold-missing-files') ?? false,
      others: { backups: backups.length - 1, furtherCopies: furtherCopies.length },
      fromNormalMode: true,
      isNotIntact: false,
      mayHoldFinishedPartial: false,
      damagedMayBeReplaced: false,
      ...backup,
    })),
    furtherCopies: furtherCopies.map((copy) => ({
      keepReasons: [],
      mayHoldMissingFiles: false,
      mayHoldFinishedPartial: false,
      ...copy,
      others: { backups: backups.length, furtherCopies: furtherCopies.length - 1 },
    })),
    shown: {
      backups: backups.map(({ takenAt }) => takenAt),
      furtherCopies: furtherCopies.map(({ takenAt }) => takenAt),
    },
    mayHideCopies,
  };
}
