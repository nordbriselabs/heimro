/**
 * The trash screen (#189; spec → Screen "Trash"), reached from the More tab: every trash group as
 * a row, newest first, named by its root with what went along (`trash-list.ts`), and the day it is
 * deleted for good at the earliest (`earliestPurgeText`, ADR-0026 §1; none for an unreadable
 * `deleted_at`). An empty trash shows a calm empty state; a failed read explains itself with a
 * next step, never the error text (`apps/heimro/CLAUDE.md` → "Error messages"). Coming back to the
 * screen reads the trash again.
 *
 * With `purge`, each row offers "Endgültig löschen" (#178): the flow is `confirmAndPurge`'s
 * (`use-purge-group.ts`); after a purge the trash is read again, so the group is gone. When another
 * item blocks the purge and the user opens it, a trashed item's group is shown here, highlighted
 * and scrolled to; an active one opens its own screen (`blocking-target.ts`), or nothing if it has
 * none.
 *
 * Each row offers "Wiederherstellen" (#191): the flow is `confirmAndRestore`'s
 * (`use-restore-group.ts`) over the guarded `TrashRepository.restore`; afterwards the trash is read
 * again, so the group is gone. Assignments the restore cleared are named in a calm note above the
 * list; an active item that blocks the restore opens as for "Endgültig löschen".
 *
 * With `empty`, a trash that is not empty offers "Papierkorb leeren" above its rows (#166): the
 * flow is `confirmAndEmptyTrash`'s (`use-empty-trash.ts`). While it runs, the button is disabled
 * and the progress shows below it; afterwards the trash is read again.
 *
 * Above the content, the calm note of ADR-0026 §4 (#167, `kept-files-note.tsx`): after a purge
 * or "Papierkorb leeren" (#285) that left files on the device, and once per visit for the pending
 * count. If the user left the screen while the trash was emptied, the note waits in that count.
 */
import type { TrashGroupListItem, TrashGroupRoot } from '@nordbrise/home-core';
import { router } from 'expo-router';
import type { ParseKeys } from 'i18next';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ScrollView, StyleSheet, Text, View, type ScrollViewInstance } from 'react-native';

import type { DataAccess } from '../../services/data-access/data-access';
import { useDataAccess } from '../../services/data-access/data-access-context';
import { repositoryErrorKeys } from '../../services/data-access/repository-error-message';
import type { AskDialog } from '../../services/dialog';
import { RepairFailedNotice } from '../backup/repair-failed-notice';
import { useRepairProblem } from '../backup/repair-problem-context';
import { useReloadOnReturn } from '../navigation/use-reload-on-return';
import { ActionButton } from '../ui/action-button';
import { blockingTarget } from './blocking-target';
import { emptyTrashProgressText, type EmptyTrashRequest } from './empty-trash';
import { KeptFilesNote, usePendingKeptFiles, useShowOrDeferKeptFiles } from './kept-files-note';
import { earliestPurgeText, type BlockingItem, type PurgeGroupRequest } from './purge-group';
import { loadTrashList, trashGroupContents, trashGroupTitle } from './trash-list';
import { useEmptyTrash } from './use-empty-trash';
import { usePurgeGroup } from './use-purge-group';
import { useRestoreGroup } from './use-restore-group';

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
   * Deletes a confirmed group for good (`purgeTrashGroupLive` on the device). `readFrom`: the data
   * access the confirmation read the group through, so nothing is deleted in other data (#354).
   * Left out, the rows offer no "Endgültig löschen".
   */
  readonly purge?: (
    confirmed: Parameters<PurgeGroupRequest['purge']>[0],
    readFrom: DataAccess,
  ) => ReturnType<PurgeGroupRequest['purge']>;
  /**
   * Empties the trash under the data lock (`emptyTrashLive` on the device); `readFrom` as for
   * `purge`. Left out, the screen offers no "Papierkorb leeren".
   */
  readonly empty?: (
    confirmed: Parameters<EmptyTrashRequest['empty']>[0],
    readFrom: DataAccess,
    onProgress: Parameters<EmptyTrashRequest['empty']>[1],
  ) => ReturnType<EmptyTrashRequest['empty']>;
  /**
   * The dialogs of "Wiederherstellen", "Endgültig löschen" and "Papierkorb leeren"; the
   * platform's `Alert` unless a test passes its own.
   */
  readonly ask?: AskDialog;
  /**
   * Takes the pending count of files left on the device and resets it
   * (`sessionKeptPurgedFiles.takePending` on the device), for the calm note on each visit (#167).
   * Must be stable. Left out, only "Endgültig löschen" and "Papierkorb leeren" show the note.
   */
  readonly takePendingKeptFiles?: () => number;
  /**
   * Adds the files "Papierkorb leeren" left to the pending count when the user does not see the
   * screen at its end (`sessionKeptPurgedFiles.deferNote` on the device; #285). Left out, that
   * note is dropped.
   */
  readonly deferKeptFilesNote?: (count: number) => void;
}

