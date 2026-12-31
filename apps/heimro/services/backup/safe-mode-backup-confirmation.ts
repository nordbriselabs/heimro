/**
 * The confirmation before a manual backup in safe mode (#355; the pattern of ADR-0012 §6 for the
 * safety backup). A new manual backup deletes the previous one once it is verified (ADR-0012 B8,
 * ADR-0020 §3). In safe mode this version of Heimro may not be able to restore the new backup –
 * the database may be newer than the app, its migration history may not match, or a migration
 * failed – so the previous backup can be the only way back. Before every manual backup in safe
 * mode, for every reason of the failed start, the user is therefore asked if the new backup would
 * delete one (ADR-0034 §4 "Confirmation in safe mode"; the kept marked backup is never named): the
 * dialog names its date (from `<ms>`), says that the new backup replaces it and that this version
 * may not be able to restore the new one, and offers to share it first. If it cannot be read but
 * an older backup that goes too can, the dialog names both dates and offers the older one (#124).
 *
 * Without a previous backup that the new one would delete there is no extra step. A cancel ends the flow before the backup
 * starts, so nothing is written or deleted; the lookup itself only reads.
 */
import type { TFunction } from 'i18next';

import { isKnownMoment } from '../../i18n/format';
import type { AskDialog, Dialog, DialogButton } from '../dialog';
import { nameOfError, type ReportBackup } from './backup-service';
import type { PreviousManualBackup, ShareableManualBackup } from './previous-manual-backup';

/** The choices of the confirmation. */
export type ConfirmationChoice = 'share-previous' | 'create-backup' | 'cancel';

/** What the texts are built with: the screen passes `t` of `useTranslation()` and `format`. */
export interface ConfirmationTextDeps {
  readonly t: TFunction;
  /** `format.dateLong` (`i18n/format.ts`), so the date follows the format locale. */
  readonly formatDate: (takenAt: number) => string;
}

/**
 * What follows "Backup" in the texts: "vom <date>", or that the date is unknown if no date can show
 * `takenAt`. A folder name can be such a number, and it must not stop the backup (#686).
 */
function datedText(takenAt: number, { t, formatDate }: ConfirmationTextDeps): string {
  return isKnownMoment(takenAt)
    ? t('safeModeBackupConfirmation.dated', { date: formatDate(takenAt) })
    : t('safeModeBackupConfirmation.dateUnknown');
}

/** The buttons of a confirmation; `shareLabel` adds the share button first. */
function confirmationButtons(
  t: TFunction,
  shareLabel: string | null,
): DialogButton<ConfirmationChoice>[] {
  const cancel: DialogButton<ConfirmationChoice> = {
    choice: 'cancel',
    label: t('safeModeBackupConfirmation.action.cancel'),
    style: 'cancel',
  };
  const create: DialogButton<ConfirmationChoice> = {
    choice: 'create-backup',
    label: t('safeModeBackupConfirmation.action.createBackup'),
    style: 'destructive',
  };
  if (shareLabel === null) return [cancel, create];
  // Android shows three buttons as neutral, negative, positive: share, cancel, create.
  return [{ choice: 'share-previous', label: shareLabel, style: 'default' }, cancel, create];
}

/**
 * The confirmation for `previous`, or null if there is nothing a new backup would replace.
 * Sharing is offered only for a ZIP whose end record read back intact (ADR-0012 §6). If the named
 * (newest) backup cannot be read but an older one that goes too can, it names both dates and
 * offers to share the older one (#124).
 */
export function safeModeBackupConfirmation(
  previous: PreviousManualBackup,
  deps: ConfirmationTextDeps,
): Dialog<ConfirmationChoice> | null {
  if (previous.kind === 'none') return null;
  const { t } = deps;
  const base = {
    title: t('safeModeBackupConfirmation.title'),
    dismissChoice: 'cancel' as const,
  };
  if (previous.kind === 'unknown') {
    return {
      ...base,
      message: t('safeModeBackupConfirmation.message.unknown'),
      buttons: confirmationButtons(t, null),
    };
  }
  const dated = datedText(previous.takenAt, deps);
  if (previous.shareablePath === null && previous.olderShareable !== undefined) {
    const olderDated = datedText(previous.olderShareable.takenAt, deps);
    return {
      ...base,
      message: t('safeModeBackupConfirmation.message.olderShareable', { dated, olderDated }),
      buttons: confirmationButtons(t, t('safeModeBackupConfirmation.action.shareOlder')),
    };
  }
  if (previous.shareablePath === null) {
    return {
      ...base,
      message: t('safeModeBackupConfirmation.message.notShareable', { dated }),
      buttons: confirmationButtons(t, null),
    };
  }
  return {
    ...base,
    message: t('safeModeBackupConfirmation.message.shareable', { dated }),
    buttons: confirmationButtons(t, t('safeModeBackupConfirmation.action.sharePrevious')),
  };
}

/**
 * The confirmation once sharing returned. It asks whether the backup is stored safely instead of
 * saying it is: on Android `shareAsync` also returns when the user closed the chooser without
 * picking an app, so Heimro cannot know whether the backup arrived anywhere. `older` is true when
 * the shared backup is the older one of `message.olderShareable`, so the text says that the new
 * backup deletes more than one (#124).
 */
