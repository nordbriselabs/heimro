import { useLocalSearchParams } from 'expo-router';

import { EditPropertyScreen } from '../../../../features/property-edit/edit-property-screen';

/** "Zuhause bearbeiten" (`/property/edit?propertyId=…`), reached from the property overview. */
export default function EditPropertyRoute() {
  const { propertyId } = useLocalSearchParams<{ propertyId: string }>();
  return <EditPropertyScreen propertyId={propertyId} />;
}
