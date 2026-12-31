/**
 * What the confirmation before deleting a safety backup says about what stays (#514), as facts without
 * texts, and whether they still hold once the delete has the data lock; as `deletion-facts.ts` for a manual
 * backup. In doubt they do not hold: then nothing is deleted.
 */
import type { KeptManualBackups } from './kept-manual-backups';
import type { SafetyBackupEntry, SafetyBackupList } from './safety-backup-list';

/** The facts of one confirmation. */
export interface SafetyDeletionFacts {
  /** The chosen entry, as the screen showed it. */
  readonly entry: SafetyBackupEntry;
  /** How many of the shown copies stay. */
  readonly others: {
    readonly safetyBackups: number;
    readonly manualBackups: number;
    readonly furtherCopies: number;
  };
  /** The manual backups could not all be read, so more than `others` may stay. */
  readonly mayHideCopies: boolean;
  /** Copies stay, but no backup that ends intact, so none the app can share or restore. */
  readonly leavesNoReadableBackup: boolean;
  /** Whether the data of the app is open; if not, this may be the last copy of all of it. */
  readonly isDataOpen: boolean;
}

/** What `safetyDeletionFactsOf` looks at: everything the screen lists. */
export interface ListedBackups {
  readonly safety: SafetyBackupList;
  readonly kept: KeptManualBackups;
  readonly isDataOpen: boolean;
}

/** The facts of the entry `backup`, or null if the list of the safety backups does not have it. */
export function safetyDeletionFactsOf(
  { safety, kept, isDataOpen }: ListedBackups,
  backup: SafetyBackupEntry['backup'],
): SafetyDeletionFacts | null {
  if (safety.status !== 'read') return null;
  const entry = safety.entries.find((other) => isSameBackup(other.backup, backup));
  if (entry === undefined) return null;
  const otherEntries = safety.entries.filter((other) => other !== entry);
  const manualBackups = kept.status === 'read' ? kept.backups : [];
  const furtherCopies = kept.status === 'read' ? kept.furtherCopies.length : 0;
  const staying = otherEntries.length + manualBackups.length + furtherCopies;
  return {
    entry,
    others: {
      safetyBackups: otherEntries.length,
      manualBackups: manualBackups.length,
      furtherCopies,
    },
    mayHideCopies: kept.status !== 'read' || kept.mayHideCopies,
    leavesNoReadableBackup:
      staying > 0 &&
      !otherEntries.some(({ canShareAndRestore }) => canShareAndRestore) &&
      !manualBackups.some(({ shareablePath }) => shareablePath !== null),
    isDataOpen,
  };
}

/**
 * Whether a confirmation that said `confirmed` is still true with what is on the device now. That the entry
 * is still the same ZIP is not looked at: the delete checks it itself, in one step with deleting it.
 */
export function safetyConfirmationStillHolds(
  confirmed: SafetyDeletionFacts,
  listed: ListedBackups,
): boolean {
  const now = safetyDeletionFactsOf(listed, confirmed.entry.backup);
  if (now === null) return false;
  return (
    now.others.safetyBackups === confirmed.others.safetyBackups &&
    // A short read error moves a manual backup to the further copies; it stays all the same.
    manualCopiesOf(now) === manualCopiesOf(confirmed) &&
    (confirmed.mayHideCopies || !now.mayHideCopies) &&
    (confirmed.leavesNoReadableBackup || !now.leavesNoReadableBackup) &&
    (now.isDataOpen || !confirmed.isDataOpen)
  );
}

/** Whether `one` and `other` name the same file. It says nothing about what is in it. */
export function isSameBackup(
  one: SafetyBackupEntry['backup'],
  other: SafetyBackupEntry['backup'],
): boolean {
  if (one === 'safety' || other === 'safety') return one === other;
  return one.keptAt === other.keptAt;
}

function manualCopiesOf({ others }: SafetyDeletionFacts): number {
  return others.manualBackups + others.furtherCopies;
}
