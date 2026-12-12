import { useLocalSearchParams } from 'expo-router';

import { RoomDetailScreen } from '../../../../features/rooms/room-detail-screen';

/** The room detail (`/room/<roomId>`), reached from a room's tile in the overview. */
export default function RoomDetailRoute() {
  const { roomId } = useLocalSearchParams<{ roomId: string }>();
  return <RoomDetailScreen roomId={roomId} />;
}
