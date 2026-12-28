import { devicePhotoCapture } from '../../../../features/photos/device-photo-capture';
import { NewPhotoScreen } from '../../../../features/photos/new-photo-screen';
import type { PhotoCaptureService } from '../../../../features/photos/use-photo-capture';
import { openPhotoSaveOnDevice } from '../../../../services/photos/expo-save-photo';

/** A new photo on the device; stable, as its hook needs. */
const liveNewPhoto: PhotoCaptureService = {
  ...devicePhotoCapture,
  openSave: openPhotoSaveOnDevice,
};

/** The camera without a given wall (`/photo/new`, #297), from the camera button of the overview. */
export default function NewPhotoRoute() {
  return <NewPhotoScreen service={liveNewPhoto} />;
}
