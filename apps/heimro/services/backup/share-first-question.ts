/**
 * A question before something that can cost the user a copy of their data, with sharing a backup as the
 * first offer. Shared by the confirmation of a restore (`restore-confirmation.ts`) and the second question
 * of a running one (`folder-fallback-questions.ts`).
 *
 * Only the button "replace" is a yes. Sharing never is: on Android it resolves as soon as the chooser
 * closes, also without a target, so afterwards the user is asked whether the backup has arrived.
 */
import type { AskDialog, Dialog, DialogButton } from '../dialog';
import { nameOfError, type CancelSignal, type ReportBackup } from './backup-service';

/** The choices of the question. */
type ShareFirstChoice = 'share' | 'cancel' | 'replace';

/** The labels of the buttons, ready to show. */
export interface ShareFirstLabels {
  readonly share: string;
  readonly shareAgain: string;
  readonly cancel: string;
  readonly replace: string;
  /** From the message about a failed share back to the question. */
  readonly back: string;
}

/** A title and its paragraphs, ready to show. */
export interface QuestionText {
  readonly title: string;
  readonly lines: readonly string[];
}

/** The backup the question offers to share. */
export interface ShareOffer {
  /** Opens the share dialog; rejects if that fails. */
  readonly share: () => Promise<void>;
  /** The question once sharing returned. */
  readonly afterShare: QuestionText;
  /** The message for an error of `share`. */
  readonly failed: (error: unknown) => ShareFailureText;
}

/** The message about a failed share. */
export interface ShareFailureText extends QuestionText {
  /** True if sharing again would surely fail the same way: then the message only leads back. */
  readonly isFinal?: boolean;
}

/** What `askShareFirst` needs. */
export interface ShareFirstQuestion {
  readonly ask: AskDialog;
  readonly question: QuestionText;
  readonly labels: ShareFirstLabels;
  /** Null if there is nothing to share: then the button is missing. */
  readonly offer: ShareOffer | null;
  /** Aborted once the answer does not matter any more: no further dialog comes, and it is no yes. */
  readonly signal: CancelSignal;
  /** Receives a failed share, for dev logs: only fixed names, never a path. */
  readonly report: ReportBackup;
}

/**
 * Asks until the user decides. True only for "replace"; closing a dialog is a no.
 *
 * @throws what `ask` throws.
 */
export async function askShareFirst(options: ShareFirstQuestion): Promise<boolean> {
  const { ask, question, labels, offer, signal } = options;
  if (offer === null) {
    const choice = signal.aborted ? 'cancel' : await ask(dialogOf(question, labels, null));
    return choice === 'replace' && !signal.aborted;
  }
  const first = dialogOf(question, labels, labels.share);
  const afterShare = dialogOf(offer.afterShare, labels, labels.shareAgain);
  let dialog = first;
  while (!signal.aborted) {
    const choice = await ask(dialog);
    if (choice !== 'share') return choice === 'replace' && !signal.aborted;
    dialog = (await shareUntilDone(options, offer)) ? afterShare : first;
  }
  return false;
}

/** Shares until sharing returns (true) or the user goes back after a failure (false). */
async function shareUntilDone(
  { ask, labels, signal, report }: ShareFirstQuestion,
  { share, failed }: ShareOffer,
): Promise<boolean> {
  while (!signal.aborted) {
    let failure: ShareFailureText;
    try {
      await share();
      return true;
    } catch (error) {
      report({ name: nameOfError(error), code: 'error', step: 'share-before-restore' });
      failure = failed(error);
    }
    if (signal.aborted) return false;
    const shareAgain: readonly DialogButton<'back' | 'share-again'>[] =
      failure.isFinal === true
        ? []
        : [{ choice: 'share-again', label: labels.shareAgain, style: 'default' }];
    const choice = await ask<'back' | 'share-again'>({
      title: failure.title,
      message: messageOf(failure),
      buttons: [{ choice: 'back', label: labels.back, style: 'cancel' }, ...shareAgain],
      dismissChoice: 'back',
    });
    if (choice === 'back') return false;
  }
  return false;
}

function dialogOf(
  text: QuestionText,
  { cancel, replace }: ShareFirstLabels,
  shareLabel: string | null,
): Dialog<ShareFirstChoice> {
  const share: readonly DialogButton<ShareFirstChoice>[] =
    shareLabel === null ? [] : [{ choice: 'share', label: shareLabel, style: 'default' }];
  return {
    title: text.title,
    message: messageOf(text),
    // Android shows three buttons as neutral, negative, positive: share, cancel, replace.
    buttons: [
      ...share,
      { choice: 'cancel', label: cancel, style: 'cancel' },
      { choice: 'replace', label: replace, style: 'destructive' },
    ],
    dismissChoice: 'cancel',
  };
}

function messageOf({ lines }: QuestionText): string {
  return lines.join('\n\n');
}
