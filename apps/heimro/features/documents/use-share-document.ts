/**
 * Sharing the file of one document from its page (#478, ADR-0060 §6): the notice before every share,
 * on both platforms, then the system's share dialog with the checked copy.
 */
import { useTranslation } from 'react-i18next';

import type { CancelSignal } from '../../services/backup/backup-service';
import { askWithAlert } from '../../services/dialog';
import type { DocumentCopy } from '../../services/documents/make-document-copy';
import type { FileHandover, Handover } from './use-file-handover';

/** Opens the share dialog for the copy (`shareDocumentCopy`); rejects if it cannot. */
export type ShareCopy = (
  copy: DocumentCopy,
  dialogTitle: string,
  signal: CancelSignal,
) => Promise<void>;

/** The start of the sharing, over the hand-overs of the page. */
export function useShareDocument(shareCopy: ShareCopy, { start }: FileHandover): () => void {
  const { t } = useTranslation();
  const sharing: Handover<'share'> = {
    action: 'share',
    ask: async () => {
      const choice = await askWithAlert<'cancel' | 'share'>({
        title: t('documentShare.notice.title'),
        message: t('documentShare.notice.message'),
        buttons: [
          { choice: 'cancel', label: t('documentShare.notice.cancel'), style: 'cancel' },
          { choice: 'share', label: t('documentShare.notice.confirm'), style: 'default' },
        ],
        dismissChoice: 'cancel',
      });
      return choice === 'share' ? choice : null;
    },
    handOver: async (copy, _consent, signal) => {
      await shareCopy(copy, t('documentShare.dialogTitle'), signal);
      return null;
    },
  };
  return () => start(sharing);
}
