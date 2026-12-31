/**
 * What the confirmation before deleting a data folder set aside says about what stays (#515), as facts
 * without texts, and whether they still hold once the delete has the data lock; as
 * `safety-deletion-facts.ts` for a safety backup. In doubt they do not hold: then nothing is deleted.
 */
import type { DataFolderAside, DataFoldersAside, NamedDataFolder } from './data-folders-aside';
import type { KeptManualBackups } from './kept-manual-backups';
import type { SafetyBackupList } from './safety-backup-list';

/** What stays, counted from what the screen lists. */
export interface StayingCopies {
  /** How many of the shown copies stay. */
  readonly others: {
    /** The other folders that can hold newer entries, also a rest under its first name. */
    readonly dataFolders: number;
    readonly unusedBackups: number;
    readonly safetyBackups: number;
    readonly manualBackups: number;
    readonly furtherCopies: number;
  };
  /** The backups could not all be read, so more than `others` may stay. */
  readonly mayHideCopies: boolean;
  /** Copies stay, but no backup that ends intact, so none the app can share or restore. */
  readonly leavesNoReadableBackup: boolean;
  /** Whether the data of the app is open; if not, this may be the last copy of all of it. */
  readonly isDataOpen: boolean;
}

/** The facts of one confirmation. */
export interface DataFolderDeletionFacts extends StayingCopies {
  /** The chosen folder, as the screen showed it. */
  readonly folder: DataFolderAside;
}

/** What `stayingCopiesOf` looks at: everything the screen lists. */
export interface ListedCopies {
  readonly folders: DataFoldersAside<NamedDataFolder>;
  readonly safety: SafetyBackupList;
  readonly kept: KeptManualBackups;
  readonly isDataOpen: boolean;
}

/** What stays without the folder `deletableName`, or null if the list of the folders does not have it. */
export function stayingCopiesOf(
  { folders, safety, kept, isDataOpen }: ListedCopies,
  deletableName: string | null,
): StayingCopies | null {
  if (folders.status !== 'read' || deletableName === null) return null;
  const otherFolders = folders.folders.filter((other) => other.deletableName !== deletableName);
  if (otherFolders.length === folders.folders.length) return null;
  const unusedBackups = otherFolders.filter(({ content }) => content === 'unused-backup').length;
  const safetyBackups = safety.status === 'read' ? safety.entries : [];
  const manualBackups = kept.status === 'read' ? kept.backups : [];
  const furtherCopies = kept.status === 'read' ? kept.furtherCopies.length : 0;
  const staying = otherFolders.length + safetyBackups.length + manualBackups.length + furtherCopies;
  return {
    others: {
      dataFolders: otherFolders.length - unusedBackups,
      unusedBackups,
      safetyBackups: safetyBackups.length,
      manualBackups: manualBackups.length,
      furtherCopies,
    },
    mayHideCopies: safety.status !== 'read' || kept.status !== 'read' || kept.mayHideCopies,
    leavesNoReadableBackup:
      staying > 0 &&
      !safetyBackups.some(({ canShareAndRestore }) => canShareAndRestore) &&
      !manualBackups.some(({ shareablePath }) => shareablePath !== null),
    isDataOpen,
  };
}

/**
 * Whether a confirmation that said `confirmed` is still true with what is on the device now. That the folder
 * still holds the same is not looked at: the delete checks it itself, in one step with deleting it.
 */
export function dataFolderConfirmationStillHolds(
  confirmed: DataFolderDeletionFacts,
  listed: ListedCopies,
): boolean {
  const now = stayingCopiesOf(listed, confirmed.folder.deletableName);
  if (now === null) return false;
  return (
    now.others.dataFolders === confirmed.others.dataFolders &&
    now.others.unusedBackups === confirmed.others.unusedBackups &&
    now.others.safetyBackups === confirmed.others.safetyBackups &&
    // A short read error moves a manual backup to the further copies; it stays all the same.
    manualCopiesOf(now) === manualCopiesOf(confirmed) &&
    (confirmed.mayHideCopies || !now.mayHideCopies) &&
    (confirmed.leavesNoReadableBackup || !now.leavesNoReadableBackup) &&
    (now.isDataOpen || !confirmed.isDataOpen)
  );
}

function manualCopiesOf({ others }: StayingCopies): number {
  return others.manualBackups + others.furtherCopies;
}
