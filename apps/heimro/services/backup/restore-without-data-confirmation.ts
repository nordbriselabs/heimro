/**
 * The confirmation before a restore without existing data (#518, ADR-0057 "Consequences" and remaining
 * risks 1 and 6): older data may still be on the device and stays there, no safety backup is made, and the
 * copies in `snapshots/` can be shared only before it. **Only for `runRestoreWithoutData`**;
 * `restore-confirmation.ts` asks before a restore that replaces data.
 *
 * It only asks. Sharing is done on the backup screen, whose ways out stand above the button, so "share"
 * ends the question without a restore (ADR-0051 §6).
 */
import type { TFunction } from 'i18next';

import type { AskDialog } from '../dialog';
import type { CancelSignal } from './backup-service';

/** What the user decided. Only `restore` is a yes. */
export type RestoreWithoutDataChoice = 'share' | 'cancel' | 'restore';

/** What `confirmRestoreWithoutData` needs. */
export interface ConfirmRestoreWithoutDataOptions {
  readonly ask: AskDialog;
  /** Aborted when the user leaves the screen: that is a no. */
  readonly signal: CancelSignal;
  readonly t: TFunction;
}

/**
 * Asks before the restore starts. Closing the dialog is a no.
 *
 * @throws what `ask` throws. Nothing was started then.
 */
export async function confirmRestoreWithoutData({
  ask,
  signal,
  t,
}: ConfirmRestoreWithoutDataOptions): Promise<RestoreWithoutDataChoice> {
  if (signal.aborted) return 'cancel';
  const choice = await ask<RestoreWithoutDataChoice>({
    title: t('restoreWithoutData.confirmation.title'),
    message: [
      t('restoreWithoutData.confirmation.olderData'),
      t('restoreWithoutData.confirmation.copies'),
      t('restoreWithoutData.confirmation.shareFirst'),
    ].join('\n\n'),
    // Android shows three buttons as neutral, negative, positive.
    buttons: [
      { choice: 'share', label: t('restoreWithoutData.confirmation.share'), style: 'default' },
      { choice: 'cancel', label: t('restoreConfirmation.action.cancel'), style: 'cancel' },
      // It deletes nothing, but the copies cannot be shared any more.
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
