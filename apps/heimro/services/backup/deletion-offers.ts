/**
 * Which backups the app may propose to delete after a backup or a restore failed for too little storage, and
 * in which order (#291, ADR-0012 §7, ADR-0034 §4, ADR-0048 §4). Only a proposal: the delete itself is that of
 * the lists, with its question and its checks under the data lock.
 *
 * - **Only what was read:** a further copy, and a backup that cannot be read right now, may be a good one
 *   behind a passing read error. Their lists still have a delete.
 * - **Never the backup that is being restored:** a picked file and its copies are in neither list, and
 *   `pending.zip` is in none either. A restore from the list (#517) has to leave its source out here.
 */
import type { KeptBackup, KeptManualBackups } from './kept-manual-backups';
import type { SafetyBackupEntry, SafetyBackupList } from './safety-backup-list';

/** A manual backup to propose. */
export interface ManualDeletionOffer {
  readonly kind: 'manual';
  readonly backup: KeptBackup;
  /** The newest backup that stays and differs in `normal-mode.mark`, or null. */
  readonly counterpart: KeptBackup | null;
}

/** A safety backup to propose. */
export interface SafetyDeletionOffer {
  readonly kind: 'safety';
  readonly entry: SafetyBackupEntry;
}

export type DeletionOffer = ManualDeletionOffer | SafetyDeletionOffer;

/**
 * The backups to propose, the first choice first: manual ones that are not protected, safety backups, and
 * protected manual ones last. Empty until the manual backups were read: what stays is not known before.
 */
export function deletionOffersOf(
  kept: KeptManualBackups | null,
  safety: SafetyBackupList | null,
): readonly DeletionOffer[] {
  if (kept === null) return [];
  const manual = kept.status === 'read' ? manualOffersOf(kept.backups) : [];
  const isProtected = ({ backup }: ManualDeletionOffer): boolean => backup.keepReasons.length > 0;
  return [
    ...manual.filter((offer) => !isProtected(offer)),
    ...(safety?.status === 'read' ? safetyOffersOf(safety.entries) : []),
    ...manual.filter(isProtected),
  ];
}

function manualOffersOf(backups: readonly KeptBackup[]): readonly ManualDeletionOffer[] {
  return backups
    .filter(({ shareablePath, isNotIntact }) => shareablePath !== null || isNotIntact)
    .sort(compareManual)
    .map((backup) => {
      const others = backups.filter(
        ({ fromNormalMode }) => fromNormalMode !== backup.fromNormalMode,
      );
      const [newest = null] = others.sort((a, b) => b.takenAt - a.takenAt);
      return { kind: 'manual', backup, counterpart: newest };
    });
}

/**
 * First the one whose loss costs least. `normal-mode.mark` comes after what was found in the backup itself: it
 * says how the data was opened, never that the ZIP was checked (ADR-0054, addendum of #402, remaining risk 5).
 * The one without it goes first, whatever the dates (ADR-0034 §4).
 */
function compareManual(one: KeptBackup, other: KeptBackup): number {
  return (
    Number(one.mayHoldMissingFiles) - Number(other.mayHoldMissingFiles) ||
    Number(other.isNotIntact) - Number(one.isNotIntact) ||
    Number(one.fromNormalMode) - Number(other.fromNormalMode) ||
    one.takenAt - other.takenAt
  );
}

/** Unusable ones first, then `safety.zip`, which the next restore replaces anyway, then the oldest. */
function safetyOffersOf(entries: readonly SafetyBackupEntry[]): readonly SafetyDeletionOffer[] {
  return entries
    .filter(({ fingerprint }) => fingerprint !== null)
    .sort(
      (one, other) =>
        Number(one.canShareAndRestore) - Number(other.canShareAndRestore) ||
        setAsideAt(one) - setAsideAt(other),
    )
    .map((entry) => ({ kind: 'safety', entry }));
}

function setAsideAt({ backup }: SafetyBackupEntry): number {
  return backup === 'safety' ? Number.MIN_SAFE_INTEGER : backup.keptAt;
}
