/**
 * The message of a failed photo save (#293), from the texts of `de.ts` under `photoSave`
 * (`apps/heimro/CLAUDE.md` → "Error messages"): what happened, what was wrong and what now. Decided
 * by the failure's kind only, so no message can hold a path, an ID or an error text.
 */
import { STORAGE_RESERVE_BYTES } from '@nordbrise/home-core';
import type { TFunction } from 'i18next';

import { megabytesRoundedUp } from '../storage-megabytes';
import type { PhotoSaveFailure } from './save-photo';

/**
 * A button of the message. `manage-storage` opens the device's storage settings; the screen leaves
 * it out where `storageSettingsOpener()` is null (iOS). Without `retry` the photo cannot be saved
 * any more, and the screen only offers to close.
 */
export type PhotoSaveAction = 'retry' | 'manage-storage';

/** What the texts are built with: `t` of `useTranslation()` and `format.number`. */
export interface PhotoSaveTextDeps {
  readonly t: TFunction;
  readonly formatNumber: (value: number) => string;
}

/** The message of one failure, ready to show. */
export interface PhotoSaveMessage {
  readonly title: string;
  readonly message: string;
  /** The buttons besides "Abbrechen" or "Schließen", in order, each with its label. */
  readonly actions: readonly { readonly action: PhotoSaveAction; readonly label: string }[];
}

/** Maps a failure to its message. */
export function photoSaveFailureMessage(
  failure: PhotoSaveFailure,
  { t, formatNumber }: PhotoSaveTextDeps,
): PhotoSaveMessage {
  const retry = { action: 'retry', label: t('photoSave.action.retry') } as const;
  const manageStorage = {
    action: 'manage-storage',
    label: t('photoSave.action.manageStorage'),
  } as const;
  const notSaved = (message: string, actions: PhotoSaveMessage['actions']): PhotoSaveMessage => ({
    title: t('photoSave.notSavedTitle'),
    message,
    actions,
  });

  switch (failure) {
    case 'restore-running':
      return notSaved(t('photoSave.restoreRunning'), []);
    case 'low-storage': {
      const megabytes = formatNumber(megabytesRoundedUp(STORAGE_RESERVE_BYTES));
      return notSaved(t('photoSave.lowStorage', { megabytes }), [manageStorage, retry]);
    }
    case 'storage-unavailable':
      return notSaved(t('photoSave.storageUnavailable'), [retry]);
    case 'file-not-written':
      return notSaved(t('photoSave.fileNotWritten'), [retry]);
    case 'writes-blocked':
      return notSaved(t('photoSave.writesBlocked'), [retry]);
    case 'target-missing':
      return notSaved(t('photoSave.targetMissing'), [retry]);
    case 'storage-full':
      return notSaved(t('photoSave.storageFull'), [manageStorage, retry]);
    case 'row-not-created':
      return notSaved(t('photoSave.rowNotCreated'), [retry]);
    case 'maybe-saved':
      return {
        title: t('photoSave.maybeSavedTitle'),
        message: t('photoSave.maybeSaved'),
        actions: [retry],
      };
    case 'restart-required':
      return notSaved(t('photoSave.restartRequired'), []);
    case 'data-replaced':
      return notSaved(t('photoSave.dataReplaced'), []);
  }
}
