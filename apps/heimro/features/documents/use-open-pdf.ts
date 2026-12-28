/**
 * Opening the PDF of a document from its page (#478, ADR-0060 §5): the notice on Android, the checked
 * copy, then the hand-over to the system's viewer. The only file that shows the notice
 * (`__tests__/config/document-viewer-module.test.ts`).
 *
 * On Android the file leaves Heimro, so the user confirms it before every opening; whoever cancels
 * leaves no copy behind. On iOS the copy goes to no other app, and nothing is asked. Once the user has
 * left the page, nothing opens any more: a large copy can take seconds.
 */
import type { Document } from '@nordbrise/home-core';
import { useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform } from 'react-native';

import { askWithAlert } from '../../services/dialog';
import {
  confirmOpeningDocument,
  type DocumentOpenConfirmation,
} from '../../services/documents/document-open-confirmation';
import type { DocumentOpenProblem } from '../../services/documents/document-open-message';
import type { OpenPdfResult } from '../../services/documents/expo-document-viewer';
import type {
  DocumentCopy,
  DocumentCopyResult,
  DocumentToCopy,
} from '../../services/documents/make-document-copy';

/** What opening needs from the device; a stable object. */
export interface OpenPdfDevice {
  /** Makes the checked one-time copy (`makeLiveDocumentCopy`). */
  readonly makeCopy: (document: DocumentToCopy) => Promise<DocumentCopyResult>;
  /** Hands the copy to the viewer (`openPdfCopy`). */
  readonly openCopy: (
    copy: DocumentCopy,
    confirmation: DocumentOpenConfirmation | null,
  ) => Promise<OpenPdfResult>;
}

/** Where the opening stands; `failed` until the next one. */
export type OpenPdfStep =
  | { readonly kind: 'idle' }
  | { readonly kind: 'preparing' }
  | { readonly kind: 'failed'; readonly problem: DocumentOpenProblem };

const IDLE: OpenPdfStep = { kind: 'idle' };

/** Whether the viewer is another app that gets the file, so the user is asked first. */
export const opensInOtherApp = (): boolean => Platform.OS !== 'ios';

/** The opening as the page uses it: where it stands, and the start, which ignores a second tap. */
export function useOpenPdf(
  document: Document,
  { makeCopy, openCopy }: OpenPdfDevice,
): { readonly step: OpenPdfStep; readonly open: () => void } {
  const { t } = useTranslation();
  const [step, setStep] = useState<OpenPdfStep>(IDLE);
  /** The opening that counts; null while none runs. A ref: a second tap can come before a render. */
  const current = useRef<symbol | null>(null);

  useFocusEffect(
    useCallback(
      () => () => {
        current.current = null;
        setStep(IDLE);
      },
      [],
    ),
  );

  /** Runs one opening while `isWanted` says so; null if there is nothing to say about how it ended. */
  const run = async (isWanted: () => boolean): Promise<DocumentOpenProblem | null> => {
    let confirmation: DocumentOpenConfirmation | null = null;
    if (opensInOtherApp()) {
      const texts = {
        title: t('documentOpen.notice.title'),
        message: t('documentOpen.notice.message'),
        confirm: t('documentOpen.notice.confirm'),
        cancel: t('documentOpen.notice.cancel'),
      };
      confirmation = await confirmOpeningDocument(document.id, texts, askWithAlert);
      if (confirmation === null || !isWanted()) return null;
    }
    setStep({ kind: 'preparing' });
    const made = await makeCopy(document);
    if (!isWanted()) return null;
    if (!made.ok) return made.failure;
    const opened = await openCopy(made.copy, confirmation);
    return opened.ok ? null : { code: opened.code };
  };

  const open = async (): Promise<void> => {
    if (current.current !== null) return;
    const own = Symbol('opening');
    current.current = own;
    const isWanted = (): boolean => current.current === own;
    setStep(IDLE);
    // The error is dropped: its text could name a path.
    const problem = await run(isWanted).catch((): DocumentOpenProblem => ({ code: 'failed' }));
    if (!isWanted()) return;
    current.current = null;
    setStep(problem === null ? IDLE : { kind: 'failed', problem });
  };

  return { step, open: () => void open() };
}
