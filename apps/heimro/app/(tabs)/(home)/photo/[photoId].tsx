import { Paths } from 'expo-file-system';
import { useLocalSearchParams } from 'expo-router';

import { PhotoViewerScreen } from '../../../../features/photos/photo-viewer-screen';
import { storedFileUri } from '../../../../services/files/stored-file-uri';

/** The URI of a stored photo file below the app's document directory, read on the device. */
function resolveOnDevice(filePath: string): string | null {
  return storedFileUri(Paths.document.uri, filePath);
}

/**
 * A wall photo in full view (`/photo/<photoId>`, #140), reached from the wall detail (#43) with
 * `photoViewerHref`. Works offline: the file is read from the device.
 */
export default function PhotoViewerRoute() {
  const { photoId } = useLocalSearchParams<{ photoId: string }>();
  return <PhotoViewerScreen photoId={photoId} resolveUri={resolveOnDevice} />;
}
