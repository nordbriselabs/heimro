import { useLocalSearchParams } from 'expo-router';

import { CreateRoomScreen } from '../../../../features/rooms/create-room-screen';

/**
 * "Raum anlegen" (`/room/new?floorId=…`), reached from a floor's section of the overview. A
 * static route, so Expo Router matches it before `room/[roomId]`; a Room ID is a UUID, never
 * `new`.
 */
export default function CreateRoomRoute() {
  const { floorId } = useLocalSearchParams<{ floorId: string }>();
  return <CreateRoomScreen floorId={floorId} />;
}
