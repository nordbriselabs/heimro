/**
 * The messages for a stored file that could not be opened or shared (#478, ADR-0060 §5 and §6): what
 * happened, what was wrong and what now, from the texts of `de.ts` under `documentOpen.problem` and
 * `documentShare.problem`. Decided by the code of the failure and its numbers alone, so they can hold
 * no path, name or error text.
 */
import type { TFunction } from 'i18next';

import { megabytesRoundedUp } from '../storage-megabytes';
import type { OpenPdfResult } from './expo-document-viewer';
import type { DocumentCopyFailure } from './make-document-copy';
import { maxPdfMegabytes } from './pdf-pick-message';

/**
 * Why the viewer or the share dialog did not start: no copy could be made, or the hand-over failed.
 * A cancelled copy is no problem.
 */
export type DocumentOpenProblem =
  | Exclude<DocumentCopyFailure, { readonly code: 'cancelled' }>
  | { readonly code: Extract<OpenPdfResult, { readonly ok: false }>['code'] };

/** What the texts are built with: `t` of `useTranslation()` and `format.number`. */
export interface DocumentOpenTextDeps {
  readonly t: TFunction;
  readonly formatNumber: (value: number) => string;
}

/** The message of one problem, ready to show. */
export interface DocumentOpenMessage {
  readonly title: string;
  readonly message: string;
  /** Whether "Speicher verwalten" helps; the page leaves it out where nothing can open it (iOS). */
  readonly offersManageStorage: boolean;
  /** Whether "Teilen" is the way out: nothing on the device shows the PDF (ADR-0060 §5). */
  readonly offersShare: boolean;
}

const OPEN_TEXTS = {
  'file-missing': 'documentOpen.problem.fileMissing',
  'content-mismatch': 'documentOpen.problem.contentMismatch',
  'too-large': 'documentOpen.problem.tooLarge',
  'insufficient-storage': 'documentOpen.problem.storageFull',
  'no-viewer': 'documentOpen.problem.noViewer',
  'cannot-preview': 'documentOpen.problem.cannotPreview',
  // Another try can help with all of these. On iOS `failed` also means that a preview is still open.
  'copy-differs': 'documentOpen.problem.failed',
  'io-failed': 'documentOpen.problem.failed',
  'refused-path': 'documentOpen.problem.failed',
  failed: 'documentOpen.problem.failed',
} as const satisfies Record<DocumentOpenProblem['code'], string>;

/** The last three codes come from the viewer, so sharing never ends with them. */
const SHARE_TEXTS = {
  'file-missing': 'documentShare.problem.fileMissing',
  'content-mismatch': 'documentShare.problem.contentMismatch',
  'too-large': 'documentShare.problem.tooLarge',
  'insufficient-storage': 'documentShare.problem.storageFull',
  'copy-differs': 'documentShare.problem.failed',
  'io-failed': 'documentShare.problem.failed',
  failed: 'documentShare.problem.failed',
  'refused-path': 'documentShare.problem.failed',
  'no-viewer': 'documentShare.problem.failed',
  'cannot-preview': 'documentShare.problem.failed',
} as const satisfies Record<DocumentOpenProblem['code'], string>;

/** Maps why a PDF was not opened to its message. */
export function documentOpenMessage(
  problem: DocumentOpenProblem,
  { t, formatNumber }: DocumentOpenTextDeps,
): DocumentOpenMessage {
  return {
    title: t('documentOpen.problem.title'),
    message: t(OPEN_TEXTS[problem.code], { megabytes: formatNumber(megabytesIn(problem)) }),
    offersManageStorage: problem.code === 'insufficient-storage',
    offersShare: problem.code === 'no-viewer' || problem.code === 'cannot-preview',
  };
}

/** Maps why a document, a photo or a PDF, was not shared to its message. */
export function documentShareMessage(
  problem: DocumentOpenProblem,
  { t, formatNumber }: DocumentOpenTextDeps,
): DocumentOpenMessage {
  return {
    title: t('documentShare.problem.title'),
    message: t(SHARE_TEXTS[problem.code], { megabytes: formatNumber(megabytesIn(problem)) }),
    offersManageStorage: problem.code === 'insufficient-storage',
    offersShare: false,
  };
}

/** The number a text names; 0 for the texts that name none. */
function megabytesIn(problem: DocumentOpenProblem): number {
  if (problem.code === 'insufficient-storage') return megabytesRoundedUp(problem.bytesNeeded);
  return problem.code === 'too-large' ? maxPdfMegabytes(problem.maxBytes) : 0;
}
