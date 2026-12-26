/**
 * Wiring of the photo save on the device (#293): the app's open-save guard and capture lock, the
 * file service over the `stored-file-stat` module, the free storage of expo-file-system, and the
 * repositories and ID generator of the screen's data access.
 *
 * Importing this file loads no native module of ours: the file service loads it on the first save
 * (ADR-0035 §2 "Loading").
 */
import { Paths } from 'expo-file-system';

import { loadStoredFileStat, loadStoredFileSync } from '../../modules/stored-file-stat';
import type { ReadyDataAccess } from '../data-access/data-access';
import { DATA_FOLDER, fileUriToPath, joinPath } from '../database/paths';
import { createDeviceStoredFileWrites } from '../files/expo-stored-file-writes';
import { appFileSaveGuard } from '../files/file-save-guard';
import { appCaptureLock } from './capture-lock';
import { openPhotoSave, type PhotoSaveRequest, type PhotoSaveStart } from './save-photo';

/** Opens the save of a processed photo with the data access the screen shows. */
export function openPhotoSaveOnDevice(
  request: PhotoSaveRequest,
  access: ReadyDataAccess,
): PhotoSaveStart {
  return openPhotoSave(request, {
    guard: appFileSaveGuard(),
    lock: appCaptureLock(),
    files: {
      dataDirectory: joinPath(fileUriToPath(Paths.document.uri), DATA_FOLDER),
      loadFileStat: loadStoredFileStat,
      loadFileSync: loadStoredFileSync,
      writes: createDeviceStoredFileWrites(),
    },
    availableDiskSpace: () => Paths.availableDiskSpace,
    photos: access.repositories.photo,
    newId: access.newId,
  });
}
