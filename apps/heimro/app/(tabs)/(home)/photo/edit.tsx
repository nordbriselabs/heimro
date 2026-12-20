import { useLocalSearchParams } from 'expo-router';

import { EditPhotoScreen } from '../../../../features/photos/edit-photo-screen';

/**
 * "Foto bearbeiten" (`/photo/edit?photoId=…`, #190), reached from the wall detail. A static route,
 * so Expo Router matches it before `photo/[photoId]`; a Photo ID is a UUID, never `edit`.
 */
export default function EditPhotoRoute() {
  const { photoId } = useLocalSearchParams<{ photoId: string }>();
  return <EditPhotoScreen photoId={photoId} />;
}
