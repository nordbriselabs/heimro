/**
 * What a button of a restore's result asks of the backup screen (#516). The result lies over screens that
 * the restore may have built anew, so the screen that started it can be gone: the button leaves the request
 * here and leads to the backup screen, and whichever one is in front takes it. Kept in memory only, never in
 * the route, so no link can open the file dialog.
 */
import { router } from 'expo-router';

import type { ListedBackup } from '../../services/backup/listed-backup';
import type { SupportDataState } from '../../services/backup/support-data';
import { BACKUP_ROUTE } from '../more/more-screen';

/** What the backup screen does once it is in front. */
export type RestoreFollowUp =
  /** Opens the file dialog. */
  | { readonly kind: 'choose-file' }
  /** Shows the backups, which can be shared there. */
  | { readonly kind: 'show-backups' }
  /** Brings the lists into view, to choose a backup there again (#723). */
  | { readonly kind: 'show-lists' }
  /** Asks again and restores a backup of the lists (#517). */
  | { readonly kind: 'restore-listed'; readonly listed: ListedBackup }
  /**
   * Proposes a backup to delete, after a restore that failed for too little storage (#291). `listed`: the
   * backup of the lists it was reading, which is never proposed, or null for a picked file.
   */
  | { readonly kind: 'offer-deletion'; readonly listed: ListedBackup | null }
  /** Offers support data for the failure `state`. */
  | { readonly kind: 'offer-support-data'; readonly state: SupportDataState };

let requested: RestoreFollowUp | null = null;
const listeners = new Set<() => void>();

/** Asks the backup screen for `followUp` and leads there; a request nobody took yet is dropped. */
export function requestRestoreFollowUp(followUp: RestoreFollowUp): void {
  requested = followUp;
  // Stays where it is if the backup screen is in front.
  router.navigate(BACKUP_ROUTE);
  for (const listener of [...listeners]) listener();
}

/** The request, at most once; null if there is none. */
export function takeRestoreFollowUp(): RestoreFollowUp | null {
  const taken = requested;
  requested = null;
  return taken;
}

/** Calls `listener` after every request. Returns the unsubscribe function. */
export function onRestoreFollowUp(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
