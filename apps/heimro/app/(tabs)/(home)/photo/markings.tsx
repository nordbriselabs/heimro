import { Paths } from 'expo-file-system';
import { useLocalSearchParams } from 'expo-router';

import { PhotoEditorScreen } from '../../../../features/photo-editor/photo-editor-screen';
import { storedFileUri } from '../../../../services/files/stored-file-uri';

/** The URI of a stored photo file below the app's document directory, read on the device. */
function resolveOnDevice(filePath: string): string | null {
  return storedFileUri(Paths.document.uri, filePath);
}

/**
 * The photo editor (`/photo/markings?photoId=…`, #219), reached from the full view and the wall
 * detail with `photoEditorHref`. A static route, so Expo Router matches it before
 * `photo/[photoId]`; a Photo ID is a UUID, never `markings`. Works offline: the file is read from
 * the device and never written.
 */
export default function PhotoEditorRoute() {
  const { photoId } = useLocalSearchParams<{ photoId: string }>();
  return <PhotoEditorScreen photoId={photoId} resolveUri={resolveOnDevice} />;
}
