import { useLocalSearchParams } from 'expo-router';

import { CreateDeviceScreen } from '../../../../../features/devices/create-device-screen';

/**
 * "Gerät anlegen" (`/documents/device/new?propertyId=…`, #474), from the list of devices, with
 * `roomId` from a room (#479), or with `requestId` from the form of a document that links the new
 * device (`new-device-request.ts`, #475).
 */
export default function CreateDeviceRoute() {
  const { propertyId, requestId, roomId } = useLocalSearchParams<{
    propertyId: string;
    requestId?: string;
    roomId?: string;
  }>();
  return <CreateDeviceScreen propertyId={propertyId} requestId={requestId} roomId={roomId} />;
}
