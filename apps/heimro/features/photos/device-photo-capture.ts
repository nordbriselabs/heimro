/**
 * What a new photo needs from the device, wired once for the wall page (#294, #295) and for a new
 * document (#476). Stable, as `usePhotoCapture` needs it, and one for the whole run of the app, so
 * an app error counts as seen in both places.
 */
import { Paths } from 'expo-file-system';

import { freeStorageOrNull } from '../../services/backup/snapshot-files';
import {
  cameraMayShoot,
  openAppSettings,
  readCameraPermission,
  requestCameraPermission,
} from '../../services/photos/device-camera';
import {
  discardCameraPhotoOnDevice,
  processCapturedPhotoOnDevice,
} from '../../services/photos/expo-photo-pipeline';
import { pickPhotoFromGallery } from '../../services/photos/pick-photo';
import { storageSettingsOpener } from '../../services/storage-settings';
import { contactSupport } from '../../services/support/contact-support';
import type { PhotoCaptureDevice } from './use-photo-capture';

export const devicePhotoCapture: PhotoCaptureDevice = {
  pick: pickPhotoFromGallery,
  camera: {
    readPermission: readCameraPermission,
    requestPermission: requestCameraPermission,
    openAppSettings,
    freeStorage: () => freeStorageOrNull(() => Paths.availableDiskSpace),
    mayShoot: cameraMayShoot,
  },
  process: processCapturedPhotoOnDevice,
  discard: discardCameraPhotoOnDevice,
  contactSupport: (diagnosis) => contactSupport({ diagnosis }),
  openStorageSettings: storageSettingsOpener(),
  seenAppErrors: new Set(),
};
