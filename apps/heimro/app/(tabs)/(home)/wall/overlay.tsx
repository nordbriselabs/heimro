import { Paths } from 'expo-file-system';
import { useLocalSearchParams } from 'expo-router';

import { OverlayScreen } from '../../../../features/overlay/overlay-screen';
import { storedFileUri } from '../../../../services/files/stored-file-uri';

/** The URI of a stored photo file below the app's document directory, read on the device. */
function resolveOnDevice(filePath: string): string | null {
  return storedFileUri(Paths.document.uri, filePath);
}

/**
 * The before/after overlay of a wall (`/wall/overlay?wallId=…`, spec F7, #252), reached from the
 * wall detail with `overlayHref`. A static route, so Expo Router matches it before
 * `wall/[wallId]`; a Wall ID is a UUID, never `overlay`. Works offline: the files are read from
 * the device and never written.
 */
export default function OverlayRoute() {
  const { wallId } = useLocalSearchParams<{ wallId: string }>();
  return <OverlayScreen wallId={wallId} resolveUri={resolveOnDevice} />;
}
