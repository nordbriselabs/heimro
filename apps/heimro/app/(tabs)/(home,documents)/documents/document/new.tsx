import { useLocalSearchParams } from 'expo-router';

import {
  NewDocumentScreen,
  type NewDocumentService,
} from '../../../../../features/documents/new-document-screen';
import { devicePhotoCapture } from '../../../../../features/photos/device-photo-capture';
import { pickPdfOnDevice } from '../../../../../services/documents/expo-picked-pdf';
import { openNewDocumentSaveOnDevice } from '../../../../../services/documents/expo-save-new-document';

/** A new document on the device; stable, as its hooks need. */
const liveNewDocument: NewDocumentService = {
  ...devicePhotoCapture,
  openSave: openNewDocumentSaveOnDevice,
  pickPdf: pickPdfOnDevice,
};

/**
 * "Dokument hinzufügen" (`/documents/document/new?propertyId=…`, #476), from the list of documents,
 * or with `roomId` from a room (#479): a photo from the camera or the gallery, or a PDF (#477), then
 * its details. The file is never in the route.
 */
export default function NewDocumentRoute() {
  const { propertyId, roomId } = useLocalSearchParams<{ propertyId: string; roomId?: string }>();
  return <NewDocumentScreen propertyId={propertyId} roomId={roomId} service={liveNewDocument} />;
}
