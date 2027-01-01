/**
 * The list of the data folders set aside on the backup screen (#515, ADR-0029 §5, ADR-0055 §4), with date,
 * size and "Löschen", in every state of the screen. A rest of a restore under its first name has no
 * "Löschen": a start repair may still need it. Without any, nothing is shown; if they could not be read, it
 * says so and never that there are none.
 *
 * The note about newer entries replaces a message that does not come again once the app was closed (#488), so
 * it stands next to every folder but an unused backup, always.
 */
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View } from 'react-native';

import {
  stayingCopiesOf,
  type ListedCopies,
} from '../../services/backup/data-folder-deletion-facts';
import type { DataFolderAside, DataFoldersAside } from '../../services/backup/data-folders-aside';
import { ActionButton } from '../ui/action-button';
import { useAnnouncement } from '../ui/save-failure';
import { colors, fontSize, spacing } from '../ui/theme';
import { folderDeletionMessage, folderSizeText, namesOfDataFolders } from './data-folder-texts';
import { announcementOf, MessageBox, type Message } from './message-box';
import type { DataFolderDeletion } from './use-data-folder-deletion';
import type { DeviceList } from './use-device-list';

/** Props of `DataFoldersSection`. */
export interface DataFoldersSectionProps {
  readonly state: DeviceList<DataFoldersAside>;
  /**
   * The other two lists of the screen: the question counts what stays. Null before they were read and while
   * one of them is read again (#719).
   */
  readonly otherCopies: Omit<ListedCopies, 'folders'> | null;
  readonly deletion: DataFolderDeletion;
  /** Whether nothing can be deleted right now. */
  readonly disabled: boolean;
}

export function DataFoldersSection(props: DataFoldersSectionProps) {
  const { state, otherCopies, deletion, disabled } = props;
  const { t } = useTranslation();
  const { result: list } = state;
  const folders = list?.status === 'read' ? list.folders : [];
  const names = namesOfDataFolders(folders, t);
  const unreadable = list?.status === 'unreadable' ? unreadableMessage(state, t) : null;

  // What stays is not known while one of the three lists was not read or is read again.
  const canDelete = state.canRetry && !disabled && otherCopies !== null;

  const askToDelete = (deletableName: string): void => {
    const index = folders.findIndex((folder) => folder.deletableName === deletableName);
    const folder = folders[index];
    if (list === null || otherCopies === null || folder === undefined) return;
    const staying = stayingCopiesOf({ ...otherCopies, folders: list }, deletableName);
    if (staying !== null) {
      deletion.ask({ facts: { ...staying, folder }, name: names[index] ?? '' });
    }
  };
  const deletionResult = folderDeletionMessage(
    deletion.view,
    { list, canRetry: canDelete, askAgain: askToDelete },
    t,
  );
  const isDeleting = deletion.view.kind === 'deleting';
  useAnnouncement(list, announcementOf(unreadable));
  useAnnouncement(deletion.view, announcementOf(deletionResult));

  if (folders.length === 0 && unreadable === null && deletionResult === null && !isDeleting) {
    return null;
  }
  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={styles.heading}>
        {t('backup.folders.title')}
      </Text>
      {isDeleting ? (
        <Text accessibilityLiveRegion="polite">{t('backup.delete.waiting')}</Text>
      ) : null}
      {deletionResult === null ? null : <MessageBox message={deletionResult} />}
      {unreadable === null ? null : <MessageBox message={unreadable} />}
      {folders.length === 0 ? null : <Text>{t('backup.folders.intro')}</Text>}
      {folders.some(({ setAsideAt }) => setAsideAt !== null) ? (
        <Text>{t('backup.folders.dateNote')}</Text>
      ) : null}
      {folders.map((folder, index) => (
        <DataFolderItem
          key={folder.deletableName ?? `rest-${index}`}
          folder={folder}
          name={names[index] ?? ''}
          disabled={!canDelete}
          onDelete={askToDelete}
        />
      ))}
    </View>
  );
}

interface DataFolderItemProps {
  readonly folder: DataFolderAside;
  readonly name: string;
  readonly disabled: boolean;
  readonly onDelete: (deletableName: string) => void;
}

function DataFolderItem({ folder, name, disabled, onDelete }: DataFolderItemProps) {
  const { t } = useTranslation();
  const { content, deletableName } = folder;
  return (
    <View style={styles.entry}>
      <Text style={styles.name}>{name}</Text>
      <Text style={styles.detail}>{folderSizeText(folder, t)}</Text>
      <Text style={styles.detail}>
        {content === 'unused-backup'
          ? t('backup.folders.unusedNote')
          : t('backup.folders.newerEntriesNote')}
      </Text>
      {deletableName === null ? (
        <Text style={styles.detail}>{t('backup.folders.stuckNote')}</Text>
      ) : (
        <ActionButton
          kind="destructive"
          label={t('backup.delete.action')}
          accessibilityLabel={t('backup.delete.label', { name })}
          onPress={() => onDelete(deletableName)}
          disabled={disabled}
        />
      )}
    </View>
  );
}

function unreadableMessage(
  { canRetry, retryFailed, retry }: DeviceList<DataFoldersAside>,
  t: TFunction,
): Message {
  return {
    tone: 'error',
    title: t('backup.folders.unreadable.title'),
    lines: [
      t('backup.folders.unreadable.message'),
      ...(retryFailed ? [t('backup.kept.laterOrSupport')] : []),
    ],
    buttons: [{ key: 'retry', label: t('backup.kept.retry'), onPress: retry, disabled: !canRetry }],
  };
}

const styles = StyleSheet.create({
  section: { gap: spacing.inset },
  heading: { fontSize: fontSize.section, fontWeight: 'bold', color: colors.text },
  entry: { gap: spacing.related },
  name: { fontSize: fontSize.entry, fontWeight: '600', color: colors.text },
  detail: { fontSize: fontSize.detail, color: colors.textSecondary },
});
