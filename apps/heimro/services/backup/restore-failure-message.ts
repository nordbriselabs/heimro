/**
 * The messages for a restore that failed with a code before the exchange (#505): what happened, that this
 * try changed neither the data nor the picked file, and what now, from the texts of `de.ts` under
 * `restoreFailure` (`apps/heimro/CLAUDE.md` → "Error messages"). For `runRestore` and
 * `runRestoreWithoutData`, so no text says that there is data. The advice to keep the app (`keepApp`) also
 * holds without `data/`, since `snapshots/` lies in the app.
 *
 * Which buttons come, and in which order, follows ADR-0012 §9, ADR-0013 §6, ADR-0014 §7 and ADR-0030 §2,
 * with the addenda on #505 in ADR-0014 (no other copy for R8, R9 and too little storage) and ADR-0019
 * (`backup-too-large` without open data). Where there was no data, too little storage never leads to deleting
 * backups or data set aside: each may be the last copy (#726).
 * "Erneut versuchen" is always about the same picked file. `continue` is last in every message: it frees
 * the screens again (`confirmShownRestore`).
 *
 * Only `backup-corrupted` speaks of a damaged backup, and never as certain: a passing read error of the
 * device can look the same (ADR-0014 §7.7).
 *
 * No message holds a path, a file name, a cause or an error text.
 */
import type { BackupCorruptedReason, BackupErrorDetail } from '@nordbrise/home-core';
import type { TFunction } from 'i18next';

import { megabytesRoundedUp } from '../storage-megabytes';
import { backupTooLargeText } from './backup-failure-message';
import type { RestorePreparationFailure } from './restore-preparation';
import { retryOrRestartLines } from './restore-start-message';
import type { RestoreFailure } from './restore-to-marker';
import type { RestoreOutcome } from './run-restore';

/** A button of the message, or for `share-backups` and `share-support-data` the place of its section. */
export type RestoreFailureAction =
  /** Starts the restore again with the same picked file. */
  | 'retry'
  /** Opens the file dialog; the three differ only in what they ask for. */
  | 'pick-again'
  | 'pick-other-copy'
  | 'pick-other-file'
  /** Leads to the lists of the backup screen, in place of `pick-again` for a backup of them (#723). */
  | 'pick-from-list'
  | 'update-app'
  | 'manage-storage'
  /** Leads to the proposal of a backup to delete; the caller leaves it out if there is none (#291). */
  | 'delete-previous-backup'
  | 'empty-trash'
  /** Every finished backup on the device that can be shared; none if there is none. */
  | 'share-backups'
  | 'share-support-data'
  | 'contact-support'
  /** Confirms the result, so the screens are free again (`confirmShownRestore`). */
  | 'continue';

/** The message of one failure, ready to show. */
export interface RestoreFailureMessage {
  readonly title: string;
  /** The paragraphs, in order. */
  readonly lines: readonly string[];
  /** The buttons, in order, each with its label. */
  readonly actions: readonly { readonly action: RestoreFailureAction; readonly label: string }[];
}

/** What is known besides the failure itself. */
export interface RestoreFailureContext {
  /** The count that includes this failure (`countRestoreFailure`). */
  readonly count: RestoreFailureCount;
  /** Whether the app has its data open now (`LiveRestoreResult.database` is ready). */
  readonly isDataOpen: boolean;
  /** Whether the restore read a backup of the lists (#517) and not a file from the file dialog. */
  readonly isListed: boolean;
  /** Whether there was no data to replace (ADR-0057): each backup on the device may be the last copy. */
  readonly withoutData: boolean;
}

/** What the texts are built with. */
export interface RestoreFailureTextDeps {
  readonly t: TFunction;
  /** `format.number` (`i18n/format.ts`). */
  readonly formatNumber: (value: number) => string;
}

/** How often a restore failed in a row with the same code. Kept in memory only (ADR-0030 §2.3). */
export interface RestoreFailureCount {
  readonly code: RestoreFailure['failure']['code'];
  readonly times: number;
}

/**
 * The count after a restore ended, for the next message. Every end but the same code again starts it
 * anew. `shown-restore.ts` keeps it over new screens and drops it when the user leaves the restore.
 *
 * @param outcome null if the restore ended with an error instead of an outcome.
 */
export function countRestoreFailure(
  previous: RestoreFailureCount | null,
  outcome: { readonly status: Exclude<RestoreOutcome['status'], 'failed'> } | FailedRestore | null,
): RestoreFailureCount | null {
  if (outcome?.status !== 'failed') return null;
  const { code } = outcome.failure;
  return { code, times: previous?.code === code ? previous.times + 1 : 1 };
}

