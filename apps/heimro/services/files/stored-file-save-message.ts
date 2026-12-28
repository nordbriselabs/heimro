/**
 * The message of a failed save of a stored file (#293, #476), from the texts of `de.ts` under
 * `photoSave` or `documentSave`, which have the same keys (`apps/heimro/CLAUDE.md` → "Error
 * messages"): what happened, what was wrong and what now. Decided by the failure's kind and by
 * whether it may be saved all the same, so no message can hold a path, an ID or an error text.
 */
import { STORAGE_RESERVE_BYTES } from '@nordbrise/home-core';
import type { ParseKeys, TFunction } from 'i18next';

import { megabytesRoundedUp } from '../storage-megabytes';
import type { StoredFileSaveFailure } from './stored-file-save';

/**
 * A button of the message. `manage-storage` opens the device's storage settings; the screen leaves
 * it out where `storageSettingsOpener()` is null (iOS). `pick-again` lets the user pick the file
 * anew, which no retry can replace. Without `retry` and `pick-again` nothing can be saved any more,
 * and the screen only offers to close.
 */
export type StoredFileSaveAction = 'retry' | 'manage-storage' | 'pick-again';

/** What the texts are built with: `t` of `useTranslation()` and `format.number`. */
export interface StoredFileSaveTextDeps {
  readonly t: TFunction;
  readonly formatNumber: (value: number) => string;
}

/** What the message is about: a failed outcome of `save()`, or a refused start. */
export interface StoredFileSaveProblem {
  readonly failure: StoredFileSaveFailure;
  /** Whether an attempt may have stored it all the same; left out for a refused start. */
  readonly maybeSaved?: boolean;
  /** With `low-storage`: what has to be free, if that is more than the reserve. */
  readonly neededBytes?: number;
}

/** The message of one failure, ready to show. */
export interface StoredFileSaveMessage {
  readonly title: string;
  readonly message: string;
  /** The buttons besides "Abbrechen" or "Schließen", in order, each with its label. */
  readonly actions: readonly { readonly action: StoredFileSaveAction; readonly label: string }[];
}

/** Whose texts: the parts of `de.ts` with the texts of a save. */
export type StoredFileSaveTexts = 'photoSave' | 'documentSave';

/** `Key` without the name of its part, for the keys both parts have. */
type TextKey = {
  [Part in StoredFileSaveTexts]: Extract<
    ParseKeys,
    `${Part}.${string}`
  > extends `${Part}.${infer Key}`
    ? Key
    : never;
}['photoSave'];

/** The texts and buttons of one kind. */
interface FailureTexts {
  readonly message: TextKey;
  /** The text while it may be saved all the same. */
  readonly unconfirmed: TextKey;
  readonly actions: readonly StoredFileSaveAction[];
}

const TEXTS: Readonly<Record<StoredFileSaveFailure, FailureTexts>> = Object.freeze({
  // Only a start is refused like this, so no attempt can have stored anything.
  'restore-running': {
    message: 'restoreRunning',
    unconfirmed: 'restoreRunning',
    actions: [],
  },
  // A retry of these two could only fail again: the file has to be picked again.
  'source-gone': {
    message: 'sourceGone',
    unconfirmed: 'unconfirmed.sourceGone',
    actions: ['pick-again'],
  },
  'content-mismatch': {
    message: 'contentMismatch',
    unconfirmed: 'unconfirmed.contentMismatch',
    actions: ['pick-again'],
  },
  'low-storage': {
    message: 'lowStorage',
    unconfirmed: 'unconfirmed.lowStorage',
    actions: ['manage-storage', 'retry'],
  },
  'storage-unavailable': {
    message: 'storageUnavailable',
    unconfirmed: 'unconfirmed.storageUnavailable',
    actions: ['retry'],
  },
  'file-not-written': {
    message: 'fileNotWritten',
    unconfirmed: 'unconfirmed.fileNotWritten',
    actions: ['retry'],
  },
  'writes-blocked': {
    message: 'writesBlocked',
    unconfirmed: 'unconfirmed.writesBlocked',
    actions: ['retry'],
  },
  'target-missing': {
    message: 'targetMissing',
    unconfirmed: 'unconfirmed.targetMissing',
    actions: ['retry'],
  },
  'storage-full': {
    message: 'storageFull',
    unconfirmed: 'unconfirmed.storageFull',
    actions: ['manage-storage', 'retry'],
  },
  'row-not-created': {
    message: 'rowNotCreated',
    unconfirmed: 'unconfirmed.rowNotCreated',
    actions: ['retry'],
  },
  'maybe-saved': {
    message: 'maybeSaved',
    unconfirmed: 'maybeSaved',
    actions: ['retry'],
  },
  'restart-required': {
    message: 'restartRequired',
    unconfirmed: 'unconfirmed.restartRequired',
    actions: [],
  },
  'data-replaced': {
    message: 'dataReplaced',
    unconfirmed: 'unconfirmed.dataReplaced',
    actions: [],
  },
});

// Keeps the literal keys: `t` then knows that neither label needs a value.
const ACTION_LABELS = {
  retry: 'action.retry',
  'manage-storage': 'action.manageStorage',
  'pick-again': 'action.pickAgain',
} as const satisfies Record<StoredFileSaveAction, TextKey>;

/**
 * Maps a failure to its message. While it may be saved, no text says that it is not, and none asks
 * to add it again before looking for it.
 */
export function storedFileSaveMessage(
  texts: StoredFileSaveTexts,
  { failure, maybeSaved = false, neededBytes = STORAGE_RESERVE_BYTES }: StoredFileSaveProblem,
  { t, formatNumber }: StoredFileSaveTextDeps,
): StoredFileSaveMessage {
  const { message, unconfirmed, actions } = TEXTS[failure];
  const isUnconfirmed = maybeSaved || failure === 'maybe-saved';
  const megabytes = formatNumber(megabytesRoundedUp(neededBytes));
  return {
    title: isUnconfirmed ? t(`${texts}.maybeSavedTitle`) : t(`${texts}.notSavedTitle`),
    message: t(`${texts}.${isUnconfirmed ? unconfirmed : message}`, { megabytes }),
    actions: actions.map((action) => ({ action, label: t(`${texts}.${ACTION_LABELS[action]}`) })),
  };
}
