/**
 * The PDF of a new document (#477): from the file dialog to the form, and from one file to another that
 * is picked in the form. This hook owns the copy in the cache, an unencrypted copy of the document
 * (ADR-0060 §7): `close`, another file and the lost screen release it, so the form only has to say
 * when it is done. A copy that comes later than that is released at once.
 *
 * The file is only in this hook's state, never in a navigation parameter or a store.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import type { PdfPickProblem } from '../../services/documents/pdf-pick-message';
import type { PdfPick, PickedPdf } from '../../services/documents/picked-pdf';

/** Opens the file dialog and checks the file (`pickPdfOnDevice`); never rejects. */
export type PickPdf = (isWanted: () => boolean) => Promise<PdfPick>;

/** Where the pick stands; `failed` and `refused` until the next one. */
export type PdfPickStep = { readonly kind: 'idle' } | { readonly kind: 'picking' } | PdfPickProblem;

/** A picked PDF and where its document goes. */
export interface PdfWithTarget<Target> {
  readonly picked: PickedPdf;
  readonly target: Target;
}

/** The pick as the screen uses it. All functions are stable. */
export interface PickedPdfControl<Target> {
  readonly step: PdfPickStep;
  /** The PDF the form is about, or null while there is none. */
  readonly file: PdfWithTarget<Target> | null;
  /** Opens the file dialog for the first file; does nothing while one is open. */
  readonly start: (target: Target) => void;
  /**
   * Opens the file dialog for a file in place of the current one; does nothing while one is open or
   * there is no file. `replace` hands the new file to the save. If it says no, the current file stays
   * and the new one is released; otherwise the current one is.
   */
  readonly pickAgain: (replace: (next: PickedPdf) => boolean) => void;
  /** The document is stored or given up, or another way was chosen: releases the copy. */
  readonly close: () => void;
}

const IDLE: PdfPickStep = { kind: 'idle' };

/** Call it above everything that reads its page again: a failed read must not drop the file. */
export function usePickedPdf<Target>(pickPdf: PickPdf): PickedPdfControl<Target> {
  const [step, setStep] = useState<PdfPickStep>(IDLE);
  const [file, setFile] = useState<PdfWithTarget<Target> | null>(null);
  /** The pick whose file counts; null while none runs, so a second tap opens no second dialog. */
  const current = useRef<symbol | null>(null);
  /** What `file` shows, for the moments no render comes after. */
  const held = useRef<PdfWithTarget<Target> | null>(null);

  const drop = useCallback(() => {
    current.current = null;
    held.current?.picked.release();
    held.current = null;
  }, []);
  useEffect(() => drop, [drop]);

  const close = useCallback(() => {
    drop();
    setStep(IDLE);
    setFile(null);
  }, [drop]);

  /** Runs one pick; `take` becomes the owner of its file. */
  const pick = useCallback(
    (take: (next: PickedPdf) => void) => {
      if (current.current !== null) return;
      const own = Symbol('pick');
      current.current = own;
      const isWanted = (): boolean => current.current === own;
      setStep({ kind: 'picking' });
      void pickPdf(isWanted).then((result) => {
        // The user can leave between the last question to `isWanted` and here.
        if (!isWanted()) {
          if (result.kind === 'picked') result.picked.release();
          return;
        }
        current.current = null;
        setStep(result.kind === 'failed' || result.kind === 'refused' ? result : IDLE);
        if (result.kind === 'picked') take(result.picked);
      });
    },
    [pickPdf],
  );

  const hold = useCallback((next: PdfWithTarget<Target>) => {
    held.current?.picked.release();
    held.current = next;
    setFile(next);
  }, []);

  const start = useCallback(
    (target: Target) => pick((picked) => hold({ picked, target })),
    [hold, pick],
  );

  const pickAgain = useCallback(
    (replace: (next: PickedPdf) => boolean) => {
      const now = held.current;
      if (now === null) return;
      pick((picked) => {
        if (replace(picked)) hold({ picked, target: now.target });
        else picked.release();
      });
    },
    [hold, pick],
  );

  return { step, file, start, pickAgain, close };
}
