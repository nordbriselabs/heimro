/**
 * The message of a failed photo save (#293), from the texts of `de.ts` under `photoSave`
 * (`apps/heimro/CLAUDE.md` → "Error messages"): what happened, what was wrong and what now. Decided
 * by the failure's kind and by whether the photo may be saved all the same, so no message can hold a
 * path, an ID or an error text.
 */
import { STORAGE_RESERVE_BYTES } from '@nordbrise/home-core';
import type { ParseKeys, TFunction } from 'i18next';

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

/** What the message is about: a failed outcome of `save()`, or a refused start. */
export interface PhotoSaveProblem {
  readonly failure: PhotoSaveFailure;
  /** Whether an attempt may have stored the photo all the same; left out for a refused start. */
  readonly maybeSaved?: boolean;
}

/** The message of one failure, ready to show. */
export interface PhotoSaveMessage {
  readonly title: string;
  readonly message: string;
  /** The buttons besides "Abbrechen" or "Schließen", in order, each with its label. */
  readonly actions: readonly { readonly action: PhotoSaveAction; readonly label: string }[];
}

/** A key of `de.ts` under `photoSave`. */
type PhotoSaveKey = Extract<ParseKeys, `photoSave.${string}`>;

/** The texts and buttons of one kind. */
interface FailureTexts {
  readonly message: PhotoSaveKey;
  /** The text while the photo may be saved all the same. */
  readonly unconfirmed: PhotoSaveKey;
  readonly actions: readonly PhotoSaveAction[];
}

const TEXTS: Readonly<Record<PhotoSaveFailure, FailureTexts>> = Object.freeze({
  // Only a start is refused like this, so no attempt can have stored anything.
  'restore-running': {
    message: 'photoSave.restoreRunning',
    unconfirmed: 'photoSave.restoreRunning',
    actions: [],
  },
  'low-storage': {
    message: 'photoSave.lowStorage',
    unconfirmed: 'photoSave.unconfirmed.lowStorage',
    actions: ['manage-storage', 'retry'],
  },
  'storage-unavailable': {
    message: 'photoSave.storageUnavailable',
    unconfirmed: 'photoSave.unconfirmed.storageUnavailable',
    actions: ['retry'],
  },
  'file-not-written': {
    message: 'photoSave.fileNotWritten',
    unconfirmed: 'photoSave.unconfirmed.fileNotWritten',
    actions: ['retry'],
  },
  'writes-blocked': {
    message: 'photoSave.writesBlocked',
    unconfirmed: 'photoSave.unconfirmed.writesBlocked',
    actions: ['retry'],
  },
  'target-missing': {
    message: 'photoSave.targetMissing',
    unconfirmed: 'photoSave.unconfirmed.targetMissing',
    actions: ['retry'],
  },
  'storage-full': {
    message: 'photoSave.storageFull',
    unconfirmed: 'photoSave.unconfirmed.storageFull',
    actions: ['manage-storage', 'retry'],
  },
  'row-not-created': {
    message: 'photoSave.rowNotCreated',
    unconfirmed: 'photoSave.unconfirmed.rowNotCreated',
    actions: ['retry'],
  },
  'maybe-saved': {
    message: 'photoSave.maybeSaved',
    unconfirmed: 'photoSave.maybeSaved',
    actions: ['retry'],
  },
  'restart-required': {
    message: 'photoSave.restartRequired',
    unconfirmed: 'photoSave.unconfirmed.restartRequired',
    actions: [],
  },
  'data-replaced': {
    message: 'photoSave.dataReplaced',
    unconfirmed: 'photoSave.unconfirmed.dataReplaced',
    actions: [],
  },
});

// Keeps the literal keys: `t` then knows that neither label needs a value.
const ACTION_LABELS = {
  retry: 'photoSave.action.retry',
  'manage-storage': 'photoSave.action.manageStorage',
} as const satisfies Record<PhotoSaveAction, PhotoSaveKey>;

/**
 * Maps a failure to its message. While the photo may be saved, no text says that it is not, and none
 * asks to take it again before looking for it.
 */
export function photoSaveFailureMessage(
  { failure, maybeSaved = false }: PhotoSaveProblem,
  { t, formatNumber }: PhotoSaveTextDeps,
): PhotoSaveMessage {
  const texts = TEXTS[failure];
  const isUnconfirmed = maybeSaved || failure === 'maybe-saved';
  const megabytes = formatNumber(megabytesRoundedUp(STORAGE_RESERVE_BYTES));
  return {
    title: isUnconfirmed ? t('photoSave.maybeSavedTitle') : t('photoSave.notSavedTitle'),
    message: t(isUnconfirmed ? texts.unconfirmed : texts.message, { megabytes }),
    actions: texts.actions.map((action) => ({ action, label: t(ACTION_LABELS[action]) })),
  };
}
