import { useLocalSearchParams } from 'expo-router';

import { EditFloorsScreen } from '../../../../features/floors/edit-floors-screen';

/**
 * "Geschosse bearbeiten" (`/floor/edit?propertyId=…`), reached from the overview: sorting and
 * renaming the floors (spec F1 point 2).
 */
export default function EditFloorsRoute() {
  const { propertyId } = useLocalSearchParams<{ propertyId: string }>();
  return <EditFloorsScreen propertyId={propertyId} />;
}
