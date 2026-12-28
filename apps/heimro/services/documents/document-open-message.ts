/**
 * The message for a stored PDF that could not be opened (#478, ADR-0060 §5 and §6): what happened,
 * what was wrong and what now, from the texts of `de.ts` under `documentOpen.problem`. Decided by the
 * code of the failure and its numbers alone, so it can hold no path, name or error text.
 */
import type { TFunction } from 'i18next';

import { megabytesRoundedUp } from '../storage-megabytes';
import type { OpenPdfResult } from './expo-document-viewer';
import type { DocumentCopyFailure } from './make-document-copy';
import { maxPdfMegabytes } from './pdf-pick-message';

/** Why the viewer did not start: no copy could be made, or the hand-over failed. */
export type DocumentOpenProblem =
  DocumentCopyFailure | { readonly code: Extract<OpenPdfResult, { readonly ok: false }>['code'] };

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
}

const TEXTS = {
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

/** Maps a problem to its message. */
export function documentOpenMessage(
  problem: DocumentOpenProblem,
  { t, formatNumber }: DocumentOpenTextDeps,
): DocumentOpenMessage {
  return {
    title: t('documentOpen.problem.title'),
    message: t(TEXTS[problem.code], { megabytes: formatNumber(megabytesIn(problem)) }),
    offersManageStorage: problem.code === 'insufficient-storage',
  };
}

/** The number a text names; 0 for the texts that name none. */
function megabytesIn(problem: DocumentOpenProblem): number {
  if (problem.code === 'insufficient-storage') return megabytesRoundedUp(problem.bytesNeeded);
  return problem.code === 'too-large' ? maxPdfMegabytes(problem.maxBytes) : 0;
}
