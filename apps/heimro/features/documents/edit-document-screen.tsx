/**
 * "Dokument bearbeiten" for the Document the route names (spec F5, #475). After saving, the screen
 * goes back; if there is no such Document, it says so and leads to the list.
 */
import type { Document } from '@nordbrise/home-core';
import { router } from 'expo-router';

import type { FindEntity, RouteParam } from '../objects/route-entity';
import { RouteEntityScreen } from '../objects/route-entity-screen';
import { DocumentForm } from './document-form';
import { documentFormInput, readStoredInput, recheckDocument, saveDocument } from './save-document';

/** The route of the Documents tab, which holds the list of documents. */
const DOCUMENTS_ROUTE = '/documents';

/** Module level, so the screen's lookup runs once per ID, not on every render. */
const findDocument: FindEntity<Document> = (repositories, id) => repositories.document.findById(id);

/** Props of `EditDocumentScreen`. */
export interface EditDocumentScreenProps {
  /** The route's `documentId`, as `useLocalSearchParams` hands it over. */
  readonly documentId: RouteParam;
}

/** The form with the stored values, or why it cannot be shown. */
export function EditDocumentScreen({ documentId }: EditDocumentScreenProps) {
  return (
    <RouteEntityScreen
      param={documentId}
      find={findDocument}
      notFound={{
        title: 'routeEntity.document.notFoundTitle',
        message: 'routeEntity.document.notFound',
      }}
      wayOut={{ label: 'routeEntity.toDocuments', route: DOCUMENTS_ROUTE }}
      // A form keeps its input and its outcome: no read on return may replace it.
      reloadOnReturn={false}
    >
      {(document, { repositories }) => (
        <DocumentForm
          initial={documentFormInput(document)}
          propertyId={document.propertyId}
          repositories={repositories}
          save={(input) => saveDocument(repositories, document.id, input)}
          recheck={(input) => recheckDocument(repositories, document.id, input)}
          readStored={() => readStoredInput(repositories, document.id)}
          onSaved={() => router.back()}
        />
      )}
    </RouteEntityScreen>
  );
}
