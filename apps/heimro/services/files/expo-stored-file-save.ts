/**
 * Wiring of every save of a stored file on the device (#293, #476): the app's open-save guard and
 * capture lock, the file service over the `stored-file-stat` module, the free storage of
 * expo-file-system, and the ID generator of the screen's data access. So a photo and a document
 * share one guard, and no restore starts while either is open.
 *
 * Importing this file loads no native module of ours: the file service loads it on the first save
 * (ADR-0035 §2 "Loading").
 */
import { Paths } from 'expo-file-system';

import { loadStoredFileStat, loadStoredFileSync } from '../../modules/stored-file-stat';
import type { ReadyDataAccess } from '../data-access/data-access';
import { DATA_FOLDER, fileUriToPath, joinPath } from '../database/paths';
import { appCaptureLock } from '../photos/capture-lock';
import { createDeviceStoredFileWrites } from './expo-stored-file-writes';
import { appFileSaveGuard } from './file-save-guard';
import type { StoredFileSaveDeps } from './stored-file-save';

/** What a save on this device needs, for the data access the screen shows. */
export function deviceStoredFileSaveDeps(
  access: Pick<ReadyDataAccess, 'newId'>,
): StoredFileSaveDeps {
  return {
    guard: appFileSaveGuard(),
    lock: appCaptureLock(),
    files: {
      dataDirectory: joinPath(fileUriToPath(Paths.document.uri), DATA_FOLDER),
      loadFileStat: loadStoredFileStat,
      loadFileSync: loadStoredFileSync,
      writes: createDeviceStoredFileWrites(),
    },
    availableDiskSpace: () => Paths.availableDiskSpace,
    newId: access.newId,
  };
}