/** The end of a restore this module has the messages for. */
export type FailedRestore = Extract<RestoreOutcome, { readonly status: 'failed' }>;

type SqliteCode = Extract<
  BackupErrorDetail,
  { readonly code: 'restore-check-failed' }
>['resultCode'];

/** What one kind of failure adds to the message. */
interface Parts {
  readonly what: readonly string[];
  readonly next: readonly string[];
  /** Without `continue`, which every message has. */
  readonly actions: readonly RestoreFailureAction[];
}

/** ADR-0012 §9. Only for the codes support data may carry (`SUPPORT_DATA_STATES`). */
const WAYS_OUT: readonly RestoreFailureAction[] = [
  'share-backups',
  'share-support-data',
  'contact-support',
];

/** Maps a failure before the exchange to its message. */
export function restoreFailureMessage(
  failed: RestoreFailure,
  context: RestoreFailureContext,
  deps: RestoreFailureTextDeps,
): RestoreFailureMessage {
  const { t } = deps;
  const { what, next, actions } = partsOf(failed, context, deps);
  return {
    title: t('restoreEnd.notRestoredTitle'),
    lines: [...what, t('restoreFailure.untouched'), ...next],
    actions: [...actions, 'continue' as const].map((action) => ({
      action,
      label: t(`restoreFailure.action.${action}`),
    })),
  };
}

function partsOf(
  failed: RestoreFailure,
  context: RestoreFailureContext,
  deps: RestoreFailureTextDeps,
): Parts {
  const isAgain = context.count.times > 1;
  switch (failed.step) {
    case 'R1-R7':
      return preparationParts(failed.failure, isAgain, context, deps);
    case 'R8':
      return safetyParts(failed, context, deps);
    case 'R9':
      return stepParts('marker', isAgain, deps.t);
  }
}

/** The failures of R1 to R7 and R9 whose text needs no more than their kind. */
type Kind =
  | 'not-recognized'
  | 'newer'
  | 'corrupted'
  /** `backup-corrupted`, but the check did not get far enough to find anything in the file. */
  | 'not-checked'
  | 'migration'
  | 'check'
  | 'picked-file'
  /** The same for a backup of the lists. */
  | 'listed-backup'
  | 'device'
  | 'marker';

type NextText =
  | 'pickFile'
  | 'update'
  | 'retryOrCopy'
  | 'updateOrRetry'
  | 'copyOrUpdate'
  | 'copyFirst'
  | 'pickAgain'
  | 'listFirst'
  | 'listAgain'
  | 'copyLast'
  | 'retry'
  | 'retryOrSupport';

interface Steps {
  readonly next: NextText;
  readonly actions: readonly RestoreFailureAction[];
}

const RETRY: Steps = { next: 'retry', actions: ['retry'] };
const COPY_FIRST: Steps = {
  next: 'copyFirst',
  actions: ['pick-other-copy', 'retry', ...WAYS_OUT],
};
/** Support data is not for this code (ADR-0019 §2). */
const CORRUPTED: Readonly<Record<'first' | 'again', Steps>> = {
  first: { next: 'retryOrCopy', actions: ['retry', 'pick-other-copy'] },
  again: { next: 'copyFirst', actions: ['pick-other-copy', 'retry', 'contact-support'] },
};
/** The same file fails the same way, so there is no retry and no other order. */
const NOT_RECOGNIZED: Steps = { next: 'pickFile', actions: ['pick-other-file'] };
const NEWER: Steps = {
  next: 'update',
  actions: ['update-app', 'pick-other-file', 'contact-support'],
};

/** The steps at the first failure and at every later one with the same code. */
const STEPS: Readonly<Record<Kind, Readonly<Record<'first' | 'again', Steps>>>> = {
  'not-recognized': { first: NOT_RECOGNIZED, again: NOT_RECOGNIZED },
  newer: { first: NEWER, again: NEWER },
  corrupted: CORRUPTED,
  'not-checked': CORRUPTED,
  migration: {
    first: { next: 'updateOrRetry', actions: ['update-app', 'retry', 'contact-support'] },
    again: {
      next: 'copyOrUpdate',
      actions: ['pick-other-copy', 'update-app', 'retry', 'contact-support'],
    },
  },
  check: { first: RETRY, again: COPY_FIRST },
  'picked-file': {
    first: { next: 'pickAgain', actions: ['pick-again', 'retry'] },
    again: COPY_FIRST,
  },
  // The file dialog does not show the lists (ADR-0030, addendum of #723).
  'listed-backup': {
    first: { next: 'listFirst', actions: ['pick-from-list', 'retry'] },
    again: { next: 'listAgain', actions: ['pick-from-list', 'retry', ...WAYS_OUT] },
  },
  // Another copy would fail the same way, so it never comes first (ADR-0030 §2.4).
  device: {
    first: RETRY,
    again: { next: 'copyLast', actions: ['retry', ...WAYS_OUT, 'pick-other-copy'] },
  },
  marker: {
    first: RETRY,
    again: { next: 'retryOrSupport', actions: ['retry', 'contact-support'] },
  },
};

