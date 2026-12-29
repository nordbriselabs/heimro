/**
 * The file on the page of its document (#478): the buttons that open a PDF and share a file of either
 * type, and why that did not work.
 */
import type { Document } from '@nordbrise/home-core';
import { useTranslation } from 'react-i18next';

import { format } from '../../i18n/format';
import { askWithAlert } from '../../services/dialog';
import {
  documentOpenMessage,
  documentShareMessage,
} from '../../services/documents/document-open-message';
import {
  announcementOf,
  MessageBox,
  type Message,
  type MessageButton,
} from '../backup/message-box';
import { PhotoProgress } from '../photos/photo-progress';
import { ActionButton } from '../ui/action-button';
import { useAnnouncement } from '../ui/save-failure';
import { useManageStorage } from '../ui/use-manage-storage';
import { useFileHandover, type HandoverStep, type MakeCopy } from './use-file-handover';
import { opensInOtherApp, useOpenPdf, type OpenCopy } from './use-open-pdf';
import { useShareDocument, type ShareCopy } from './use-share-document';

/** What the file needs from the device; a stable object. */
export interface DocumentFileDevice {
  readonly makeCopy: MakeCopy;
  readonly openCopy: OpenCopy;
  readonly shareCopy: ShareCopy;
  /** Opens the storage settings, or null where the platform has none to open. */
  readonly openStorageSettings: (() => Promise<boolean>) | null;
}

/** Props of `DocumentFile`. */
export interface DocumentFileProps {
  readonly document: Document;
  readonly device: DocumentFileDevice;
}

const PROGRESS_TEXTS = {
  open: { waiting: 'documentOpen.waiting', preparing: 'documentOpen.preparing' },
  share: { waiting: 'documentShare.waiting', preparing: 'documentShare.preparing' },
} as const;

/** The buttons stay below a failure: the texts name them as the next step. */
export function DocumentFile({ document, device }: DocumentFileProps) {
  const { t } = useTranslation();
  const handover = useFileHandover(document, device.makeCopy);
  const open = useOpenPdf(document, device.openCopy, handover);
  const share = useShareDocument(device.shareCopy, handover);
  const { step, dismiss } = handover;
  const isBusy = step.kind === 'waiting' || step.kind === 'preparing';
  return (
    <>
      {step.kind === 'failed' ? (
        <HandoverFailure
          step={step}
          openStorageSettings={device.openStorageSettings}
          share={share}
          dismiss={dismiss}
        />
      ) : null}
      {isBusy ? <PhotoProgress text={t(PROGRESS_TEXTS[step.action][step.kind])} /> : null}
      {document.fileType === 'pdf' ? (
        <ActionButton
          label={t(opensInOtherApp() ? 'documentOpen.openInOtherApp' : 'documentOpen.open')}
          accessibilityLabel={t(
            opensInOtherApp() ? 'documentOpen.openInOtherAppLabel' : 'documentOpen.openLabel',
          )}
          onPress={open}
          disabled={isBusy}
        />
      ) : null}
      <ActionButton
        label={t('documentShare.share')}
        accessibilityLabel={t('documentShare.shareLabel')}
        onPress={share}
        disabled={isBusy}
      />
    </>
  );
}

function HandoverFailure({
  step: { action, problem },
  openStorageSettings,
  share,
  dismiss,
}: {
  readonly step: Extract<HandoverStep, { readonly kind: 'failed' }>;
  readonly openStorageSettings: DocumentFileDevice['openStorageSettings'];
  readonly share: () => void;
  readonly dismiss: () => void;
}) {
  const { t } = useTranslation();
  const manageStorage = useManageStorage(openStorageSettings, askWithAlert);
  const messageOf = action === 'open' ? documentOpenMessage : documentShareMessage;
  const { title, message, offersManageStorage, offersShare } = messageOf(problem, {
    t,
    formatNumber: format.number,
  });
  const buttons: MessageButton[] = [];
  if (offersManageStorage && manageStorage !== null) {
    buttons.push({
      key: 'manage-storage',
      label: t('documentOpen.manageStorage'),
      onPress: manageStorage,
    });
  }
  if (offersShare) {
    buttons.push(
      { key: 'share', label: t('documentShare.share'), onPress: share },
      { key: 'close', label: t('documentOpen.closeMessage'), onPress: dismiss },
    );
  }
  const box: Message = { tone: 'error', title, lines: [message], buttons };
  useAnnouncement(problem, announcementOf(box));
  return <MessageBox message={box} />;
}
