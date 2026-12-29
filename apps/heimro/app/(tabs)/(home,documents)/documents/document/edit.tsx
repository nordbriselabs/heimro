import { useLocalSearchParams } from 'expo-router';

import { EditDocumentScreen } from '../../../../../features/documents/edit-document-screen';

/** "Dokument bearbeiten" (`/documents/document/edit?documentId=…`, #475), from its page. */
export default function EditDocumentRoute() {
  const { documentId } = useLocalSearchParams<{ documentId: string }>();
  return <EditDocumentScreen documentId={documentId} />;
}
