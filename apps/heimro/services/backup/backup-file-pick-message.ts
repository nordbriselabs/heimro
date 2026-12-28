/**
 * The message for a backup file that could not be fetched (ADR-0044 "Picking"): what happened, what
 * was wrong and what now, from the texts of `de.ts` under `backupFilePick` (`apps/heimro/CLAUDE.md` →
 * "Error messages"). Decided by the fixed code alone, so it can hold no path, name or error text.
 */
import type { TFunction } from 'i18next';

import type { FilePickFailure } from '../files/expo-document-picker';

/**
 * A button of the message. `manage-storage` opens the device's storage settings; the screen leaves it
 * out where `storageSettingsOpener()` is null (iOS).
 */
export type BackupFilePickAction = 'pick-again' | 'manage-storage';

/** The message of one failure, ready to show. */
export interface BackupFilePickMessage {
  readonly title: string;
  readonly message: string;
  /** The buttons, in order, each with its label. */
  readonly actions: readonly { readonly action: BackupFilePickAction; readonly label: string }[];
}

const TEXT_KEYS = {
  'no-picker': 'backupFilePick.noPicker',
  busy: 'backupFilePick.busy',
  unreadable: 'backupFilePick.unreadable',
  'storage-full': 'backupFilePick.storageFull',
  failed: 'backupFilePick.failed',
} as const satisfies Record<FilePickFailure, string>;

/** Maps a failure to its message. */
export function backupFilePickMessage(
  failure: FilePickFailure,
  t: TFunction,
): BackupFilePickMessage {
  const pickAgain = { action: 'pick-again', label: t('backupFilePick.action.pickAgain') } as const;
  const manageStorage = {
    action: 'manage-storage',
    label: t('backupFilePick.action.manageStorage'),
  } as const;
  return {
    title: t('backupFilePick.title'),
    message: t(TEXT_KEYS[failure]),
    actions: failure === 'storage-full' ? [manageStorage, pickAgain] : [pickAgain],
  };
}
