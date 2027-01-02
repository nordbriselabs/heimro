/**
 * What the backup screen calls the copies from before a restore, the question before they are deleted, and
 * what the screen says afterwards (#735, ADR-0061 §2). They can be all that is left of that data, so nothing is
 * said that is not known, and no text names a file.
 */
import type { TFunction } from 'i18next';

import type { CopiesBeforeRestore } from '../../services/backup/copies-before-restore';
import type { Dialog } from '../../services/dialog';
import { nothingDeletedMessage } from './deletion-texts';
import type { Message } from './message-box';
import { momentOf } from './moment';
import { numbered, questionOf } from './safety-deletion-texts';
import { sizeText } from './size-text';
import type { DeletionChoice, DeletionView, NotDeletedReason } from './use-confirmed-deletion';
import type { ShownCopies } from './use-copies-before-restore-deletion';

/** The name of each of `copies`, in their order. Those that would be called the same are numbered. */
export function namesOfCopies(copies: ShownCopies, t: TFunction): readonly string[] {
  return numbered(
    copies.map(({ takenAt }) =>
      t('backup.copiesBeforeRestore.takenAt', { moment: momentOf(takenAt, t) }),
    ),
    t,
  );
}

/** The question before the delete of all `copies`. It names each one: the user agrees to exactly these. */
export function copiesDeletionQuestion(copies: ShownCopies, t: TFunction): Dialog<DeletionChoice> {
  const names = namesOfCopies(copies, t);
  const entries = copies.map(({ sizeInBytes }, index) =>
    t('backup.delete.confirm.entry', { name: names[index] ?? '', size: sizeText(sizeInBytes, t) }),
  );
  return questionOf(
    {
      title: t('backup.copiesBeforeRestore.delete.question', { count: copies.length }),
      paragraphs: [
        entries.join('\n'),
        t('backup.copiesBeforeRestore.delete.lastCopy'),
        t('backup.delete.confirm.forGood'),
        t('backup.copiesBeforeRestore.delete.others'),
      ],
      deleteLabel: t('backup.delete.action'),
    },
    t,
  );
}

/** What `copiesDeletionMessage` needs besides the view. */
export interface CopiesDeletionMessageInput {
  /** The list as last read. */
  readonly list: CopiesBeforeRestore | null;
  /** False while the list is read again: which copies are still there is not known yet. */
  readonly canRetry: boolean;
  /** Asks to delete the copies the list has now. */
  readonly askAgain: () => void;
  /** Whether a support data file with such copies, written before the delete, is still on the device. */
  readonly inSupportFile: boolean;
}

/** How the last delete ended, or null while there is nothing to say. */
export function copiesDeletionMessage(
  view: DeletionView<ShownCopies>,
  input: CopiesDeletionMessageInput,
  t: TFunction,
): Message | null {
  switch (view.kind) {
    case 'none':
    case 'deleting':
      return null;
    case 'deleted': {
      const line = t('backup.copiesBeforeRestore.delete.deleted', { count: view.facts.length });
      const lines = [line, ...supportFileLines(input, t)];
      return { tone: 'plain', title: null, lines, buttons: [] };
    }
    case 'failed':
      return failedMessage(view.again, input, t);
    case 'not-deleted':
      return notDeletedMessage(view.reason, t);
  }
}

/** That deleted copies are still in the support data file (#748). */
function supportFileLines(
  { inSupportFile }: CopiesDeletionMessageInput,
  t: TFunction,
): readonly string[] {
  return inSupportFile ? [t('backup.copiesBeforeRestore.delete.inSupportFile')] : [];
}

/** The texts of the other lists, but where they speak of one entry. */
function notDeletedMessage(reason: NotDeletedReason, t: TFunction): Message {
  const message = nothingDeletedMessage(reason, t);
  switch (reason) {
    case 'reload':
      return { ...message, lines: [t('backup.copiesBeforeRestore.delete.reload')] };
    case 'not-recognisable':
      return { ...message, lines: [t('backup.copiesBeforeRestore.delete.notRecognisable')] };
    // The button to tap again has another name than in the other lists.
    case 'cancelled':
      return { ...message, lines: [t('backup.copiesBeforeRestore.delete.cancelled')] };
    default:
      return message;
  }
}

/** Some may be gone. What the list shows is said only once it was read again. */
function failedMessage(again: boolean, input: CopiesDeletionMessageInput, t: TFunction): Message {
  const { list, canRetry, askAgain } = input;
  const isListed = list?.status === 'read' && list.copies.length > 0;
  const isGone = canRetry && list?.status === 'read' && !isListed;
  return {
    tone: 'error',
    title: t('backup.delete.failed.title'),
    lines: [
      t('backup.copiesBeforeRestore.delete.failed'),
      ...(canRetry && isListed ? [t('backup.copiesBeforeRestore.delete.stillListed')] : []),
      ...(isGone ? [t('backup.copiesBeforeRestore.delete.notListed')] : []),
      ...supportFileLines(input, t),
      // Never that deleting the app helps: these can be the only copies.
      ...(again && !isGone ? [t('backup.kept.laterOrSupport')] : []),
    ],
    buttons: isListed
      ? [
          {
            key: 'retry',
            label: t('backup.kept.retry'),
            onPress: askAgain,
            disabled: !canRetry,
          },
        ]
      : [],
  };
}
