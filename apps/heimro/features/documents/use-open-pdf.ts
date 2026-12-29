/**
 * Opening the PDF of a document from its page (#478, ADR-0060 §5): the notice on Android, then the
 * system's viewer. The only file that shows the notice
 * (`__tests__/config/document-viewer-module.test.ts`).
 *
 * On Android the file leaves Heimro, so the user confirms it before every opening. On iOS the copy goes
 * to no other app, and nothing is asked.
 */
import type { Document } from '@nordbrise/home-core';
import { useTranslation } from 'react-i18next';
import { Platform } from 'react-native';

import { askWithAlert } from '../../services/dialog';
import {
  confirmOpeningDocument,
  type DocumentOpenConfirmation,
} from '../../services/documents/document-open-confirmation';
import type { OpenPdfResult } from '../../services/documents/expo-document-viewer';
import type { DocumentCopy } from '../../services/documents/make-document-copy';
import type { FileHandover, Handover } from './use-file-handover';

/** Hands the copy to the viewer (`openPdfCopy`). */
export type OpenCopy = (
  copy: DocumentCopy,
  confirmation: DocumentOpenConfirmation | null,
) => Promise<OpenPdfResult>;

/** Whether the viewer is another app that gets the file, so the user is asked first. */
export const opensInOtherApp = (): boolean => Platform.OS !== 'ios';

/** The start of the opening, over the hand-overs of the page. */
export function useOpenPdf(
  document: Document,
  openCopy: OpenCopy,
  { start }: FileHandover,
): () => void {
  const { t } = useTranslation();
  const opening: Handover<{ readonly confirmation: DocumentOpenConfirmation | null }> = {
    action: 'open',
    ask: async () => {
      if (!opensInOtherApp()) return { confirmation: null };
      const texts = {
        title: t('documentOpen.notice.title'),
        message: t('documentOpen.notice.message'),
        confirm: t('documentOpen.notice.confirm'),
        cancel: t('documentOpen.notice.cancel'),
      };
      const confirmation = await confirmOpeningDocument(document.id, texts, askWithAlert);
      return confirmation === null ? null : { confirmation };
    },
    handOver: async (copy, { confirmation }) => {
      const opened = await openCopy(copy, confirmation);
      return opened.ok ? null : { code: opened.code };
    },
  };
  return () => start(opening);
}
