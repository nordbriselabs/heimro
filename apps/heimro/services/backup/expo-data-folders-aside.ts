/**
 * Wiring: the data folders set aside on the device for the backup screen (#515), over the native file calls.
 * It only reads, takes no lock and needs no open database. Importing this file loads no native module of
 * ours; the first call does.
 */
import { Paths } from 'expo-file-system';

import { loadStoredFileStat } from '../../modules/stored-file-stat';
import { fileUriToPath } from '../database/paths';
import { reportBackupInDevelopment } from './backup-service';
import {
  nameDataFoldersAside,
  readDataFoldersAside,
  type DataFolderAside,
  type DataFoldersAside,
  type NamedDataFolder,
  type ReadDataFoldersAsideOptions,
} from './data-folders-aside';
import { isPlausibleTime } from './safety-backup-list';

/**
 * Every data folder set aside; see `readDataFoldersAside`. The name can give an impossible date if the clock
 * was wrong then: no date is shown.
 *
 * @throws if the native module cannot be loaded.
 */
export async function liveDataFoldersAside(): Promise<DataFoldersAside> {
  const list = readDataFoldersAside(liveOptions());
  if (list.status !== 'read') return list;
  const now = Date.now();
  const withPlausibleDate = (folder: DataFolderAside): DataFolderAside => {
    const { setAsideAt } = folder;
    if (setAsideAt === null || isPlausibleTime(setAsideAt, now)) return folder;
    return { ...folder, setAsideAt: null };
  };
  return { status: 'read', folders: list.folders.map(withPlausibleDate) };
}

/** The same folders without their size; see `nameDataFoldersAside`. */
export function liveNamedDataFolders(): DataFoldersAside<NamedDataFolder> {
  return nameDataFoldersAside(liveOptions());
}

function liveOptions(): ReadDataFoldersAsideOptions {
  return {
    tree: loadStoredFileStat(),
    documentDirectory: fileUriToPath(Paths.document.uri),
    report: reportBackupInDevelopment,
  };
}
