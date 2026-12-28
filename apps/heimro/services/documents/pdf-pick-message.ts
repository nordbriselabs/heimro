/**
 * The message for a PDF that could not be fetched, or that Heimro does not take in (#477, ADR-0060
 * §2): what happened, what was wrong and what now, from the texts of `de.ts` under `pdfPick`
 * (`apps/heimro/CLAUDE.md` → "Error messages"). Decided by the kind of the failure alone, so it can
 * hold no path, name or error text.
 */
import type { TFunction } from 'i18next';

import type { FilePickFailure } from '../files/expo-document-picker';
import type { PdfPick } from './picked-pdf';
import { MAX_PDF_BYTES, type PdfCheckFailure } from './verified-pdf';

/** A pick that ended with something to say. */
export type PdfPickProblem = Extract<PdfPick, { readonly kind: 'failed' | 'refused' }>;

/**
 * A button of the message. `manage-storage` opens the device's storage settings; the screen leaves it
 * out where `storageSettingsOpener()` is null (iOS).
 */
export type PdfPickAction = 'pick-again' | 'manage-storage';

/** What the texts are built with: `t` of `useTranslation()` and `format.number`. */
export interface PdfPickTextDeps {
  readonly t: TFunction;
  readonly formatNumber: (value: number) => string;
}

/** The message of one problem, ready to show. */
export interface PdfPickMessage {
  readonly title: string;
  readonly message: string;
  /** The buttons, in order, each with its label. */
  readonly actions: readonly { readonly action: PdfPickAction; readonly label: string }[];
}

const FETCH_TEXTS = {
  'no-picker': 'pdfPick.noPicker',
  busy: 'pdfPick.busy',
  unreadable: 'pdfPick.unreadable',
  'storage-full': 'pdfPick.storageFull',
  failed: 'pdfPick.failed',
} as const satisfies Record<FilePickFailure, string>;

const CHECK_TEXTS = {
  'not-a-pdf': 'pdfPick.notAPdf',
  incomplete: 'pdfPick.incomplete',
  'too-large': 'pdfPick.tooLarge',
  empty: 'pdfPick.empty',
  'read-failed': 'pdfPick.readFailed',
} as const satisfies Record<PdfCheckFailure['kind'], string>;

/**
 * The largest PDF as the texts name it: 50, the limit in MiB. In decimal megabytes the limit is a
 * little higher, so every file the device shows with at most this many MB is taken in.
 */
export function maxPdfMegabytes(maxBytes: number = MAX_PDF_BYTES): number {
  return Math.floor(maxBytes / (1024 * 1024));
}

/** Maps a problem to its message. */
export function pdfPickMessage(
  problem: PdfPickProblem,
  { t, formatNumber }: PdfPickTextDeps,
): PdfPickMessage {
  const pickAgain = { action: 'pick-again', label: t('pdfPick.action.pickAgain') } as const;
  if (problem.kind === 'refused') {
    const { failure } = problem;
    const maxBytes = failure.kind === 'too-large' ? failure.maxBytes : MAX_PDF_BYTES;
    return {
      title: t('pdfPick.refusedTitle'),
      message: t(CHECK_TEXTS[failure.kind], { megabytes: formatNumber(maxPdfMegabytes(maxBytes)) }),
      actions: [pickAgain],
    };
  }
  const manageStorage = {
    action: 'manage-storage',
    label: t('pdfPick.action.manageStorage'),
  } as const;
  return {
    title: t('pdfPick.notLoadedTitle'),
    message: t(FETCH_TEXTS[problem.failure]),
    actions: problem.failure === 'storage-full' ? [manageStorage, pickAgain] : [pickAgain],
  };
}
