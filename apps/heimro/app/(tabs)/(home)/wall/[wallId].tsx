import { Paths } from 'expo-file-system';
import { useLocalSearchParams } from 'expo-router';

import { devicePhotoCapture } from '../../../../features/photos/device-photo-capture';
import type { PhotoCaptureService } from '../../../../features/photos/use-photo-capture';
import { WallDetailScreen } from '../../../../features/walls/wall-detail-screen';
import { storedFileUri } from '../../../../services/files/stored-file-uri';
import { openPhotoSaveOnDevice } from '../../../../services/photos/expo-save-photo';

/** The URI of a stored photo file below the app's document directory, read on the device. */
function resolveOnDevice(filePath: string): string | null {
  return storedFileUri(Paths.document.uri, filePath);
}

/** A new photo on the device; stable, as its hook needs, and one for the whole run of the app. */
const livePhotoCapture: PhotoCaptureService = {
  ...devicePhotoCapture,
  openSave: openPhotoSaveOnDevice,
};

/**
 * The wall detail (`/wall/<wallId>`, spec "Screens and navigation", F2), reached from a wall's row
 * in the room detail: its photos by stage, each opening the full view (#187), and a new photo from
 * the camera (#295) or the gallery (#294). Works offline: the files are read from the device.
 */
export default function WallDetailRoute() {
  const { wallId } = useLocalSearchParams<{ wallId: string }>();
  return (
    <WallDetailScreen
      wallId={wallId}
      resolveUri={resolveOnDevice}
      photoCapture={livePhotoCapture}
    />
  );
}