/** The key of a group, as its row's React key and to find the highlighted row. */
function groupKey(root: TrashGroupRoot): string {
  return `${root.entity}:${root.id}`;
}

/** Shows the trash groups, or why it cannot, with a next step. */
export function TrashScreen({
  purge,
  empty,
  ask,
  takePendingKeptFiles,
  deferKeptFilesNote,
}: TrashScreenProps) {
  const [keptFiles, setKeptFiles] = usePendingKeptFiles(takePendingKeptFiles);
  const showOrDefer = useShowOrDeferKeptFiles(setKeptFiles, deferKeptFilesNote);
  const [restoredNote, setRestoredNote] = useState<string | null>(null);
  return (
    <View style={styles.screen}>
      {keptFiles > 0 ? (
        <View style={styles.noteArea}>
          <KeptFilesNote count={keptFiles} />
        </View>
      ) : null}
      {restoredNote === null ? null : (
        <View style={styles.noteArea}>
          <View style={styles.note} accessibilityLiveRegion="polite">
            <Text style={styles.rowContents}>{restoredNote}</Text>
          </View>
        </View>
      )}
      <TrashContent
        purge={purge}
        empty={empty}
        ask={ask}
        onPurged={setKeptFiles}
        onEmptied={showOrDefer}
        onRestored={setRestoredNote}
      />
    </View>
  );
}

/**
 * The list, the empty state or the read failure; `onPurged` gets the files a purge left,
 * `onEmptied` those "Papierkorb leeren" left and whether another screen opens next, `onRestored`
 * the note of a restore (null for none).
 */
