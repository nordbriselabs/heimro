/**
 * What the backup screen calls a data folder set aside, the questions before it is deleted, and what the
 * screen says afterwards (#515, ADR-0055 §4). It can be the only copy of the data and hold entries newer than
 * the data the app shows, whatever its date says. So nothing is said that is not known, and no text names a
 * folder or calls it damaged.
 */
import type { TFunction } from 'i18next';

import { format } from '../../i18n/format';
import type { DataFolderAside, DataFoldersAside } from '../../services/backup/data-folders-aside';
import type { StayingCopies } from '../../services/backup/data-folder-deletion-facts';
import type { Dialog } from '../../services/dialog';
import { megabytesRoundedUp } from '../../services/storage-megabytes';
import { nothingDeletedMessage } from './deletion-texts';
import type { Message } from './message-box';
import { momentOf } from './moment';
import { numbered, questionOf } from './safety-deletion-texts';
import { sizeText } from './size-text';
import type { DeletionChoice, DeletionView } from './use-confirmed-deletion';
import type { DataFolderDeletionTarget } from './use-data-folder-deletion';

/** The name of each of `folders`, in their order. Those that would be called the same are numbered. */
export function namesOfDataFolders(
  folders: readonly DataFolderAside[],
  t: TFunction,
): readonly string[] {
  return numbered(
    folders.map((folder) => nameOf(folder, t)),
    t,
  );
}

function nameOf({ content, setAsideAt, deletableName }: DataFolderAside, t: TFunction): string {
  if (deletableName === null) return t('backup.folders.name.stuck');
  if (setAsideAt === null) {
    return content === 'unused-backup'
      ? t('backup.folders.name.unusedUnknown')
      : t('backup.folders.name.setAsideUnknown');
  }
  const moment = momentOf(setAsideAt, t);
  return content === 'unused-backup'
    ? t('backup.folders.name.unused', { moment })
    : t('backup.folders.name.setAside', { moment });
}

/** The size of `folder`, only a minimum if a part of it could not be read. */
export function folderSizeText(
  { sizeInBytes, sizeIsMinimum }: DataFolderAside,
  t: TFunction,
): string {
  if (sizeInBytes === null || !sizeIsMinimum) return sizeText(sizeInBytes, t);
  const megabytes = format.number(megabytesRoundedUp(sizeInBytes));
  return t('backup.folders.sizeAtLeast', { megabytes });
}

/** The question before the delete of `target`, with every warning that applies. */
export function folderDeletionQuestion(
  { facts, name }: DataFolderDeletionTarget,
  t: TFunction,
): Dialog<DeletionChoice> {
  const { folder } = facts;
  const isUnused = folder.content === 'unused-backup';
  return questionOf(
    {
      title: isUnused
        ? t('backup.folders.delete.unusedTitle')
        : t('backup.folders.delete.dataTitle'),
      paragraphs: [
        t('backup.delete.confirm.entry', { name, size: folderSizeText(folder, t) }),
        ...(folder.setAsideAt === null ? [] : [t('backup.folders.dateNote')]),
        ...(isUnused ? [] : [t('backup.folders.delete.newerEntries')]),
        t('backup.folders.delete.onlyCopy'),
        ...(facts.isDataOpen ? [] : [t('backup.delete.confirm.dataNotOpen')]),
        ...(facts.leavesNoReadableBackup ? [t('backup.safety.delete.leavesNoReadableBackup')] : []),
        t('backup.delete.confirm.forGood'),
        stayingText(facts, t),
      ],
      deleteLabel: t('backup.delete.action'),
    },
    t,
  );
}

/** The question of its own before the delete of `target` while no data of the app can be seen. */
export function folderWithoutDataQuestion(
  { facts, name }: DataFolderDeletionTarget,
  t: TFunction,
): Dialog<DeletionChoice> {
  return questionOf(
    {
      title: t('backup.folders.delete.withoutData.title'),
      paragraphs: [
        t('backup.delete.confirm.entry', { name, size: folderSizeText(facts.folder, t) }),
        t('backup.folders.delete.withoutData.message'),
        t('backup.delete.confirm.forGood'),
      ],
      deleteLabel: t('backup.folders.delete.withoutData.action'),
    },
    t,
  );
}

