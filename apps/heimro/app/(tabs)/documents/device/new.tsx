import { useLocalSearchParams } from 'expo-router';

import { CreateDeviceScreen } from '../../../../features/devices/create-device-screen';

/** "Gerät anlegen" (`/documents/device/new?propertyId=…`, #474), from the list of devices. */
export default function CreateDeviceRoute() {
  const { propertyId } = useLocalSearchParams<{ propertyId: string }>();
  return <CreateDeviceScreen propertyId={propertyId} />;
}
