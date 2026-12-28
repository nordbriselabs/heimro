/**
 * Adapter: the file dialog of the system over the local module `document-picker`, the only file that
 * imports the module (ADR-0044 "Picking", ADR-0060 §7;
 * `__tests__/config/document-picker-module.test.ts`). Backups and PDFs share it.
 *
 * Nothing but the copy and fixed codes leaves this file: no URI, name, type, size, native text or
 * `cause`. Importing it loads no native module.
 */
import {
  DocumentPickerError,
  pickDocument,
  type DocumentPickerFailure,
} from '../../modules/document-picker';
import { startCleanupEnded } from '../backup/start-cleanup';
import { livePickedCopies } from './expo-picked-copies';
import type { PickedCopy } from './picked-copies';

/** Why there is no file; see the module. */
export type FilePickFailure = DocumentPickerFailure;

/** How a pick ended. */
export type FilePick =
  /** The caller owns `copy` and has to release it. */
  | { readonly kind: 'picked'; readonly copy: PickedCopy }
  /** The user closed the dialog without a file, or the caller did not want one any more. */
  | { readonly kind: 'cancelled' }
  | { readonly kind: 'failed'; readonly failure: FilePickFailure };

/**
 * Opens the file dialog once the start cleanup has ended or was skipped: its step 1b empties the
 * folder of the copies. Holds no lock while the dialog is open. Never rejects.
 *
 * `isWanted` is asked right before the dialog opens, and again when it has ended: the user may have
 * left the screen. Then nothing opens, a copy that arrives late is deleted at once, and the pick ends
 * as `cancelled`.
 */
export async function pickFile(isWanted: () => boolean): Promise<FilePick> {
  await startCleanupEnded();
  if (!isWanted()) return { kind: 'cancelled' };
  let copy: PickedCopy | null;
  try {
    copy = await livePickedCopies().pick(async () => {
      const result = await pickDocument();
      return result.kind === 'picked' ? result.path : null;
    });
  } catch (error) {
    if (!isWanted()) return { kind: 'cancelled' };
    const failure = error instanceof DocumentPickerError ? error.code : 'failed';
    return { kind: 'failed', failure };
  }
  if (copy === null) return { kind: 'cancelled' };
  if (isWanted()) return { kind: 'picked', copy };
  copy.release();
  return { kind: 'cancelled' };
}