/** What stays on the device, and that it can hold what the user deleted for good. */
function stayingText({ others, mayHideCopies }: StayingCopies, t: TFunction): string {
  const { dataFolders, unusedBackups, safetyBackups, manualBackups, furtherCopies } = others;
  const staying = [
    ...(dataFolders > 0 ? [t('backup.folders.delete.dataStay', { count: dataFolders })] : []),
    ...(unusedBackups > 0 ? [t('backup.folders.delete.unusedStay', { count: unusedBackups })] : []),
    ...(safetyBackups > 0 ? [t('backup.safety.delete.safetyStay', { count: safetyBackups })] : []),
    ...(manualBackups > 0 ? [t('backup.safety.delete.manualStay', { count: manualBackups })] : []),
    ...(furtherCopies > 0 ? [t('backup.delete.confirm.copiesStay', { count: furtherCopies })] : []),
    ...(mayHideCopies ? [t('backup.safety.delete.hiddenMayStay')] : []),
  ];
  return [
    ...(staying.length === 0
      ? [t('backup.folders.delete.noneStays')]
      : [...staying, t('backup.folders.delete.mayDiffer')]),
    t('backup.folders.delete.notCounted'),
    t('backup.delete.confirm.holdsDeleted'),
  ].join(' ');
}

/** What `folderDeletionMessage` needs besides the view. */
export interface FolderDeletionMessageInput {
  /** The list as last read. */
  readonly list: DataFoldersAside | null;
  /** False while the list is read again: whether the folder is still there is not known yet. */
  readonly canRetry: boolean;
  /** Asks to delete the folder `deletableName` as the list has it now. */
  readonly askAgain: (deletableName: string) => void;
}

/** How the last delete ended, or null while there is nothing to say. */
export function folderDeletionMessage(
  view: DeletionView<DataFolderDeletionTarget>,
  input: FolderDeletionMessageInput,
  t: TFunction,
): Message | null {
  switch (view.kind) {
    case 'none':
    case 'deleting':
      return null;
    case 'deleted': {
      const { name } = view.facts;
      const line = view.leavesEntries
        ? t('backup.folders.delete.leavesEntries', { name })
        : t('backup.delete.deleted', { name });
      return { tone: 'plain', title: null, lines: [line], buttons: [] };
    }
    case 'failed':
      return failedMessage(view, input, t);
    case 'not-deleted':
      return nothingDeletedMessage(view.reason, t);
  }
}

/** "Erneut versuchen" only once the list was read again and still has the folder. */
function failedMessage(
  { facts: target, again }: Extract<DeletionView<DataFolderDeletionTarget>, { kind: 'failed' }>,
  { list, canRetry, askAgain }: FolderDeletionMessageInput,
  t: TFunction,
): Message {
  const { deletableName } = target.facts.folder;
  const isListed =
    list?.status === 'read' &&
    list.folders.some((folder) => folder.deletableName === deletableName);
  const isGone = canRetry && list?.status === 'read' && !isListed;
  return {
    tone: 'error',
    title: t('backup.delete.failed.title'),
    lines: [
      t('backup.delete.failed.message', { name: target.name }),
      ...(isGone ? [t('backup.safety.delete.notListed')] : []),
      // Never that deleting the app helps: this can be the only copy.
      ...(again && !isGone ? [t('backup.kept.laterOrSupport')] : []),
    ],
    buttons:
      isListed && deletableName !== null
        ? [
            {
              key: 'retry',
              label: t('backup.kept.retry'),
              onPress: () => askAgain(deletableName),
              disabled: !canRetry,
            },
          ]
        : [],
  };
}
