/**
 * The question before a manual backup or a further copy is deleted, and what the screen says afterwards
 * (#513, ADR-0034 §4). It can be the last copy of the data, so every warning that applies is in the
 * question, and nothing is said that is not known.
 */
import type { TFunction } from 'i18next';

import type { DeletionFacts } from '../../services/backup/deletion-facts';
import type { KeptManualBackups } from '../../services/backup/kept-manual-backups';
import type { Dialog } from '../../services/dialog';
import type { Message } from './message-box';
import { momentOf } from './moment';
import { sizeText } from './size-text';
import type { DeletionChoice, DeletionView, NotDeletedReason } from './use-confirmed-deletion';

/** "Backup vom …" or "Kopie vom …", which begins a sentence or stands before "löschen". */
export function nameOfEntry(
  { kind, takenAt }: Pick<DeletionFacts, 'kind' | 'takenAt'>,
  t: TFunction,
): string {
  const moment = momentOf(takenAt, t);
  return kind === 'backup'
    ? t('backup.kept.takenAt', { moment })
    : t('backup.kept.furtherCopies.takenAt', { moment });
}

/** Every warning that applies to the delete, for the question and for the proposal before it (#291). */
export function deletionWarnings(facts: DeletionFacts, t: TFunction): readonly string[] {
  // The last copy of everything is that of each photo too, so only one of the two is said (#698).
  const lastCopyOfFile = facts.mayHoldMissingFiles ? [t('backup.delete.confirm.missingFiles')] : [];
  return [
    ...(facts.isDataOpen ? lastCopyOfFile : [t('backup.delete.confirm.dataNotOpen')]),
    ...(facts.mayBeOtherData ? [t('backup.delete.confirm.otherData')] : []),
    ...(facts.leavesOneWithoutMark ? [t('backup.delete.confirm.leavesOneWithoutMark')] : []),
    ...(facts.leavesNoReadableBackup ? [t('backup.delete.confirm.leavesNoReadableBackup')] : []),
    ...(facts.mayHoldFinishedPartial ? [t('backup.delete.confirm.secondFile')] : []),
  ];
}

/**
 * The question before the delete of the entry of `facts`. `canShare`: the list offers "Teilen" for it. An
 * app may then still read it, also if it was shared before this screen was opened.
 */
export function deletionQuestion(
  facts: DeletionFacts,
  canShare: boolean,
  t: TFunction,
): Dialog<DeletionChoice> {
  const isBackup = facts.kind === 'backup';
  const warnings = deletionWarnings(facts, t);
  // "Teilen" gives only the ZIP (#741).
  const shareFirst = facts.mayHoldFinishedPartial
    ? t('backup.delete.confirm.shareFirstWithoutSecondFile')
    : t('backup.delete.confirm.shareFirst');
  const paragraphs = [
    t('backup.delete.confirm.entry', {
      name: nameOfEntry(facts, t),
      size: sizeText(facts.sizeInBytes, t),
    }),
    ...(isBackup ? [] : [t('backup.delete.confirm.furtherCopy')]),
    ...warnings,
    t('backup.delete.confirm.forGood'),
    ...(canShare && warnings.length > 0 ? [shareFirst] : []),
    ...(canShare ? [t('backup.delete.confirm.waitForArrival')] : []),
    stayingText(facts, t),
  ];
  return {
    title: isBackup
      ? t('backup.delete.confirm.backupTitle')
      : t('backup.delete.confirm.furtherCopyTitle'),
    message: paragraphs.join('\n\n'),
    buttons: [
      { choice: 'cancel', label: t('backup.cancel'), style: 'cancel' },
      { choice: 'delete', label: t('backup.delete.action'), style: 'destructive' },
    ],
    dismissChoice: 'cancel',
  };
}

