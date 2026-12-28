/** Why there is no PDF after "PDF auswählen" or "Datei erneut wählen", with what now (#477). */
import { useTranslation } from 'react-i18next';

import { format } from '../../i18n/format';
import { askWithAlert } from '../../services/dialog';
import {
  pdfPickMessage,
  type PdfPickAction,
  type PdfPickProblem,
} from '../../services/documents/pdf-pick-message';
import { announcementOf, MessageBox, type Message } from '../backup/message-box';
import type { PhotoCaptureDevice } from '../photos/use-photo-capture';
import { useAnnouncement } from '../ui/save-failure';
import { useManageStorage } from '../ui/use-manage-storage';

/** Props of `PdfPickFailure`. */
export interface PdfPickFailureProps {
  readonly problem: PdfPickProblem;
  /** Null where another message on the screen has that button already. */
  readonly pickAgain: (() => void) | null;
  readonly openStorageSettings: PhotoCaptureDevice['openStorageSettings'];
}

export function PdfPickFailure({ problem, pickAgain, openStorageSettings }: PdfPickFailureProps) {
  const { t } = useTranslation();
  const manageStorage = useManageStorage(openStorageSettings, askWithAlert);
  const handlers: Readonly<Record<PdfPickAction, (() => void) | null>> = {
    'pick-again': pickAgain,
    'manage-storage': manageStorage,
  };
  const { title, message, actions } = pdfPickMessage(problem, { t, formatNumber: format.number });
  const box: Message = {
    tone: 'error',
    title,
    lines: [message],
    buttons: actions.flatMap(({ action, label }) => {
      const onPress = handlers[action];
      return onPress === null ? [] : [{ key: action, label, onPress }];
    }),
  };
  useAnnouncement(problem, announcementOf(box));
  return <MessageBox message={box} />;
}
