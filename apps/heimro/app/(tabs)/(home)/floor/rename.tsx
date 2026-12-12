import { useLocalSearchParams } from 'expo-router';

import { RenameFloorScreen } from '../../../../features/floors/rename-floor-screen';

/** "Geschoss umbenennen" (`/floor/rename?floorId=…`), reached from "Geschosse bearbeiten". */
export default function RenameFloorRoute() {
  const { floorId } = useLocalSearchParams<{ floorId: string }>();
  return <RenameFloorScreen floorId={floorId} />;
}
