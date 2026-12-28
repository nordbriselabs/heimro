import { useLocalSearchParams } from 'expo-router';

import {
  NewDocumentScreen,
  type NewDocumentService,
} from '../../../../features/documents/new-document-screen';
import { devicePhotoCapture } from '../../../../features/photos/device-photo-capture';
import { openNewDocumentSaveOnDevice } from '../../../../services/documents/expo-save-new-document';

/** A new document on the device; stable, as its hooks need. */
const liveNewDocument: NewDocumentService = {
  ...devicePhotoCapture,
  openSave: openNewDocumentSaveOnDevice,
};

/**
 * "Dokument hinzufügen" (`/documents/document/new?propertyId=…`, #476), from the list of documents:
 * a photo from the camera or the gallery, then its details. The photo is never in the route.
 */
export default function NewDocumentRoute() {
  const { propertyId } = useLocalSearchParams<{ propertyId: string }>();
  return <NewDocumentScreen propertyId={propertyId} service={liveNewDocument} />;
}
