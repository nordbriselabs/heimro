import { useLocalSearchParams } from 'expo-router';

import { CreateWallScreen } from '../../../../features/walls/create-wall-screen';

/**
 * "Wand anlegen" (`/wall/new?roomId=…`), reached from the room detail. A static route, so Expo
 * Router matches it before `wall/[wallId]`; a Wall ID is a UUID, never `new`.
 */
export default function CreateWallRoute() {
  const { roomId } = useLocalSearchParams<{ roomId: string }>();
  return <CreateWallScreen roomId={roomId} />;
}