/** What stays on the device, and that it can hold what the user deleted for good. */
function stayingText({ others, mayHideCopies }: DeletionFacts, t: TFunction): string {
  const { backups, furtherCopies } = others;
  const staying = [
    ...(backups > 0 ? [t('backup.delete.confirm.backupsStay', { count: backups })] : []),
    ...(furtherCopies > 0 ? [t('backup.delete.confirm.copiesStay', { count: furtherCopies })] : []),
    ...(mayHideCopies ? [t('backup.delete.confirm.hiddenMayStay')] : []),
  ];
  return [
    ...(staying.length === 0 ? [t('backup.delete.confirm.noneStays')] : staying),
    t('backup.delete.confirm.notCounted'),
    t('backup.delete.confirm.holdsDeleted'),
  ].join(' ');
}

/** What `deletionMessage` needs besides the view. */
export interface DeletionMessageInput {
  /** The list as last read. */
  readonly kept: KeptManualBackups | null;
  /** False while the list is read again: whether the entry is still there is not known yet. */
  readonly canRetry: boolean;
  /** Whether the data of the app is open. If not, nothing names the deinstallation (ADR-0051 §5). */
  readonly isDataOpen: boolean;
  /** Repeats the delete of `facts`. */
  readonly retry: (facts: DeletionFacts) => void;
}

/** How the last delete ended, or null while there is nothing to say. */
export function deletionMessage(
  view: DeletionView<DeletionFacts>,
  input: DeletionMessageInput,
  t: TFunction,
): Message | null {
  switch (view.kind) {
    case 'none':
    case 'deleting':
      return null;
    case 'deleted': {
      const lines = [
        t('backup.delete.deleted', { name: nameOfEntry(view.facts, t) }),
        ...(view.leavesEntries ? [t('backup.delete.leavesEntries')] : []),
      ];
      return { tone: 'plain', title: null, lines, buttons: [] };
    }
    case 'failed':
      return failedMessage(view, input, t);
    case 'not-deleted':
      return nothingDeletedMessage(view.reason, t);
  }
}

/** That nothing was deleted and why, for every list. */
export function nothingDeletedMessage(reason: NotDeletedReason, t: TFunction): Message {
  return {
    tone: 'error',
    title: t('backup.delete.nothing.title'),
    lines: [nothingDeletedText(reason, t)],
    buttons: [],
  };
}

/** "Erneut versuchen" only for an entry the list still has, as the kind the user confirmed. */
function failedMessage(
  { facts, again }: Extract<DeletionView<DeletionFacts>, { readonly kind: 'failed' }>,
  { kept, canRetry, isDataOpen, retry }: DeletionMessageInput,
  t: TFunction,
): Message {
  const shown = kept?.status === 'read' ? kept.shown : { backups: [], furtherCopies: [] };
  const sameKind = facts.kind === 'backup' ? shown.backups : shown.furtherCopies;
  const isListed = [...shown.backups, ...shown.furtherCopies].includes(facts.takenAt);
  const isGone = canRetry && kept?.status === 'read' && !kept.mayHideCopies && !isListed;
  const lastWay = isDataOpen ? t('backup.delete.lastResort') : t('backup.kept.laterOrSupport');
  return {
    tone: 'error',
    title: t('backup.delete.failed.title'),
    lines: [
      t('backup.delete.failed.message', { name: nameOfEntry(facts, t) }),
      ...(isGone ? [t('backup.delete.failed.notListed')] : []),
      ...(again && isListed ? [lastWay] : []),
    ],
    buttons: sameKind.includes(facts.takenAt)
      ? [
          {
            key: 'retry',
            label: t('backup.kept.retry'),
            onPress: () => retry(facts),
            disabled: !canRetry,
          },
        ]
      : [],
  };
}

function nothingDeletedText(reason: NotDeletedReason, t: TFunction): string {
  switch (reason) {
    case 'reload':
      return t('backup.delete.nothing.reload');
    case 'cancelled':
      return t('backup.delete.nothing.cancelled');
    case 'restart-required':
      return t('backup.delete.nothing.restartRequired');
    case 'check-stuck':
      return t('backup.delete.nothing.checkStuck');
    case 'not-recognisable':
      return t('backup.folders.delete.notRecognisable');
    case 'not-checked':
      return t('backup.folders.delete.notChecked');
  }
}
