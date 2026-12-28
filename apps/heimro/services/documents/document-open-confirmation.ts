/**
 * The user's confirmation that a PDF may go to another app (ADR-0060 §5). On Android opening a PDF is
 * leaving Heimro, and the system may start the other app without a choice, so Heimro asks before
 * every opening. The adapter (`expo-document-viewer.ts`) opens nothing there without the value that
 * only the confirmed notice creates.
 *
 * The value is good for one use and one document. Which values are still good is known here, not in
 * the value, so none can be made up, copied or used twice.
 */
import type { Document } from '@nordbrise/home-core';

import type { AskDialog } from '../dialog';

declare const openConfirmationBrand: unique symbol;

/** The user confirmed the notice for one document. Only `confirmOpeningDocument` creates one. */
export interface DocumentOpenConfirmation {
  readonly [openConfirmationBrand]: true;
}

/** The texts of the notice, ready to show. */
export interface OpenNoticeTexts {
  readonly title: string;
  readonly message: string;
  /** The label of the button that confirms. */
  readonly confirm: string;
  readonly cancel: string;
}

/** The confirmations not used yet, each with the ID of its document. */
const unused = new WeakMap<DocumentOpenConfirmation, Document['id']>();

/**
 * Shows the notice for the document `documentId` and gives a confirmation only if the user pressed
 * its confirming button. Call it for a tap on the page of that document, before each opening, and
 * make the copy only afterwards: whoever cancels leaves no copy behind.
 *
 * @returns `null` if the user cancelled or closed the notice.
 */
export async function confirmOpeningDocument(
  documentId: Document['id'],
  texts: OpenNoticeTexts,
  ask: AskDialog,
): Promise<DocumentOpenConfirmation | null> {
  const choice = await ask<'cancel' | 'open'>({
    title: texts.title,
    message: texts.message,
    buttons: [
      { choice: 'cancel', label: texts.cancel, style: 'cancel' },
      { choice: 'open', label: texts.confirm, style: 'default' },
    ],
    dismissChoice: 'cancel',
  });
  if (choice !== 'open') return null;
  // The only place that creates a `DocumentOpenConfirmation`.
  const confirmation = Object.freeze({}) as DocumentOpenConfirmation;
  unused.set(confirmation, documentId);
  return confirmation;
}

/**
 * Uses `confirmation` up and returns the ID of the document it was given for; `null` for none, a used
 * one and any other value. For the adapter only.
 */
export function takeOpenConfirmation(
  confirmation: DocumentOpenConfirmation | null,
): Document['id'] | null {
  if (confirmation === null) return null;
  const documentId = unused.get(confirmation) ?? null;
  unused.delete(confirmation);
  return documentId;
}
