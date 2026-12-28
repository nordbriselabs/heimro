/** The PDF on the page of its document: the button that opens it, and why it did not open (#478). */
import type { Document } from '@nordbrise/home-core';
import { useTranslation } from 'react-i18next';

import { format } from '../../i18n/format';
import { askWithAlert } from '../../services/dialog';
import {
  documentOpenMessage,
  type DocumentOpenProblem,
} from '../../services/documents/document-open-message';
import { announcementOf, MessageBox, type Message } from '../backup/message-box';
import { PhotoProgress } from '../photos/photo-progress';
import { ActionButton } from '../ui/action-button';
import { useAnnouncement } from '../ui/save-failure';
import { useManageStorage } from '../ui/use-manage-storage';
import { opensInOtherApp, useOpenPdf, type OpenPdfDevice } from './use-open-pdf';

/** What the PDF needs from the device; a stable object. */
export interface DocumentPdfDevice extends OpenPdfDevice {
  /** Opens the storage settings, or null where the platform has none to open. */
  readonly openStorageSettings: (() => Promise<boolean>) | null;
}

/** Props of `DocumentPdf`. */
export interface DocumentPdfProps {
  /** A document whose file is a PDF. */
  readonly document: Document;
  readonly device: DocumentPdfDevice;
}

/** The button stays below a failure: the texts name it as the next step. */
export function DocumentPdf({ document, device }: DocumentPdfProps) {
  const { t } = useTranslation();
  const { step, open } = useOpenPdf(document, device);
  return (
    <>
      {step.kind === 'failed' ? <OpenFailure problem={step.problem} device={device} /> : null}
      {step.kind === 'preparing' ? <PhotoProgress text={t('documentOpen.preparing')} /> : null}
      <ActionButton
        label={t(opensInOtherApp() ? 'documentOpen.openInOtherApp' : 'documentOpen.open')}
        accessibilityLabel={t(
          opensInOtherApp() ? 'documentOpen.openInOtherAppLabel' : 'documentOpen.openLabel',
        )}
        onPress={open}
        disabled={step.kind === 'preparing'}
      />
    </>
  );
}

function OpenFailure({
  problem,
  device: { openStorageSettings },
}: {
  readonly problem: DocumentOpenProblem;
  readonly device: DocumentPdfDevice;
}) {
  const { t } = useTranslation();
  const manageStorage = useManageStorage(openStorageSettings, askWithAlert);
  const { title, message, offersManageStorage } = documentOpenMessage(problem, {
    t,
    formatNumber: format.number,
  });
  const box: Message = {
    tone: 'error',
    title,
    lines: [message],
    buttons:
      offersManageStorage && manageStorage !== null
        ? [
            {
              key: 'manage-storage',
              label: t('documentOpen.manageStorage'),
              onPress: manageStorage,
            },
          ]
        : [],
  };
  useAnnouncement(problem, announcementOf(box));
  return <MessageBox message={box} />;
}
