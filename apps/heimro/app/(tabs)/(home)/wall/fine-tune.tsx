import { Paths } from 'expo-file-system';
import { useLocalSearchParams } from 'expo-router';

import { FineTuneScreen } from '../../../../features/overlay/fine-tune-screen';
import { storedFileUri } from '../../../../services/files/stored-file-uri';

/** The URI of a stored photo file below the app's document directory, read on the device. */
function resolveOnDevice(filePath: string): string | null {
  return storedFileUri(Paths.document.uri, filePath);
}

/**
 * Adjusting a stored alignment by hand (`/wall/fine-tune?wallId=…&baseId=…&overlayId=…`, spec F7,
 * #255), reached from the overlay with `fineTuneHref`. A static route, so Expo Router matches it
 * before `wall/[wallId]`. Works offline: the files are read from the device and never written.
 */
export default function FineTuneRoute() {
  const { wallId, baseId, overlayId } = useLocalSearchParams<{
    wallId: string;
    baseId: string;
    overlayId: string;
  }>();
  return (
    <FineTuneScreen
      wallId={wallId}
      baseId={baseId}
      overlayId={overlayId}
      resolveUri={resolveOnDevice}
    />
  );
}
