import { useLocalSearchParams } from 'expo-router';

import { DeviceDetailScreen } from '../../../../../features/devices/device-detail-screen';

/**
 * The page of a device (`/documents/device/<deviceId>`, #474), from the list of devices or the page
 * of the contact who installed it.
 */
export default function DeviceDetailRoute() {
  const { deviceId } = useLocalSearchParams<{ deviceId: string }>();
  return <DeviceDetailScreen deviceId={deviceId} />;
}
