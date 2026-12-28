/**
 * Wiring of the photo save on the device (#293): what every save of a stored file needs
 * (`expo-stored-file-save.ts`) and the photo repository of the screen's data access.
 */
import type { ReadyDataAccess } from '../data-access/data-access';
import { deviceStoredFileSaveDeps } from '../files/expo-stored-file-save';
import { openPhotoSave, type PhotoSaveRequest, type PhotoSaveStart } from './save-photo';

/** Opens the save of a processed photo with the data access the screen shows. */
export function openPhotoSaveOnDevice(
  request: PhotoSaveRequest,
  access: ReadyDataAccess,
): PhotoSaveStart {
  return openPhotoSave(request, {
    ...deviceStoredFileSaveDeps(access),
    photos: access.repositories.photo,
  });
}
