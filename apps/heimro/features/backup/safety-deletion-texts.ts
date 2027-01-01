/**
 * What the backup screen calls a safety backup, the questions before it is deleted, and what the screen says
 * afterwards (#514, ADR-0055 §4). It can be the only copy of the data from before a restore, so nothing is
 * said that is not known: one that cannot be read is never called damaged.
 */
import type { TFunction } from 'i18next';

import { format } from '../../i18n/format';
import type { UnreadableZip } from '../../services/backup/safety-backup-deletion';
import type { SafetyBackupEntry, SafetyBackupList } from '../../services/backup/safety-backup-list';
import {
  isSameBackup,
  type SafetyDeletionFacts,
} from '../../services/backup/safety-deletion-facts';
import type { Dialog } from '../../services/dialog';
import { nothingDeletedMessage } from './deletion-texts';
import type { Message } from './message-box';
import { momentOf } from './moment';
import { sizeText } from './size-text';
import type { DeletionChoice, DeletionView } from './use-confirmed-deletion';
import type { SafetyDeletionTarget } from './use-safety-deletion';

/** The name of each of `entries`, in their order. Those that would be called the same are numbered. */
export function namesOfSafetyBackups(
  entries: readonly SafetyBackupEntry[],
  t: TFunction,
): readonly string[] {
  return numbered(
    entries.map((entry) => nameOf(entry, t)),
    t,
  );
}

/** `names` in their order; those that are the same get a number, so the user can tell them apart. */
export function numbered(names: readonly string[], t: TFunction): readonly string[] {
  return names.map((name, index) => {
    if (names.filter((other) => other === name).length === 1) return name;
    const number = names.slice(0, index + 1).filter((other) => other === name).length;
    return t('backup.safety.list.numbered', { name, number: format.number(number) });
  });
}

function nameOf({ backup, date }: SafetyBackupEntry, t: TFunction): string {
  if (date === null) {
    return backup === 'safety'
      ? t('backup.safety.list.dateUnknown')
      : t('backup.safety.list.setAsideUnknown');
  }
  const moment = momentOf(date.at, t);
  return date.kind === 'data-from'
    ? t('backup.safety.list.takenAt', { moment })
    : t('backup.safety.list.setAsideAt', { moment });
}

/** What is in it and every warning that applies, for the question and for the proposal before it (#291). */
export function safetyDeletionWarnings(
  { entry, isDataOpen, leavesNoReadableBackup }: SafetyDeletionFacts,
  t: TFunction,
): readonly string[] {
  const { date, canShareAndRestore, fingerprint } = entry;
  return [
    ...(date?.kind === 'set-aside' ? [t('backup.safety.list.setAsideNote')] : []),
    t('backup.safety.delete.content'),
    ...(fingerprint === null ? [t('backup.safety.delete.notReadable')] : []),
    ...(fingerprint !== null && !canShareAndRestore ? [t('backup.safety.list.unusable')] : []),
    ...(isDataOpen ? [] : [t('backup.delete.confirm.dataNotOpen')]),
    ...(leavesNoReadableBackup ? [t('backup.safety.delete.leavesNoReadableBackup')] : []),
  ];
}

/** The question before the delete of `target`, with every warning that applies. */
export function safetyDeletionQuestion(
  { facts, name }: SafetyDeletionTarget,
  t: TFunction,
): Dialog<DeletionChoice> {
  const { entry } = facts;
  return questionOf(
    {
      title: t('backup.safety.delete.title'),
      paragraphs: [
        t('backup.delete.confirm.entry', { name, size: sizeText(entry.sizeInBytes, t) }),
        ...safetyDeletionWarnings(facts, t),
        t('backup.delete.confirm.forGood'),
        ...(entry.canShareAndRestore ? [t('backup.delete.confirm.shareFirst')] : []),
        stayingText(facts, t),
      ],
      deleteLabel: t('backup.delete.action'),
    },
    t,
  );
}

/**
 * The question of its own before a ZIP that cannot be read is deleted: `zip` is all that is known of it, so
 * the app cannot say which backup it is.
 */
export function unreadableZipQuestion(
  { name }: SafetyDeletionTarget,
  { sizeInBytes }: UnreadableZip,
  t: TFunction,
): Dialog<DeletionChoice> {
  return questionOf(
    {
      title: t('backup.safety.delete.unreadable.title'),
      paragraphs: [
        t('backup.delete.confirm.entry', { name, size: sizeText(sizeInBytes, t) }),
        t('backup.safety.delete.unreadable.unknown'),
        t('backup.safety.delete.unreadable.readFirst'),
        t('backup.delete.confirm.forGood'),
      ],
      deleteLabel: t('backup.safety.delete.unreadable.action'),
    },
    t,
  );
}

