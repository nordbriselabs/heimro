/** Results of `readDataFoldersAside` for tests of the backup screen. Synthetic data only. */
import { dataDamagedTime, isUnusedStagingFolder } from '../services/backup/backup-layout';
import type { DataFolderAside, DataFoldersAside } from '../services/backup/data-folders-aside';

/** What a test sets of a folder; null is a rest under its first name. */
export type DataFolderInput = Partial<DataFolderAside> & Pick<DataFolderAside, 'deletableName'>;

/** The folder as the real list would show it. */
export function dataFolderOf({ deletableName, ...rest }: DataFolderInput): DataFolderAside {
  const isUnused = deletableName !== null && isUnusedStagingFolder(deletableName);
  return {
    deletableName,
    setAsideAt: deletableName === null ? null : dataDamagedTime(deletableName),
    content: isUnused ? 'unused-backup' : 'may-hold-newer-entries',
    sizeInBytes: 12_300_000,
    sizeIsMinimum: false,
    newestFileAt: 9,
    ...rest,
  };
}

/** A readable document directory with `folders`, in the order given. */
export function dataFoldersOf(folders: readonly DataFolderInput[]): DataFoldersAside {
  return { status: 'read', folders: folders.map(dataFolderOf) };
}
