import { Paths } from 'expo-file-system';
import { useLocalSearchParams } from 'expo-router';

import { WallDetailScreen } from '../../../../features/walls/wall-detail-screen';
import { storedFileUri } from '../../../../services/files/stored-file-uri';

/** The URI of a stored photo file below the app's document directory, read on the device. */
function resolveOnDevice(filePath: string): string | null {
  return storedFileUri(Paths.document.uri, filePath);
}

/**
 * The wall detail (`/wall/<wallId>`, spec "Screens and navigation", F2), reached from a wall's row
 * in the room detail: its photos by stage, each opening the full view (#187). Works offline: the
 * files are read from the device.
 */
export default function WallDetailRoute() {
  const { wallId } = useLocalSearchParams<{ wallId: string }>();
  return <WallDetailScreen wallId={wallId} resolveUri={resolveOnDevice} />;
}
