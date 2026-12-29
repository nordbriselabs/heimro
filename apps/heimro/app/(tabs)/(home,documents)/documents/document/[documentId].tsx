import { useLocalSearchParams } from 'expo-router';

import {
  DocumentDetailScreen,
  type DocumentDetailDevice,
} from '../../../../../features/documents/document-detail-screen';
import { shareDocumentCopy } from '../../../../../services/backup/expo-share-zip';
import { discardLiveDocumentCopies } from '../../../../../services/documents/expo-document-copies';
import { liveDocumentPhotoUri } from '../../../../../services/documents/expo-document-photo-uri';
import { openPdfCopy } from '../../../../../services/documents/expo-document-viewer';
import { makeLiveDocumentCopy } from '../../../../../services/documents/expo-make-document-copy';
import { storageSettingsOpener } from '../../../../../services/storage-settings';

/** The page on the device; stable, as its hooks need. */
const liveDevice: DocumentDetailDevice = {
  resolvePhotoUri: liveDocumentPhotoUri,
  makeCopy: makeLiveDocumentCopy,
  openCopy: openPdfCopy,
  shareCopy: shareDocumentCopy,
  discardCopies: discardLiveDocumentCopies,
  openStorageSettings: storageSettingsOpener(),
};

/**
 * The page of a document (`/documents/document/<documentId>`, #475), from the list of documents or
 * the page of its contact or device.
 */
export default function DocumentDetailRoute() {
  const { documentId } = useLocalSearchParams<{ documentId: string }>();
  return <DocumentDetailScreen documentId={documentId} device={liveDevice} />;
}
