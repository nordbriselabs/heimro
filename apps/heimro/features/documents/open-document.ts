/** What a tap on a document's row does, the same in the Documents tab and on detail pages (#475). */
import type { EntityId } from '@nordbrise/home-core';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { useOpenOnce } from '../navigation/use-open-once';
import type { OpenRow } from './record-list';

const DOCUMENT_ROUTE = '/documents/document/[documentId]';

/** Opens the document's page, once for quick taps on one row or on several (#594). */
export function useOpenDocument(): OpenRow {
  const { t } = useTranslation();
  const onOpen = useOpenOnce((documentId: EntityId) =>
    router.push({ pathname: DOCUMENT_ROUTE, params: { documentId } }),
  );
  return { hint: t('documentsTab.documentHint'), onOpen };
}
