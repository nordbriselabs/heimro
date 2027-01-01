/**
 * Which backups the app may propose to delete after a backup or a restore failed for too little storage, and
 * in which order (#291, ADR-0012 §7, ADR-0034 §4, ADR-0048 §4 and its addendum). Only a proposal: the delete
 * itself is that of the lists, with its question and its checks under the data lock.
 *
 * - **Only what was read:** a further copy, and a backup that cannot be read right now, may be a good one
 *   behind a passing read error. So may a `*.partial` next to any ZIP, which the delete takes too (#719,
 *   #741). Their lists still have a delete.
 * - **Never the backup that is being restored** (ADR-0014 §7.8): a picked file and its copies are in neither
 *   list, and `pending.zip` is in none either. One restored from the lists (#517) is left out as `restored`.
 */
import { deletionFactsOf, type DeletionFacts } from './deletion-facts';
import type { KeptBackup, KeptManualBackups } from './kept-manual-backups';
import type { ListedBackup } from './listed-backup';
import type { SafetyBackupList } from './safety-backup-list';
import {
  isSameBackup,
  safetyDeletionFactsOf,
  type SafetyDeletionFacts,
} from './safety-deletion-facts';

/** A manual backup to propose. */
export interface ManualDeletionOffer {
  readonly kind: 'manual';
  readonly backup: KeptBackup;
  /** The facts its question has too, so the proposal warns of the same. */
  readonly facts: DeletionFacts;
  /**
   * The newest backup that stays, ends intact and differs in `normal-mode.mark`, or null. Also null if the
   * proposed one is not intact: then its mark says nothing for it.
   */
  readonly counterpart: KeptBackup | null;
}

/** A safety backup to propose, by the facts of its question. */
export interface SafetyDeletionOffer {
  readonly kind: 'safety';
  readonly facts: SafetyDeletionFacts;
}

export type DeletionOffer = ManualDeletionOffer | SafetyDeletionOffer;

/** What the screen lists; null before the first read. */
export interface OfferedLists {
  readonly kept: KeptManualBackups | null;
  readonly safety: SafetyBackupList | null;
  readonly isDataOpen: boolean;
}

/** The facts of the last delete of the manual backup `takenAt` if it failed (`Deletion.failedFacts`). */
export type FailedFacts = (takenAt: number) => DeletionFacts | undefined;

/**
 * The backups to propose, the first choice first: manual ones that are not protected, safety backups, and
 * protected manual ones last. Empty until the manual backups were read: what stays is not known before.
 *
 * @param restored the backup of the lists that the failed restore was reading, or null. Never proposed.
 */
export function deletionOffersOf(
  lists: OfferedLists,
  failedFacts: FailedFacts,
  restored: ListedBackup | null,
): readonly DeletionOffer[] {
  const { kept, safety, isDataOpen } = lists;
  if (kept === null) return [];
  const manual = manualOffersOf(kept, isDataOpen, failedFacts);
  // A failed delete can have removed `keep.mark` and left the ZIP. In doubt it was protected.
  const isProtected = ({ backup }: ManualDeletionOffer): boolean => {
    const earlier = failedFacts(backup.takenAt);
    return (
      backup.keepReasons.length > 0 ||
      earlier?.mayBeOtherData === true ||
      earlier?.mayHoldMissingFiles === true
    );
  };
  const offers: readonly DeletionOffer[] = [
    ...manual.filter((offer) => !isProtected(offer)),
    ...(safety === null ? [] : safetyOffersOf(safety, kept, isDataOpen)),
    ...manual.filter(isProtected),
  ];
  return offers.filter((offer) => !isOfferOf(offer, restored));
}

/** Whether `offer` proposes the backup `listed`. Only the name counts: in doubt it is the same one. */
function isOfferOf(offer: DeletionOffer, listed: ListedBackup | null): boolean {
  if (offer.kind === 'manual') {
    return listed?.kind === 'manual' && offer.backup.takenAt === listed.takenAt;
  }
  return listed?.kind === 'safety' && isSameBackup(offer.facts.entry.backup, listed.entry.backup);
}

function manualOffersOf(
  kept: KeptManualBackups,
  isDataOpen: boolean,
  failedFacts: FailedFacts,
): readonly ManualDeletionOffer[] {
  if (kept.status !== 'read') return [];
  const known = kept.backups.flatMap((backup) => {
    const { takenAt } = backup;
    const facts = deletionFactsOf(kept, takenAt, { isDataOpen, earlier: failedFacts(takenAt) });
    return facts === null ? [] : [{ backup, facts }];
  });
  const readable = known
    .filter(({ backup }) => backup.shareablePath !== null)
    .sort((one, other) => other.backup.takenAt - one.backup.takenAt);
  return known
    .filter(
      ({ backup }) =>
        !backup.mayHoldFinishedPartial && (backup.shareablePath !== null || backup.isNotIntact),
    )
    .sort(compareManual)
    .map(({ backup, facts }) => {
      const counterpart =
        backup.shareablePath === null
          ? undefined
          : readable.find((other) => other.facts.fromNormalMode !== facts.fromNormalMode);
      return { kind: 'manual', backup, facts, counterpart: counterpart?.backup ?? null };
    });
}

/** A manual backup of the list with its facts. */
type KnownBackup = Pick<ManualDeletionOffer, 'backup' | 'facts'>;

/**
 * First the one whose loss costs least. `normal-mode.mark` comes after what was found in the backup itself: it
 * says how the data was opened, never that the ZIP was checked (ADR-0054, addendum of #402, remaining risk 5).
 * The one without it goes first, whatever the dates (ADR-0034 §4).
 */
function compareManual(one: KnownBackup, other: KnownBackup): number {
  return (
    Number(one.facts.mayHoldMissingFiles) - Number(other.facts.mayHoldMissingFiles) ||
    Number(other.backup.isNotIntact) - Number(one.backup.isNotIntact) ||
    Number(one.facts.fromNormalMode) - Number(other.facts.fromNormalMode) ||
    one.backup.takenAt - other.backup.takenAt
  );
}

/** Unusable ones first, then `safety.zip`, which the next restore replaces anyway, then the oldest. */
function safetyOffersOf(
  safety: SafetyBackupList,
  kept: KeptManualBackups,
  isDataOpen: boolean,
): readonly SafetyDeletionOffer[] {
  if (safety.status !== 'read') return [];
  return safety.entries
    .filter(({ fingerprint }) => fingerprint !== null)
    .sort(
      (one, other) =>
        Number(one.canShareAndRestore) - Number(other.canShareAndRestore) ||
        setAsideAt(one) - setAsideAt(other),
    )
    .flatMap(({ backup }) => {
      const facts = safetyDeletionFactsOf({ safety, kept, isDataOpen }, backup);
      return facts === null ? [] : [{ kind: 'safety', facts }];
    });
}

function setAsideAt({ backup }: SafetyDeletionFacts['entry']): number {
  return backup === 'safety' ? Number.MIN_SAFE_INTEGER : backup.keptAt;
}