export function afterShareConfirmation(
  takenAt: number,
  deps: ConfirmationTextDeps,
  older = false,
): Dialog<ConfirmationChoice> {
  const { t } = deps;
  const dated = datedText(takenAt, deps);
  return {
    title: t('safeModeBackupConfirmation.afterShare.title'),
    message: older
      ? t('safeModeBackupConfirmation.afterShare.messageOlder', { dated })
      : t('safeModeBackupConfirmation.afterShare.message', { dated }),
    buttons: confirmationButtons(t, t('safeModeBackupConfirmation.action.shareAgain')),
    dismissChoice: 'cancel',
  };
}

/** The choices after sharing failed: share again at once, or back to the confirmation. */
type ShareFailedChoice = 'share-again' | 'back';

/** The dialog after sharing the previous backup failed. */
function shareFailedDialog(t: TFunction): Dialog<ShareFailedChoice> {
  return {
    title: t('safeModeBackupConfirmation.shareFailed.title'),
    message: t('safeModeBackupConfirmation.shareFailed.message'),
    buttons: [
      { choice: 'back', label: t('safeModeBackupConfirmation.action.back'), style: 'cancel' },
      {
        choice: 'share-again',
        label: t('safeModeBackupConfirmation.action.shareAgain'),
        style: 'default',
      },
    ],
    dismissChoice: 'back',
  };
}

/** What `runConfirmedSafeModeBackup` needs. */
export interface ConfirmedSafeModeBackupOptions<Result> {
  /** `findPreviousManualBackup` on the device's files; it only reads and never throws. */
  readonly findPrevious: () => PreviousManualBackup;
  readonly ask: AskDialog;
  /**
   * Shares a finished ZIP (`shareAsync` in the wiring). Gets only the `shareablePath` of a
   * backup whose end record read back intact, never a database path (ADR-0012 §6).
   */
  readonly share: (zipPath: string) => Promise<void>;
  /** Starts the manual backup in safe mode (`runManualBackup` with mode `safe`). */
  readonly startBackup: () => Promise<Result>;
  readonly texts: ConfirmationTextDeps;
  /** Receives a failed share, for dev logs: the error's name only. */
  readonly report: ReportBackup;
}

/** How the confirmed backup ended. */
export type ConfirmedSafeModeBackupOutcome<Result> =
  /** The user cancelled: the backup never started, nothing was written or deleted. */
  | { readonly kind: 'cancelled' }
  /** The backup ran (no previous backup, or the user confirmed) and ended with `result`. */
  | { readonly kind: 'ran'; readonly result: Result };

/**
 * Facade: a manual backup in safe mode behind its confirmation. Looks for a previous manual
 * backup; without one it starts the backup at once. Otherwise it asks until the user creates the
 * backup or cancels. Sharing returns to the confirmation and never starts the backup by itself:
 * on Android `shareAsync` resolves as soon as the chooser closes, while the receiving app may
 * still be reading the file that the new backup would delete. After a share it asks whether the
 * backup is stored safely. A failed share is reported and explained; the user shares again at
 * once or goes back to the confirmation.
 *
 * @throws what `ask` or `startBackup` throws.
 */
export async function runConfirmedSafeModeBackup<Result>(
  options: ConfirmedSafeModeBackupOptions<Result>,
): Promise<ConfirmedSafeModeBackupOutcome<Result>> {
  const previous = options.findPrevious();
  const confirmation = safeModeBackupConfirmation(previous, options.texts);
  if (confirmation !== null) {
    const confirmed = await confirmUntilDecided(options, previous, confirmation);
    if (!confirmed) return { kind: 'cancelled' };
  }
  return { kind: 'ran', result: await options.startBackup() };
}

/** Asks until the user creates the backup (true) or cancels (false). */
async function confirmUntilDecided<Result>(
  options: ConfirmedSafeModeBackupOptions<Result>,
  previous: PreviousManualBackup,
  confirmation: Dialog<ConfirmationChoice>,
): Promise<boolean> {
  const target = shareTargetOf(previous);
  if (target === null) {
    return (await options.ask(confirmation)) === 'create-backup';
  }
  const afterShare = afterShareConfirmation(target.takenAt, options.texts, target.older);
  let dialog = confirmation;
  for (;;) {
    const choice = await options.ask(dialog);
    if (choice === 'create-backup') return true;
    if (choice === 'cancel') return false;
    const shared = await sharePrevious(options, target.shareablePath);
    dialog = shared ? afterShare : confirmation;
  }
}

/** The backup the confirmation offers to share, if any; `older` as in `afterShareConfirmation`. */
function shareTargetOf(
  previous: PreviousManualBackup,
): (ShareableManualBackup & { readonly older: boolean }) | null {
  if (previous.kind !== 'found') return null;
  if (previous.shareablePath !== null) {
    return { takenAt: previous.takenAt, shareablePath: previous.shareablePath, older: false };
  }
  if (previous.olderShareable === undefined) return null;
  return { ...previous.olderShareable, older: true };
}

/**
 * Shares the previous backup until sharing returns (true) or the user goes back after a failure
 * (false). A failure is reported and explained, never thrown.
 */
async function sharePrevious<Result>(
  options: ConfirmedSafeModeBackupOptions<Result>,
  zipPath: string,
): Promise<boolean> {
  for (;;) {
    try {
      await options.share(zipPath);
      return true;
    } catch (error) {
      options.report({ name: nameOfError(error), code: 'error', step: 'share-previous-backup' });
    }
    const choice = await options.ask(shareFailedDialog(options.texts.t));
    if (choice === 'back') return false;
  }
}
