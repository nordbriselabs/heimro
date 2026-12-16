import { Paths } from 'expo-file-system';
import { useLocalSearchParams } from 'expo-router';

import { RoomDetailScreen } from '../../../../features/rooms/room-detail-screen';
import { storedFileUri } from '../../../../services/files/stored-file-uri';

/** The URI of a stored photo file below the app's document directory, read on the device. */
function resolveOnDevice(filePath: string): string | null {
  return storedFileUri(Paths.document.uri, filePath);
}

/** The room detail (`/room/<roomId>`), reached from a room's tile in the overview. */
export default function RoomDetailRoute() {
  const { roomId } = useLocalSearchParams<{ roomId: string }>();
  return <RoomDetailScreen roomId={roomId} resolveUri={resolveOnDevice} />;
}
