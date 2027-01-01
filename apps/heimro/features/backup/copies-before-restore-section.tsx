/**
 * The copies from before a restore on the backup screen (#735, ADR-0061 §2), each with date and size, and one
 * delete for all of them. Without any, nothing is shown; if they could not be read, it says so and never that
 * there are none. The app's own copies, and those it is not sure about, are never here
 * (`copies-before-restore.ts`).
 */
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View } from 'react-native';

import type { CopiesBeforeRestore } from '../../services/backup/copies-before-restore';
import { ActionButton } from '../ui/action-button';
import { useAnnouncement } from '../ui/save-failure';
import { colors, fontSize, spacing } from '../ui/theme';
import { copiesDeletionMessage, namesOfCopies } from './copies-before-restore-texts';
import { announcementOf, MessageBox, type Message } from './message-box';
import { sizeText } from './size-text';
import type { CopiesBeforeRestoreDeletion } from './use-copies-before-restore-deletion';
import type { DeviceList } from './use-device-list';

/** Props of `CopiesBeforeRestoreSection`. */
export interface CopiesBeforeRestoreSectionProps {
  readonly state: DeviceList<CopiesBeforeRestore>;
  readonly deletion: CopiesBeforeRestoreDeletion;
  /** Whether nothing can be deleted right now. */
  readonly disabled: boolean;
}

export function CopiesBeforeRestoreSection(props: CopiesBeforeRestoreSectionProps) {
  const { state, deletion, disabled } = props;
  const { t } = useTranslation();
  const { result: list } = state;
  const copies = list?.status === 'read' ? list.copies : [];
  const names = namesOfCopies(copies, t);
  const unreadable = list?.status === 'unreadable' ? unreadableMessage(state, t) : null;

  // While the list is read again, the old one can name a copy that is gone.
  const canDelete = state.canRetry && !disabled;
  const askToDelete = (): void => deletion.ask(copies);
  const deletionResult = copiesDeletionMessage(
    deletion.view,
    { list, canRetry: canDelete, askAgain: askToDelete },
    t,
  );
  const isDeleting = deletion.view.kind === 'deleting';
  useAnnouncement(list, announcementOf(unreadable));
  useAnnouncement(deletion.view, announcementOf(deletionResult));

  if (copies.length === 0 && unreadable === null && deletionResult === null && !isDeleting) {
    return null;
  }
  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={styles.heading}>
        {t('backup.copiesBeforeRestore.title')}
      </Text>
      {isDeleting ? (
        <Text accessibilityLiveRegion="polite">{t('backup.delete.waiting')}</Text>
      ) : null}
      {deletionResult === null ? null : <MessageBox message={deletionResult} />}
      {unreadable === null ? null : <MessageBox message={unreadable} />}
      {copies.length === 0 ? null : (
        <>
          <Text>{t('backup.copiesBeforeRestore.intro')}</Text>
          <Text>{t('backup.copiesBeforeRestore.lastCopy')}</Text>
          {copies.map(({ name, sizeInBytes }, index) => (
            <View key={name} style={styles.entry}>
              <Text style={styles.name}>{names[index] ?? ''}</Text>
              <Text style={styles.detail}>{sizeText(sizeInBytes, t)}</Text>
            </View>
          ))}
          <ActionButton
            kind="destructive"
            label={t('backup.copiesBeforeRestore.delete.action', { count: copies.length })}
            accessibilityLabel={t('backup.copiesBeforeRestore.delete.label', {
              count: copies.length,
            })}
            onPress={askToDelete}
            disabled={!canDelete}
          />
        </>
      )}
    </View>
  );
}

function unreadableMessage(
  { canRetry, retryFailed, retry }: DeviceList<CopiesBeforeRestore>,
  t: TFunction,
): Message {
  return {
    tone: 'error',
    title: t('backup.copiesBeforeRestore.unreadable.title'),
    lines: [
      t('backup.copiesBeforeRestore.unreadable.message'),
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
