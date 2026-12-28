import { useLocalSearchParams } from 'expo-router';

import { DocumentDetailScreen } from '../../../../features/documents/document-detail-screen';

/**
 * The page of a document (`/documents/document/<documentId>`, #475), from the list of documents or
 * the page of its contact or device.
 */
export default function DocumentDetailRoute() {
  const { documentId } = useLocalSearchParams<{ documentId: string }>();
  return <DocumentDetailScreen documentId={documentId} />;
}
