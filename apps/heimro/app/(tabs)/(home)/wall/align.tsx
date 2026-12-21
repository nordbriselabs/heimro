import { Paths } from 'expo-file-system';
import { useLocalSearchParams } from 'expo-router';

import { AlignScreen } from '../../../../features/overlay/align-screen';
import { storedFileUri } from '../../../../services/files/stored-file-uri';

/** The URI of a stored photo file below the app's document directory, read on the device. */
function resolveOnDevice(filePath: string): string | null {
  return storedFileUri(Paths.document.uri, filePath);
}

/**
 * Aligning two photos of a wall (`/wall/align?wallId=…&baseId=…&overlayId=…`, spec F7, #254),
 * reached from the overlay with `alignHref`. A static route, so Expo Router matches it before
 * `wall/[wallId]`. Works offline: the files are read from the device and never written.
 */
export default function AlignRoute() {
  const { wallId, baseId, overlayId } = useLocalSearchParams<{
    wallId: string;
    baseId: string;
    overlayId: string;
  }>();
  return (
    <AlignScreen
      wallId={wallId}
      baseId={baseId}
      overlayId={overlayId}
      resolveUri={resolveOnDevice}
    />
  );
}
