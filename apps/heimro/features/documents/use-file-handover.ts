/**
 * Handing the file of a document to something outside Heimro from its page (#478, ADR-0060 §5, §6):
 * the question first, then the checked copy, then the hand-over. The opening (`use-open-pdf.ts`) and
 * the sharing (`use-share-document.ts`) share it, because only one may run at a time: each new copy
 * deletes the one before.
 *
 * Whoever cancels leaves no copy behind. Once the user has left the page nothing opens any more, and a
 * copy still waiting for the data lock is not made: a large copy can take seconds, a backup minutes.
 */
import type { Document } from '@nordbrise/home-core';
import { useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';

import type { CancelSignal } from '../../services/backup/backup-service';
import type { DocumentOpenProblem } from '../../services/documents/document-open-message';
import type {
  DocumentCopy,
  DocumentCopyRequest,
  DocumentCopyResult,
  DocumentToCopy,
} from '../../services/documents/make-document-copy';

/** Makes the checked one-time copy (`makeLiveDocumentCopy`). */
export type MakeCopy = (
  document: DocumentToCopy,
  request: DocumentCopyRequest,
) => Promise<DocumentCopyResult>;

/** What the user asked for. */
export type HandoverAction = 'open' | 'share';

/** Where the hand-over stands; `failed` until the next one or until the user closes the message. */
export type HandoverStep =
  | { readonly kind: 'idle' }
  /** `waiting` while another data operation, such as a backup, holds the data lock. */
  | { readonly kind: 'waiting' | 'preparing'; readonly action: HandoverAction }
  | {
      readonly kind: 'failed';
      readonly action: HandoverAction;
      readonly problem: DocumentOpenProblem;
    };

/** One way out of Heimro. `Consent` is what the answer to its question gives. */
export interface Handover<Consent> {
  readonly action: HandoverAction;
  /** Asks the user where the ADR demands it; `null` if they cancelled. */
  readonly ask: () => Promise<Consent | null>;
  /** Hands the copy over; `null` if that worked. A rejection counts as `failed`. */
  readonly handOver: (
    copy: DocumentCopy,
    consent: Consent,
    signal: CancelSignal,
  ) => Promise<DocumentOpenProblem | null>;
}

/** The hand-overs of one page. */
export interface FileHandover {
  readonly step: HandoverStep;
  /** Starts one; ignored while another runs. */
  readonly start: <Consent>(handover: Handover<Consent>) => void;
  /** Closes the message of a failure. */
  readonly dismiss: () => void;
}

const IDLE: HandoverStep = { kind: 'idle' };

/** The hand-overs of the file of `document` as its page uses them. */
export function useFileHandover(document: Document, makeCopy: MakeCopy): FileHandover {
  const [step, setStep] = useState<HandoverStep>(IDLE);
  /** The one that runs, or null. A ref: a second tap can come before a render. */
  const current = useRef<{ aborted: boolean } | null>(null);

  useFocusEffect(
    useCallback(
      () => () => {
        if (current.current !== null) current.current.aborted = true;
        current.current = null;
        setStep(IDLE);
      },
      [],
    ),
  );

  /** Runs one until `signal` is aborted; null if there is nothing to say about how it ended. */
  const run = async <Consent>(
    { action, ask, handOver }: Handover<Consent>,
    signal: CancelSignal,
  ): Promise<DocumentOpenProblem | null> => {
    const consent = await ask();
    if (consent === null || signal.aborted) return null;
    setStep({ kind: 'preparing', action });
    const made = await makeCopy(document, {
      signal,
      onPhase: (phase) => {
        if (!signal.aborted) setStep({ kind: phase === 'waiting' ? phase : 'preparing', action });
      },
    });
    if (signal.aborted) return null;
    if (made.ok) return handOver(made.copy, consent, signal);
    return made.failure.code === 'cancelled' ? null : made.failure;
  };

  const start = async <Consent>(handover: Handover<Consent>): Promise<void> => {
    if (current.current !== null) return;
    const signal = { aborted: false };
    current.current = signal;
    setStep(IDLE);
    // The error is dropped: its text could name a path.
    const problem = await run(handover, signal).catch((): DocumentOpenProblem => ({
      code: 'failed',
    }));
    if (signal.aborted) return;
    current.current = null;
    setStep(problem === null ? IDLE : { kind: 'failed', action: handover.action, problem });
  };

  return {
    step,
    start: (handover) => void start(handover),
    dismiss: () => setStep(IDLE),
  };
}