/** What `questionOf` puts into the dialog. */
export interface QuestionInput {
  readonly title: string;
  readonly paragraphs: readonly string[];
  readonly deleteLabel: string;
}

/** The question before a delete. Closing it without a button deletes nothing. */
export function questionOf(
  { title, paragraphs, deleteLabel }: QuestionInput,
  t: TFunction,
): Dialog<DeletionChoice> {
  return {
    title,
    message: paragraphs.join('\n\n'),
    buttons: [
      { choice: 'cancel', label: t('backup.cancel'), style: 'cancel' },
      { choice: 'delete', label: deleteLabel, style: 'destructive' },
    ],
    dismissChoice: 'cancel',
  };
}

/** What stays on the device, and that it can hold what the user deleted for good. */
function stayingText({ others, mayHideCopies }: SafetyDeletionFacts, t: TFunction): string {
  const { safetyBackups, manualBackups, furtherCopies } = others;
  const staying = [
    ...(safetyBackups > 0 ? [t('backup.safety.delete.safetyStay', { count: safetyBackups })] : []),
    ...(manualBackups > 0 ? [t('backup.safety.delete.manualStay', { count: manualBackups })] : []),
    ...(furtherCopies > 0 ? [t('backup.delete.confirm.copiesStay', { count: furtherCopies })] : []),
    ...(mayHideCopies ? [t('backup.safety.delete.hiddenMayStay')] : []),
  ];
  return [
    ...(staying.length === 0 ? [t('backup.safety.delete.noneStays')] : staying),
    t('backup.safety.delete.notCounted'),
    t('backup.delete.confirm.holdsDeleted'),
  ].join(' ');
}

/** What `safetyDeletionMessage` needs besides the view. */
export interface SafetyDeletionMessageInput {
  /** The list as last read. */
  readonly list: SafetyBackupList | null;
  /** False while the list is read again: whether the entry is still there is not known yet. */
  readonly canRetry: boolean;
  /** Repeats the delete of `target`. */
  readonly repeat: (target: SafetyDeletionTarget) => void;
}

/** How the last delete ended, or null while there is nothing to say. */
export function safetyDeletionMessage(
  view: DeletionView<SafetyDeletionTarget>,
  input: SafetyDeletionMessageInput,
  t: TFunction,
): Message | null {
  switch (view.kind) {
    case 'none':
    case 'deleting':
      return null;
    case 'deleted': {
      const lines = [t('backup.delete.deleted', { name: view.facts.name })];
      return { tone: 'plain', title: null, lines, buttons: [] };
    }
    case 'failed':
      return failedMessage(view, input, t);
    case 'not-deleted':
      return nothingDeletedMessage(view.reason, t);
  }
}

/** "Erneut versuchen" only while the list still has the very entry the user confirmed. */
function failedMessage(
  { facts: target, again }: Extract<DeletionView<SafetyDeletionTarget>, { kind: 'failed' }>,
  { list, canRetry, repeat }: SafetyDeletionMessageInput,
  t: TFunction,
): Message {
  const { entry } = target.facts;
  const listed =
    list?.status === 'read'
      ? list.entries.find(({ backup }) => isSameBackup(backup, entry.backup))
      : undefined;
  const isListed = listed !== undefined && looksTheSame(listed, entry);
  const isGone = canRetry && list?.status === 'read' && listed === undefined;
  const retry = {
    key: 'retry',
    label: t('backup.kept.retry'),
    onPress: () => repeat(target),
    disabled: !canRetry,
  };
  return {
    tone: 'error',
    title: t('backup.delete.failed.title'),
    lines: [
      t('backup.safety.delete.failed', { name: target.name }),
      ...(isGone ? [t('backup.safety.delete.notListed')] : []),
      // Never that deleting the app helps: this can be the only copy.
      ...(again && !isGone ? [t('backup.kept.laterOrSupport')] : []),
    ],
    buttons: isListed ? [retry] : [],
  };
}

/**
 * Whether the list still shows what the user confirmed. Two that cannot be read look the same too: the
 * delete then asks its question of its own again.
 */
function looksTheSame(one: SafetyBackupEntry, other: SafetyBackupEntry): boolean {
  return one.fingerprint === other.fingerprint && one.sizeInBytes === other.sizeInBytes;
}
