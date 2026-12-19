/**
 * The trash screen (#189; spec → Screen "Trash"), reached from the More tab: every trash group as
 * a row, newest first, named by its root with what went along (`trash-list.ts`). An empty trash
 * shows a calm empty state; a failed read explains itself with a next step, never the error text
 * (`apps/heimro/CLAUDE.md` → "Error messages"). Coming back to the screen reads the trash again.
 *
 * It shows no "frühestens" date and no actions yet: restoring and "Endgültig löschen" fill each
 * row's place for actions (`renderActions`) in their own issues.
 */
import type { TrashGroupListItem } from '@nordbrise/home-core';
import type { ParseKeys } from 'i18next';
import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { useDataAccess } from '../../services/data-access/data-access-context';
import { repositoryErrorKeys } from '../../services/data-access/repository-error-message';
import { useReloadOnReturn } from '../navigation/use-reload-on-return';
import { ActionButton } from '../ui/action-button';
import { loadTrashList, trashGroupContents, trashGroupTitle } from './trash-list';

/** A key the message view shows: the empty state, a repository error's or safe mode's. */
type MessageKey = Extract<
  ParseKeys,
  | 'trash.emptyTitle'
  | 'trash.empty'
  | `dataAccess.error.${string}`
  | 'routeEntity.dataUnavailableTitle'
  | 'routeEntity.dataUnavailable'
>;

/** Props of `TrashScreen`. */
export interface TrashScreenProps {
  /**
   * The actions of one row (restore, "Endgültig löschen"), rendered below its text; `reload`
   * reads the trash again. Left out, the rows show no actions.
   */
  readonly renderActions?: (group: TrashGroupListItem, reload: () => void) => ReactNode;
}

/** Shows the trash groups, or why it cannot, with a next step. */
export function TrashScreen({ renderActions }: TrashScreenProps) {
  const access = useDataAccess();
  // A retry or a return to the screen bumps `attempt`; being a dependency, it makes the memo read
  // the trash again.
  const [attempt, setAttempt] = useState(0);
  const load = useMemo(
    () => loadTrashList(access),
    // `attempt` is not read inside on purpose: it is only the retry trigger.
    [access, attempt],
  );
  const reload = useCallback(() => setAttempt((previous) => previous + 1), []);
  useReloadOnReturn(reload);

  switch (load.kind) {
    case 'ready':
      return load.groups.length === 0 ? (
        <MessageView title="trash.emptyTitle" message="trash.empty" />
      ) : (
        <ScrollView contentContainerStyle={styles.list}>
          {load.groups.map((group) => (
            <TrashGroupRow
              key={`${group.root.entity}:${group.root.id}`}
              group={group}
              actions={renderActions?.(group, reload) ?? null}
            />
          ))}
        </ScrollView>
      );
    case 'data-unavailable':
      return (
        <MessageView
          title="routeEntity.dataUnavailableTitle"
          message="routeEntity.dataUnavailable"
        />
      );
    case 'failed':
      return <ReadFailure error={load.error} onRetry={reload} />;
  }
}

/**
 * One trash group: what it is and what went along with it, read by a screen reader as one text,
 * and below it the place for the row's actions (siblings of the text, so a reader reaches each).
 */
function TrashGroupRow({
  group,
  actions,
}: {
  readonly group: TrashGroupListItem;
  readonly actions: ReactNode;
}) {
  const { t } = useTranslation();
  const title = trashGroupTitle(group, t);
  const contents = trashGroupContents(group, t);
  return (
    <View style={styles.row}>
      <View
        accessible
        accessibilityLabel={contents === null ? title : t('trash.rowLabel', { title, contents })}
        style={styles.rowText}
      >
        <Text style={styles.rowTitle}>{title}</Text>
        {contents === null ? null : <Text style={styles.rowContents}>{contents}</Text>}
      </View>
      {actions === null ? null : <View style={styles.actions}>{actions}</View>}
    </View>
  );
}

/** The message for an error the repository threw, with its button where reading again can help. */
function ReadFailure({
  error,
  onRetry,
}: {
  readonly error: unknown;
  readonly onRetry: () => void;
}) {
  const { title, message, action } = repositoryErrorKeys(error);
  // A read never fails for lack of storage (only a write maps to `manage-storage`); should it
  // anyhow, reading again is no fix, so the screen offers no button.
  const retry =
    action !== null && action.kind !== 'manage-storage'
      ? { label: action.label, onPress: onRetry }
      : null;
  return <MessageView title={title} message={message} action={retry} />;
}

interface MessageViewProps {
  readonly title: MessageKey;
  readonly message: MessageKey;
  readonly action?: { readonly label: MessageKey; readonly onPress: () => void } | null;
}

/** A state without rows: title, message and an optional button with the next step. */
function MessageView({ title, message, action = null }: MessageViewProps) {
  const { t } = useTranslation();
  return (
    <View style={styles.message}>
      <Text accessibilityRole="header" style={styles.messageTitle}>
        {t(title)}
      </Text>
      <Text style={styles.messageText}>{t(message)}</Text>
      {action === null ? null : <ActionButton label={t(action.label)} onPress={action.onPress} />}
    </View>
  );
}

const styles = StyleSheet.create({
  list: { padding: 16, gap: 12 },
  row: {
    gap: 8,
    padding: 12,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#B0B7C3',
    backgroundColor: '#F4F6FA',
  },
  rowText: { gap: 2 },
  rowTitle: { fontSize: 16, fontWeight: '500', color: '#1A1A1A' },
  // 7.4:1 on white; on the row's #F4F6FA still above 6.8:1, as the room detail's wall rows.
  rowContents: { fontSize: 14, color: '#555555' },
  actions: { gap: 8 },
  message: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24 },
  messageTitle: { fontSize: 20, fontWeight: 'bold', textAlign: 'center' },
  messageText: { textAlign: 'center' },
});
