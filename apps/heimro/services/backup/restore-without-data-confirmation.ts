/**
 * The confirmation before a restore without existing data (#518, ADR-0057 "Consequences" and remaining
 * risks 1 and 6): older data may still be on the device and stays there, no safety backup is made, and the
 * copies in `snapshots/` are better shared before it, since a later update can delete them (ADR-0061 §4).
 * **Only for `runRestoreWithoutData`**;
 * `restore-confirmation.ts` asks before a restore that replaces data.
 *
 * It only reads and asks. Sharing is done on the backup screen, whose ways out stand above the button, so
 * "share" ends the question without a restore (ADR-0051 §6).
 */
import type { AskDialog } from '../dialog';
import type { CancelSignal } from './backup-service';
import {
  chosenLines,
  laterLines,
  type ListedToConfirm,
  type RestoreConfirmationTextDeps,
} from './restore-confirmation';
import type { SafetyBackupList } from './safety-backup-list';

/** What the user decided. Only `restore` is a yes. */
export type RestoreWithoutDataChoice = 'share' | 'cancel' | 'restore';

/** What `confirmRestoreWithoutData` needs. */
export interface ConfirmRestoreWithoutDataOptions {
  /** The backup of the lists the user restores from, or null for a file from the file dialog. */
  readonly listed: ListedToConfirm | null;
  /** `readSafetyBackups` on the device; read only for a backup of the lists. */
  readonly readSafetyBackups: () => Promise<SafetyBackupList>;
  readonly ask: AskDialog;
  /** Aborted when the user leaves the screen: that is a no. */
  readonly signal: CancelSignal;
  readonly texts: Pick<RestoreConfirmationTextDeps, 't' | 'formatMoment'>;
}

/**
 * Asks before the restore starts. Closing the dialog is a no.
 *
 * @throws what `ask`, `readSafetyBackups` or `readKeptBackups` throws. Nothing was started then.
 */
export async function confirmRestoreWithoutData({
  listed,
  readSafetyBackups,
  ask,
  signal,
  texts,
}: ConfirmRestoreWithoutDataOptions): Promise<RestoreWithoutDataChoice> {
  const { t } = texts;
  const ofListed =
    listed === null ? [] : await listedLines(listed, await readSafetyBackups(), texts);
  if (signal.aborted) return 'cancel';
  const choice = await ask<RestoreWithoutDataChoice>({
    title: t('restoreWithoutData.confirmation.title'),
    message: [
      ...ofListed,
      t('restoreWithoutData.confirmation.olderData'),
      t('restoreWithoutData.confirmation.copies'),
      t('restoreWithoutData.confirmation.shareFirst'),
    ].join('\n\n'),
    // Android shows three buttons as neutral, negative, positive.
    buttons: [
      { choice: 'share', label: t('restoreWithoutData.confirmation.share'), style: 'default' },
      { choice: 'cancel', label: t('restoreConfirmation.action.cancel'), style: 'cancel' },
      // It deletes nothing itself, but a later update can then delete the copies.
      {
        choice: 'restore',
        label: t('restoreWithoutData.confirmation.restore'),
        style: 'destructive',
      },
    ],
    dismissChoice: 'cancel',
  });
  return signal.aborted ? 'cancel' : choice;
}

/** Which backup of the lists was chosen, and whether they have a later one. */
async function listedLines(
  listed: ListedToConfirm,
  safety: SafetyBackupList,
  texts: ConfirmRestoreWithoutDataOptions['texts'],
): Promise<readonly string[]> {
  return [...chosenLines(listed, safety, texts), ...(await laterLines(listed, safety, texts))];
}