/** The device or the app may be at fault, so a user who fails again could think of a new installation. */
const KEEP_APP_KINDS: readonly Kind[] = ['device', 'marker', 'check'];

function stepParts(kind: Kind, isAgain: boolean, t: TFunction): Parts {
  const { next, actions } = STEPS[kind][isAgain ? 'again' : 'first'];
  const keepApp = isAgain && KEEP_APP_KINDS.includes(kind) ? [t('restoreFailure.keepApp')] : [];
  return {
    what: [t(`restoreFailure.what.${kind}`)],
    next: [t(`restoreFailure.next.${next}`), ...keepApp],
    actions,
  };
}

/** What each reason says about the file. A new reason without an entry fails the type check. */
const CORRUPTED_KIND: Readonly<Record<BackupCorruptedReason, 'corrupted' | 'not-checked'>> = {
  container: 'corrupted',
  manifest: 'corrupted',
  path: 'corrupted',
  size: 'corrupted',
  hash: 'corrupted',
  header: 'corrupted',
  schema: 'corrupted',
  integrity: 'corrupted',
  history: 'corrupted',
  'storage-type': 'corrupted',
  'foreign-key': 'corrupted',
  enum: 'corrupted',
  json: 'corrupted',
  'file-reference': 'corrupted',
  timeout: 'not-checked',
  open: 'not-checked',
  setup: 'not-checked',
};

/** R1 to R7. */
function preparationParts(
  failure: RestorePreparationFailure,
  isAgain: boolean,
  { isListed, withoutData }: RestoreFailureContext,
  deps: RestoreFailureTextDeps,
): Parts {
  const { t } = deps;
  switch (failure.code) {
    case 'backup-not-recognized':
      return stepParts('not-recognized', isAgain, t);
    case 'backup-newer': {
      const parts = stepParts('newer', isAgain, t);
      const { appVersion } = failure;
      if (appVersion === null) return parts;
      return { ...parts, what: [t('restoreFailure.what.newerVersion', { version: appVersion })] };
    }
    case 'backup-corrupted':
      return stepParts(CORRUPTED_KIND[failure.reason], isAgain, t);
    case 'backup-migration-failed':
      return stepParts('migration', isAgain, t);
    case 'insufficient-storage': {
      // Without a measured value, storage ran out after R1 had found enough (ADR-0014 §6).
      const parts = storageParts(failure.bytesNeeded, failure.bytesAvailable === null, deps);
      if (!withoutData) return parts;
      return {
        what: parts.what,
        next: [t('restoreFailure.next.storageWithoutData'), t('restoreFailure.keepApp')],
        actions: ['manage-storage', 'retry'],
      };
    }
    case 'restore-check-failed':
      return withStorageHint(
        stepParts('check', isAgain, t),
        mayBeFullStorage(failure.resultCode),
        t,
      );
    // Only R8 makes a backup; this is here for the type.
    case 'backup-too-large':
      return stepParts('check', isAgain, t);
    case 'restore-staging-failed':
      if (failure.source !== 'picked-file') return stepParts('device', isAgain, t);
      return stepParts(isListed ? 'listed-backup' : 'picked-file', isAgain, t);
  }
}

type SafetyFailed = Extract<RestoreFailure, { readonly step: 'R8' }>;

/**
 * R8, the backup of the data that is there now. The picked backup is not the cause, so another copy is
 * never offered, and every message warns against deleting the app: nothing holds this data but the app.
 */
