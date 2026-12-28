/** What a tap on a document's row does, the same in the Documents tab and on detail pages (#475). */
import type { TFunction } from 'i18next';
import { router } from 'expo-router';

import type { OpenRow } from './record-list';

const DOCUMENT_ROUTE = '/documents/document/[documentId]';

/** Opens the document's page. */
export function openDocument(t: TFunction): OpenRow {
  return {
    hint: t('documentsTab.documentHint'),
    onOpen: (documentId) => router.push({ pathname: DOCUMENT_ROUTE, params: { documentId } }),
  };
}