function TrashContent({
  purge,
  empty,
  ask,
  onPurged,
  onEmptied,
  onRestored,
}: Omit<TrashScreenProps, 'takePendingKeptFiles' | 'deferKeptFilesNote'> & {
  readonly onPurged: (keptFiles: number) => void;
  readonly onEmptied: (keptFiles: number, leaving: boolean) => void;
  readonly onRestored: (note: string | null) => void;
}) {
  const { t } = useTranslation();
  const access = useDataAccess();
  const repairProblem = useRepairProblem();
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

  // The group a blocked dialog asked to open in the trash.
  const [focused, setFocused] = useState<string | null>(null);
  const openBlocking = useCallback(
    (item: BlockingItem) => {
      const target = blockingTarget(item);
      if (target === null) return;
      if (target.kind === 'trash-group') {
        setFocused(groupKey(target.root));
        reload();
      } else {
        // On another tab, with its first screen below, so back does not lead past it.
        router.push(target.href, { withAnchor: true });
      }
    },
    [reload],
  );
  const startPurge = usePurgeGroup({ onReload: reload, onPurged, onOpen: openBlocking, ask });
  const emptied = useCallback(
    (keptFiles: number, open: BlockingItem | null) =>
      onEmptied(keptFiles, open !== null && blockingTarget(open)?.kind === 'route'),
    [onEmptied],
  );
  const emptying = useEmptyTrash({
    onReload: reload,
    onEmptied: emptied,
    onOpen: openBlocking,
    ask,
  });
  const startRestore = useRestoreGroup({ onReload: reload, onRestored, onOpen: openBlocking, ask });

  const scroll = useRef<ScrollViewInstance>(null);
  const rowTops = useRef(new Map<string, number>());
  const scrollToRow = useCallback((key: string) => {
    const top = rowTops.current.get(key);
    if (top !== undefined) scroll.current?.scrollTo({ y: top, animated: true });
  }, []);
  useEffect(() => {
    if (focused !== null) scrollToRow(focused);
  }, [focused, scrollToRow]);

  switch (load.kind) {
    case 'ready': {
      if (load.groups.length === 0) {
        return <MessageView title="trash.emptyTitle" message="trash.empty" />;
      }
      const { trash } = access.kind === 'ready' ? access.repositories : { trash: null };
      return (
        <ScrollView ref={scroll} contentContainerStyle={styles.list}>
          {empty === undefined || trash === null ? null : (
            <View style={styles.emptyTrash}>
              <ActionButton
                label={t('trashEmpty.button')}
                disabled={emptying.running}
                onPress={() =>
                  emptying.start({
                    listGroups: () => trash.listGroups(),
                    describeGroup: (root) => trash.describeGroup(root),
                    // `access` as this press saw it, the one `trash` reads through.
                    empty: (confirmed, onProgress) => empty(confirmed, access, onProgress),
                  })
                }
              />
              {emptying.progress === null ? null : (
                <Text accessibilityLiveRegion="polite" style={styles.rowContents}>
                  {emptyTrashProgressText(emptying.progress, t)}
                </Text>
              )}
            </View>
          )}
          {load.groups.map((group) => {
            const key = groupKey(group.root);
            return (
              <TrashGroupRow
                key={key}
                group={group}
                focused={key === focused}
                onLayout={(top) => {
                  rowTops.current.set(key, top);
                  if (key === focused) scrollToRow(key);
                }}
                onPurge={
                  purge === undefined || trash === null
                    ? null
                    : () =>
                        startPurge({
                          root: group.root,
                          describeGroup: (root) => trash.describeGroup(root),
                          purge: (confirmed) => purge(confirmed, access),
                        })
                }
                onRestore={
                  trash === null
                    ? null
                    : () =>
                        startRestore({
                          root: group.root,
                          restore: (root) => trash.restore(root),
                          listGroups: () => trash.listGroups(),
                        })
                }
              />
            );
          })}
        </ScrollView>
      );
    }
    case 'data-unavailable':
      if (repairProblem !== null) return <RepairFailedNotice state={repairProblem} />;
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
 * One trash group: what it is, what went along with it and when it goes for good at the earliest,
 * read by a screen reader as one text, and below it the row's actions (siblings of the text, so a
 * reader reaches each). A row a blocked dialog asked to open is highlighted and marked selected.
 */
function TrashGroupRow({
  group,
  focused,
  onLayout,
  onPurge,
  onRestore,
}: {
  readonly group: TrashGroupListItem;
  readonly focused: boolean;
  readonly onLayout: (top: number) => void;
  readonly onPurge: (() => void) | null;
  readonly onRestore: (() => void) | null;
}) {
  const { t } = useTranslation();
  const title = trashGroupTitle(group, t);
  const contents = trashGroupContents(group, t);
  const earliest = earliestPurgeText(group.deletedAt, t);
  const label = [contents, earliest].reduce<string>(
    (text, part) => (part === null ? text : t('trash.rowLabel', { title: text, contents: part })),
    title,
  );
  return (
    <View
      style={[styles.row, focused ? styles.rowFocused : null]}
      onLayout={(event) => onLayout(event.nativeEvent.layout.y)}
    >
      <View
        accessible
        accessibilityLabel={label}
        accessibilityState={{ selected: focused }}
        style={styles.rowText}
      >
        <Text style={styles.rowTitle}>{title}</Text>
        {contents === null ? null : <Text style={styles.rowContents}>{contents}</Text>}
        {earliest === null ? null : <Text style={styles.rowContents}>{earliest}</Text>}
      </View>
      {onRestore === null && onPurge === null ? null : (
        <View style={styles.actions}>
          {onRestore === null ? null : (
            <ActionButton
              label={t('restoreGroup.button')}
              accessibilityLabel={t('restoreGroup.buttonLabel', { title })}
              onPress={onRestore}
            />
          )}
          {onPurge === null ? null : (
            <ActionButton
              label={t('trashPurge.purgeGroup')}
              accessibilityLabel={t('trashPurge.purgeGroupLabel', { title })}
              onPress={onPurge}
            />
          )}
        </View>
      )}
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
  screen: { flex: 1 },
  noteArea: { paddingHorizontal: 16, paddingTop: 16 },
  // The restore's calm note: as the kept-files note (`kept-files-note.tsx`), no warning colour.
  note: {
    padding: 12,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#B0B7C3',
    backgroundColor: '#F4F6FA',
  },
  list: { padding: 16, gap: 12 },
  row: {
    gap: 8,
    padding: 12,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#B0B7C3',
    backgroundColor: '#F4F6FA',
  },
  // The group a blocked dialog opened: the button's dark blue as a thicker border.
  rowFocused: { borderWidth: 3, borderColor: '#0B5CAD' },
  rowText: { gap: 2 },
  rowTitle: { fontSize: 16, fontWeight: '500', color: '#1A1A1A' },
  // 7.4:1 on white; on the row's #F4F6FA still above 6.8:1, as the room detail's wall rows.
  rowContents: { fontSize: 14, color: '#555555' },
  actions: { gap: 8 },
  emptyTrash: { gap: 8 },
  message: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24 },
  messageTitle: { fontSize: 20, fontWeight: 'bold', textAlign: 'center' },
  messageText: { textAlign: 'center' },
});
