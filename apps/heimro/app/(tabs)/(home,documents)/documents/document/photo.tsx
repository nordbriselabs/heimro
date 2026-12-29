import { useLocalSearchParams } from 'expo-router';

import { DocumentPhotoScreen } from '../../../../../features/documents/document-photo-screen';
import { liveDocumentPhotoUri } from '../../../../../services/documents/expo-document-photo-uri';

/** The photo of a document in full view (`/documents/document/photo?documentId=…`, #478). */
export default function DocumentPhotoRoute() {
  const { documentId } = useLocalSearchParams<{ documentId: string }>();
  return <DocumentPhotoScreen documentId={documentId} resolveUri={liveDocumentPhotoUri} />;
}
