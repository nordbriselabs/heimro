/**
 * A PDF the user picked, from the file dialog to its check (#477; ADR-0060 §2, §7), and how long its
 * copy in the cache is kept. Whoever gets a `PickedPdf` owns that copy and releases it when the
 * document is stored, given up or its screen is gone. Every other end of a pick has already deleted it.
 *
 * The copy is one of the set of `picked-copies.ts`, so neither a backup pick nor a clean-up deletes it
 * while it is kept. It is never read once it was released.
 *
 * Pure over injected dependencies; `expo-picked-pdf.ts` wires the device.
 */
import type { FilePick, FilePickFailure } from '../files/expo-document-picker';
import type { PickedCopy } from '../files/picked-copies';
import type { PdfCheckFailure, PdfCheckResult, VerifiedPdf } from './verified-pdf';

/** A checked PDF with its copy in the cache. In memory only, like the `VerifiedPdf`. */
export interface PickedPdf {
  readonly pdf: VerifiedPdf;
  /**
   * Runs `read`, which reads the copy; the copy is not deleted before that has settled, also if it is
   * released meanwhile. Null, without calling `read`, once it was released.
   */
  whileKept<T>(read: () => Promise<T>): Promise<T> | null;
  /** The copy is not needed any more: deletes it, once nobody reads it. Again does nothing. */
  release(): void;
}

/** How a pick ended. Only `picked` leaves a copy. */
export type PdfPick =
  | { readonly kind: 'picked'; readonly picked: PickedPdf }
  /** The user picked nothing, or left meanwhile: nothing to say. */
  | { readonly kind: 'cancelled' }
  /** The file could not be fetched. */
  | { readonly kind: 'failed'; readonly failure: FilePickFailure }
  /** The file is none the app takes in. */
  | { readonly kind: 'refused'; readonly failure: PdfCheckFailure };

/** What a pick needs. */
export interface PickPdfDeps {
  /** The file dialog, `pickFile`. Never rejects. */
  readonly pickFile: (isWanted: () => boolean) => Promise<FilePick>;
  /** `verifyPickedPdf`. If it throws or rejects all the same, the file counts as `read-failed`. */
  readonly check: (copy: Pick<PickedCopy, 'path'>) => Promise<PdfCheckResult>;
}

/**
 * Lets the user pick a file and checks it. Never rejects.
 *
 * @param isWanted whether the caller still waits for the PDF; asked before the dialog opens and after
 *   every step. Once it says no, the copy is deleted and the pick ends as `cancelled`.
 */
export async function pickPdf(
  isWanted: () => boolean,
  { pickFile, check }: PickPdfDeps,
): Promise<PdfPick> {
  const pick = await pickFile(isWanted);
  if (pick.kind !== 'picked') return pick;
  const { copy } = pick;
  // `pickFile` answered a moment ago, and the user may have left since: then nothing is read.
  if (!isWanted()) {
    copy.release();
    return { kind: 'cancelled' };
  }
  let result: PdfCheckResult;
  try {
    result = await copy.whileReading(async () => check(copy));
  } catch {
    // Also setting the check up can fail, and what it throws can hold a path.
    result = { ok: false, failure: { kind: 'read-failed' } };
  }
  if (result.ok && isWanted()) return { kind: 'picked', picked: keep(copy, result.pdf) };
  copy.release();
  return result.ok || !isWanted()
    ? { kind: 'cancelled' }
    : { kind: 'refused', failure: result.failure };
}

function keep(copy: PickedCopy, pdf: VerifiedPdf): PickedPdf {
  let isReleased = false;
  return {
    pdf,
    // `whileReading` counts the reader before it calls `read`, so no release can come in between.
    whileKept: (read) => (isReleased ? null : copy.whileReading(read)),
    release: () => {
      isReleased = true;
      copy.release();
    },
  };
}
