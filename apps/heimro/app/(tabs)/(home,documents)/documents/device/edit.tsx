import { useLocalSearchParams } from 'expo-router';

import { EditDeviceScreen } from '../../../../../features/devices/edit-device-screen';

/** "Gerät bearbeiten" (`/documents/device/edit?deviceId=…`, #474), from the device's page. */
export default function EditDeviceRoute() {
  const { deviceId } = useLocalSearchParams<{ deviceId: string }>();
  return <EditDeviceScreen deviceId={deviceId} />;
}
