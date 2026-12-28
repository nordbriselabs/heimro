/** What a tap on a document's row does, the same in the Documents tab and on detail pages (#475). */
import type { EntityId } from '@nordbrise/home-core';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { useOpenOnce } from '../navigation/use-open-once';
import type { OpenRow } from './record-list';

const DOCUMENT_ROUTE = '/documents/document/[documentId]';
const CREATE_DOCUMENT_ROUTE = '/documents/document/new';

/** Opens the document's page, once for quick taps on one row or on several (#594). */
export function useOpenDocument(): OpenRow {
  return useOpenDocumentOrCreate().openDocument;
}

/**
 * `useOpenDocument` for a list with "+ Dokument" above it. Both share one lock, so quick taps on the
 * button and a row open the first alone.
 */
export function useOpenDocumentOrCreate(): {
  readonly openDocument: OpenRow;
  /** Opens "Dokument hinzufügen" for the home `propertyId`. */
  readonly createDocument: (propertyId: EntityId) => void;
} {
  const { t } = useTranslation();
  const open = useOpenOnce(router.push);
  return {
    openDocument: {
      hint: t('documentsTab.documentHint'),
      onOpen: (documentId) => open({ pathname: DOCUMENT_ROUTE, params: { documentId } }),
    },
    createDocument: (propertyId) =>
      open({ pathname: CREATE_DOCUMENT_ROUTE, params: { propertyId } }),
  };
}