function safetyParts(
  failed: SafetyFailed,
  { isDataOpen }: RestoreFailureContext,
  deps: RestoreFailureTextDeps,
): Parts {
  const { t } = deps;
  const { failure } = failed;
  const notSaved = t('restoreFailure.safety.notSaved');
  switch (failure.code) {
    case 'insufficient-storage':
      return withFirst(notSaved, storageParts(failure.bytesNeeded, true, deps));
    case 'backup-too-large':
      return withFirst(notSaved, {
        what: [],
        next: [
          // The trash is only there while the data is open.
          isDataOpen ? backupTooLargeText(failure, deps) : tooLargeClosedText(failure.cap, t),
          t('restoreFailure.keepApp'),
        ],
        actions: isDataOpen ? ['empty-trash', 'retry', ...WAYS_OUT] : WAYS_OUT,
      });
    case 'snapshot-damaged':
      return withFirst(notSaved, retryOrRestart(t('restoreFailure.safety.damaged'), t));
    case 'archive-failed':
      return withFirst(notSaved, unsavedParts(failed, null, t));
    case 'snapshot-failed':
      switch (failure.reason) {
        case 'storage-full':
          return withFirst(notSaved, storageParts(failure.bytesNeeded, true, deps));
        case 'timeout':
          // Without the ways out (ADR-0013 §6).
          return withFirst(notSaved, {
            what: [t('restoreFailure.safety.timeout')],
            next: [t('restoreFailure.next.retryLater'), t('restoreFailure.keepApp')],
            actions: ['retry'],
          });
        case 'error':
          return withFirst(notSaved, unsavedParts(failed, failure.resultCode, t));
        case 'target-exists':
        case 'not-closed':
          return withFirst(notSaved, unsavedParts(failed, null, t));
      }
  }
}

type TooLargeCap = Extract<SafetyFailed['failure'], { readonly code: 'backup-too-large' }>['cap'];

/** `backup-too-large` without open data: no word of the trash, and true for each cap. */
function tooLargeClosedText(cap: TooLargeCap, t: TFunction): string {
  switch (cap) {
    case 'missing-files':
      return t('restoreFailure.safety.tooManyMissing');
    case 'entries':
    case 'manifest-bytes':
      return t('restoreFailure.safety.tooLarge');
  }
}

function withFirst(line: string, { what, next, actions }: Parts): Parts {
  return { what: [line, ...what], next, actions };
}

/** R8 failed for neither storage, damage nor a cap. */
function unsavedParts(
  { unreadable, restartFirst }: SafetyFailed,
  resultCode: SqliteCode,
  t: TFunction,
): Parts {
  const what = t(`restoreFailure.safety.${causeOf(unreadable)}`);
  // Too little or unknown storage is one reason why a restart leads to no offer.
  const mayBeFull = mayBeFullStorage(resultCode) || (unreadable !== null && !restartFirst);
  if (!restartFirst) return withStorageHint(retryOrRestart(what, t), mayBeFull, t);
  return withStorageHint(
    {
      what: [what],
      next: [
        t('restoreStart.unsavedInput'),
        t('restoreEnd.restart.closeApp'),
        t('restoreFailure.safety.afterRestart'),
      ],
      actions: WAYS_OUT,
    },
    mayBeFull,
    t,
  );
}

function causeOf(unreadable: SafetyFailed['unreadable']): 'error' | 'storedFiles' | 'database' {
  if (unreadable === null) return 'error';
  return unreadable.kind === 'stored-files' ? 'storedFiles' : 'database';
}

/** Try again first; then a restart, which can help, but nobody can promise it. */
function retryOrRestart(what: string, t: TFunction): Parts {
  return {
    what: [what],
    next: retryOrRestartLines(t),
    actions: ['retry', ...WAYS_OUT],
  };
}

/** SQLite can report full storage as one of these, but they have other causes, too (ADR-0052). */
function mayBeFullStorage(resultCode: SqliteCode): boolean {
  return resultCode === 'SQLITE_IOERR' || resultCode === 'SQLITE_CANTOPEN';
}

/** `parts` with freeing storage as one thing to try before the others. */
function withStorageHint(parts: Parts, mayBeFull: boolean, t: TFunction): Parts {
  if (!mayBeFull) return parts;
  const { what, next, actions } = parts;
  const after = actions.indexOf('retry') + 1;
  return {
    what,
    next: [t('restoreFailure.next.freeStorage'), ...next],
    actions: [...actions.slice(0, after), 'manage-storage', ...actions.slice(after)],
  };
}

/**
 * Too little storage. `bytesNeeded` can be a lower bound (ADR-0030, addendum of #383), and only the
 * reserve if opening the data failed (ADR-0052 point 2).
 */
function storageParts(
  bytesNeeded: number,
  hasRunOut: boolean,
  { t, formatNumber }: RestoreFailureTextDeps,
): Parts {
  const megabytes = formatNumber(megabytesRoundedUp(bytesNeeded));
  return {
    what: [
      hasRunOut
        ? t('restoreFailure.what.storageRanOut', { megabytes })
        : t('restoreFailure.what.storage', { megabytes }),
    ],
    next: [t('restoreFailure.next.storage'), t('restoreFailure.keepApp')],
    actions: ['manage-storage', 'delete-previous-backup', 'retry'],
  };
}
