/**
 * What the confirmation before deleting a manual backup or a further copy says about it (ADR-0034 §4,
 * ADR-0048 §5, ADR-0054 addendum of #402), as facts without texts, and whether they still hold once the
 * delete has the data lock. The delete can wait there for a backup that began before the list was read:
 * that backup can protect the chosen one, or take away one that was counted among those that stay. Then
 * the user agreed to something that is no longer true, and nothing may be deleted.
 */
import type { KeptCopy, KeptManualBackups } from './kept-manual-backups';

/** The facts of one confirmation. */
export interface DeletionFacts {
  /** The `<ms>` of the chosen folder. */
  readonly takenAt: number;
  readonly kind: 'backup' | 'further-copy';
  readonly sizeInBytes: number | null;
  /** It may be the last copy of a photo or document that is missing now, protected or not. */
  readonly mayHoldMissingFiles: boolean;
  /** It is protected because nothing shows that it was made from the current, fully synced data. */
  readonly mayBeOtherData: boolean;
  /** Whether it is a backup with `normal-mode.mark`. */
  readonly fromNormalMode: boolean;
  /** It has that mark, and a backup without it stays (ADR-0034 §4). */
  readonly leavesOneWithoutMark: boolean;
  /**
   * Backups stay, but none that ends intact, so none the app can share or restore. Set whether or not the
   * chosen one ends intact: it may be unreadable only for a moment. Not set if only further copies stay:
   * the app cannot check those, and a short read error can make one of a good backup (ADR-0034 §7).
   */
  readonly leavesNoReadableBackup: boolean;
  /**
   * A second file that may be a finished backup lies next to its ZIP, and the delete takes both (#741). Only
   * as the list says now: if an earlier delete took it already, it is no longer there to be lost.
   */
  readonly mayHoldFinishedPartial: boolean;
  /** How many of the shown backups and further copies stay. */
  readonly others: KeptCopy['others'];
  /** There may be copies that are not in the list, so more than `others` may stay. */
  readonly mayHideCopies: boolean;
  /** Whether the data of the app is open; if not, this may be the last copy of all of it. */
  readonly isDataOpen: boolean;
}

/** What `deletionFactsOf` needs besides the list. */
export interface DeletionFactsContext {
  readonly isDataOpen: boolean;
  /**
   * The facts of a delete of the same folder that failed: it may have removed the markers and left the
   * ZIP, so what they said still counts.
   */
  readonly earlier?: DeletionFacts | undefined;
}

/** The facts of the entry `takenAt` of the list `kept`, or null if the list does not have it. */
export function deletionFactsOf(
  kept: KeptManualBackups,
  takenAt: number,
  { isDataOpen, earlier }: DeletionFactsContext,
): DeletionFacts | null {
  if (kept.status !== 'read') return null;
  const backup = kept.backups.find((entry) => entry.takenAt === takenAt);
  const copy = backup ?? kept.furtherCopies.find((entry) => entry.takenAt === takenAt);
  if (copy === undefined) return null;
  const { sizeInBytes, keepReasons, others } = copy;
  const fromNormalMode = backup?.fromNormalMode === true || earlier?.fromNormalMode === true;
  const otherBackups = kept.backups.filter((other) => other.takenAt !== takenAt);
  return {
    takenAt,
    kind: backup === undefined ? 'further-copy' : 'backup',
    sizeInBytes,
    mayHoldMissingFiles: copy.mayHoldMissingFiles || earlier?.mayHoldMissingFiles === true,
    mayBeOtherData:
      keepReasons.some((reason) => reason !== 'may-hold-missing-files') ||
      earlier?.mayBeOtherData === true,
    fromNormalMode,
    leavesOneWithoutMark: fromNormalMode && otherBackups.some((other) => !other.fromNormalMode),
    leavesNoReadableBackup:
      otherBackups.length > 0 && otherBackups.every(({ shareablePath }) => shareablePath === null),
    mayHoldFinishedPartial: copy.mayHoldFinishedPartial,
    others,
    mayHideCopies: kept.mayHideCopies,
    isDataOpen,
  };
}

/**
 * Whether a confirmation that said `confirmed` is still true with the list as it is now, `kept`. If the
 * entry is not in it, that depends on why:
 * - Nothing could be read: true. The user can still delete the chosen folder (ADR-0034 §7).
 * - It is gone, since every folder could be read: true, and the delete goes by its own rules (§4).
 * - Some folder could not be read: false. It may be the chosen one, and nobody knows whether that was
 *   protected in the meantime.
 */
export function confirmationStillHolds(
  confirmed: DeletionFacts,
  kept: KeptManualBackups,
  context: Pick<DeletionFactsContext, 'isDataOpen'>,
): boolean {
  if (kept.status === 'unreadable') return true;
  const now = deletionFactsOf(kept, confirmed.takenAt, context);
  return now === null ? !kept.mayHideCopies : factsStillHold(confirmed, now);
}

/**
 * Whether `confirmed` is still true with the facts `now`: it lacks no warning, and as many copies stay as
 * it said. A copy may have moved from one list to the other: a short read error does that (ADR-0034 §7
 * "The user's choice holds").
 */
export function factsStillHold(confirmed: DeletionFacts, now: DeletionFacts): boolean {
  return (
    (confirmed.mayHoldMissingFiles || !now.mayHoldMissingFiles) &&
    (confirmed.mayBeOtherData || !now.mayBeOtherData) &&
    (confirmed.leavesOneWithoutMark || !now.leavesOneWithoutMark) &&
    (confirmed.leavesNoReadableBackup || !now.leavesNoReadableBackup) &&
    (confirmed.mayHoldFinishedPartial || !now.mayHoldFinishedPartial) &&
    (confirmed.mayHideCopies || !now.mayHideCopies) &&
    (now.isDataOpen || !confirmed.isDataOpen) &&
    stayingAfter(confirmed) === stayingAfter(now)
  );
}

function stayingAfter({ others }: DeletionFacts): number {
  return others.backups + others.furtherCopies;
}
