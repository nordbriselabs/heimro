import { useLocalSearchParams } from 'expo-router';

import { CreateFloorScreen } from '../../../../features/floors/create-floor-screen';

/**
 * "Geschoss anlegen" (`/floor/new?propertyId=…`), reached from the overview and from "Geschosse
 * bearbeiten" (spec F1 point 2).
 */
export default function CreateFloorRoute() {
  const { propertyId } = useLocalSearchParams<{ propertyId: string }>();
  return <CreateFloorScreen propertyId={propertyId} />;
}
