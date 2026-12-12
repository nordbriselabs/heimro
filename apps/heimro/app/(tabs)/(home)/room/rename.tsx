import { useLocalSearchParams } from 'expo-router';

import { RenameRoomScreen } from '../../../../features/rooms/rename-room-screen';

/**
 * "Raum umbenennen" (`/room/rename?roomId=…`), reached from the room detail. A static route, so
 * Expo Router matches it before `room/[roomId]`; a Room ID is a UUID, never `rename`.
 */
export default function RenameRoomRoute() {
  const { roomId } = useLocalSearchParams<{ roomId: string }>();
  return <RenameRoomScreen roomId={roomId} />;
}
