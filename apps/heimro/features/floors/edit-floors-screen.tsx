/**
 * "Geschosse bearbeiten" for the Property the route names (spec F1 point 2, screen "Edit
 * floor/room"): the Floors in their stored order, each with "Nach oben", "Nach unten",
 * "Umbenennen" and "Löschen", and the way to create one. "Löschen" names in a dialog how many
 * Rooms, Walls, … go along to the trash (#37, `features/trash/cascade-delete.ts`). Moving is done
 * with buttons, not by dragging, so a screen reader can do it too; each move is announced. A move
 * stores the whole order at once (`floor-order.ts`). An error says what now
 * (`apps/heimro/CLAUDE.md` → "Error messages"); while what is stored is open, or after a failed
 * rollback, no button on this screen writes.
 */
import type { EntityId, Floor, Property } from '@nordbrise/home-core';
import { router } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AccessibilityInfo, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';

import { format } from '../../i18n/format';
import type { ReadyDataAccess } from '../../services/data-access/data-access';
import {
  repositoryErrorKeys,
  type RepositoryErrorAction,
} from '../../services/data-access/repository-error-message';
import { useOpenOnce } from '../navigation/use-open-once';
import { useReloadOnReturn } from '../navigation/use-reload-on-return';
import type { FindEntity, RouteParam } from '../objects/route-entity';
import { RouteEntityScreen } from '../objects/route-entity-screen';
import { useCascadeDelete } from '../trash/use-cascade-delete';
import { ActionButton } from '../ui/action-button';
import {
  movedFloorOrder,
  readFloors,
  saveFloorOrder,
  type FloorListRead,
  type MoveDirection,
} from './floor-order';

/** Module level, so the screen's lookup runs once per ID, not on every render. */
const findProperty: FindEntity<Property> = (repositories, id) => repositories.property.findById(id);

/** The route of "Geschoss anlegen"; `propertyId` is filled in. */
const CREATE_FLOOR_ROUTE = '/floor/new';

/** The route of "Geschoss umbenennen"; `floorId` is filled in per row. */
const RENAME_FLOOR_ROUTE = '/floor/rename';

/** Props of `EditFloorsScreen`. */
export interface EditFloorsScreenProps {
  /** The route's `propertyId`, as `useLocalSearchParams` hands it over. */
  readonly propertyId: RouteParam;
}

/** The Floors of the Property to sort and rename, or why they cannot be shown. */
export function EditFloorsScreen({ propertyId }: EditFloorsScreenProps) {
  return (
    <RouteEntityScreen
      param={propertyId}
      find={findProperty}
      notFound={{
        title: 'routeEntity.property.notFoundTitle',
        message: 'routeEntity.property.notFound',
      }}
      // The list reads its Floors again on return itself; a failed lookup of the Property here
      // would unmount it and lose the lock after an uncertain or broken save.
      reloadOnReturn={false}
    >
      {(property, access) => <FloorList property={property} access={access} />}
    </RouteEntityScreen>
  );
}

/** A save of an order that failed, with the order, so "Erneut versuchen" stores the same one. */
interface FailedSave {
  readonly error: unknown;
  readonly orderedIds: readonly EntityId[];
}

/** What a failed save leaves: nothing open, a recheck before the next save, or no save at all. */
type SaveLock = 'none' | 'recheck' | 'permanent';

/** A move that landed, for the announcement. */
interface Moved {
  readonly floorName: string;
  readonly position: number;
  readonly count: number;
}

function FloorList({
  property,
  access,
}: {
  readonly property: Property;
  readonly access: ReadyDataAccess;
}) {
  const { t } = useTranslation();
  const { repositories } = access;
  const propertyId = property.id;
  const [list, setList] = useState<FloorListRead>(() => readFloors(repositories, propertyId));
  const [failedSave, setFailedSave] = useState<FailedSave | null>(null);
  const [moved, setMoved] = useState<Moved | null>(null);
  const createFloor = useOpenOnce(() =>
    router.push({ pathname: CREATE_FLOOR_ROUTE, params: { propertyId } }),
  );
  // Set with `failedSave`, at once, so no second tap writes before the next render hides the
  // buttons; read by the stable `reload` too.
  const lock = useRef<SaveLock>('none');

  const showFailedSave = (next: FailedSave | null) => {
    lock.current = next === null ? 'none' : saveLockOf(next.error);
    setFailedSave(next);
  };

  // A read that succeeds shows what is stored, so it lifts a pending recheck; never the lock of a
  // failed rollback, which asks for a restart.
  const reload = useCallback(() => {
    const read = readFloors(repositories, propertyId);
    setList(read);
    // The announced place may no longer hold: a Floor may have been added or renamed meanwhile.
    setMoved(null);
    if (read.kind === 'failed' || lock.current === 'permanent') return;
    lock.current = 'none';
    setFailedSave(null);
  }, [repositories, propertyId]);
  // Back from creating or renaming a Floor, or from another tab: show what was saved there.
  useReloadOnReturn(reload);
  // After a delete, or a failed one whose outcome is open, the list shows what is stored.
  const startDelete = useCascadeDelete({ onDeleted: reload, onReload: reload });
  const deleteFloor = (floor: Floor) => {
    if (lock.current !== 'none') return;
    const root = { entity: 'floor', id: floor.id } as const;
    startDelete({
      kind: 'floor',
      name: floor.name,
      countCascade: () => repositories.trash.countCascade(root),
      moveToTrash: () => repositories.trash.moveToTrash(root),
    });
  };

  const save = (orderedIds: readonly EntityId[], movedFloor: Floor | null) => {
    if (lock.current !== 'none') return;
    const outcome = saveFloorOrder(repositories, { propertyId, orderedIds });
    if (outcome.kind === 'failed') {
      setMoved(null);
      showFailedSave({ error: outcome.error, orderedIds });
      return;
    }
    showFailedSave(null);
    setList({ kind: 'read', floors: outcome.floors });
    const position = outcome.floors.findIndex((floor) => floor.id === movedFloor?.id);
    setMoved(
      movedFloor === null || position < 0
        ? null
        : { floorName: movedFloor.name, position: position + 1, count: outcome.floors.length },
    );
  };

  const move = (floors: readonly Floor[], index: number, direction: MoveDirection) => {
    const orderedIds = movedFloorOrder(floors, index, direction);
    if (orderedIds !== null) save(orderedIds, floors[index] ?? null);
  };

  const movedText =
    moved === null
      ? null
      : t('floorEdit.moved', {
          floor: moved.floorName,
          position: format.number(moved.position),
          total: format.number(moved.count),
        });
  useAnnouncement(moved, movedText);

  if (list.kind === 'failed') return <ReadFailure error={list.error} onRetry={reload} />;

  const writesHidden = failedSave !== null && saveLockOf(failedSave.error) !== 'none';
  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.list}>
      <Text>{t('floorEdit.intro')}</Text>
      {failedSave === null ? null : (
        <SaveFailure
          error={failedSave.error}
          onRetry={() => save(failedSave.orderedIds, null)}
          onReload={reload}
        />
      )}
      {movedText === null ? null : (
        <Text accessibilityLiveRegion="polite" style={styles.moved}>
          {movedText}
        </Text>
      )}
      {list.floors.length === 0 ? <Text>{t('floorEdit.noFloors')}</Text> : null}
      {list.floors.map((floor, index) => (
        <FloorRow
          key={floor.id}
          floor={floor}
          isFirst={index === 0}
          isLast={index === list.floors.length - 1}
          writesHidden={writesHidden}
          onMove={(direction) => move(list.floors, index, direction)}
          onDelete={() => deleteFloor(floor)}
        />
      ))}
      {writesHidden ? null : <ActionButton label={t('floorEdit.create')} onPress={createFloor} />}
    </ScrollView>
  );
}

/**
 * One Floor with its buttons. "Nach oben" on the first and "Nach unten" on the last stay in place
 * but cannot be pressed, so the reader's focus stays on a moved Floor's button.
 */
function FloorRow({
  floor,
  isFirst,
  isLast,
  writesHidden,
  onMove,
  onDelete,
}: {
  readonly floor: Floor;
  readonly isFirst: boolean;
  readonly isLast: boolean;
  readonly writesHidden: boolean;
  readonly onMove: (direction: MoveDirection) => void;
  readonly onDelete: () => void;
}) {
  const { t } = useTranslation();
  const rename = useOpenOnce(() =>
    router.push({ pathname: RENAME_FLOOR_ROUTE, params: { floorId: floor.id } }),
  );
  return (
    <View style={styles.row}>
      <Text accessibilityRole="header" style={styles.floorName}>
        {floor.name}
      </Text>
      {writesHidden ? null : (
        <View style={styles.buttons}>
          <ActionButton
            label={t('floorEdit.moveUp')}
            accessibilityLabel={t('floorEdit.moveUpOf', { floor: floor.name })}
            disabled={isFirst}
            onPress={() => onMove('up')}
          />
          <ActionButton
            label={t('floorEdit.moveDown')}
            accessibilityLabel={t('floorEdit.moveDownOf', { floor: floor.name })}
            disabled={isLast}
            onPress={() => onMove('down')}
          />
          <ActionButton
            label={t('floorEdit.rename')}
            accessibilityLabel={t('floorEdit.renameOf', { floor: floor.name })}
            onPress={rename}
          />
          <ActionButton
            label={t('cascadeDelete.deleteFloor')}
            accessibilityLabel={t('cascadeDelete.deleteFloorOf', { floor: floor.name })}
            onPress={onDelete}
          />
        </View>
      )}
    </View>
  );
}

/**
 * Why storing the order failed and what now. "Erneut versuchen" stores the same order again;
 * "Neu laden" reads what is stored, which the list then shows. For a full storage the message
 * names the fix and the move buttons stay: there is no screen of the storage settings to open yet.
 */
function SaveFailure({
  error,
  onRetry,
  onReload,
}: {
  readonly error: unknown;
  readonly onRetry: () => void;
  readonly onReload: () => void;
}) {
  const { t } = useTranslation();
  const { title, message, action } = repositoryErrorKeys(error);
  const handlers: Readonly<Record<RepositoryErrorAction, (() => void) | null>> = {
    retry: onRetry,
    reload: onReload,
    'manage-storage': null,
  };
  const onPress = action === null ? null : handlers[action.kind];
  return (
    <View accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.failure}>
      <Text accessibilityRole="header" style={styles.failureTitle}>
        {t(title)}
      </Text>
      <Text>{t(message)}</Text>
      {action === null || onPress === null ? null : (
        <ActionButton label={t(action.label)} onPress={onPress} />
      )}
    </View>
  );
}

/** A failed read of the Floors, with "Erneut versuchen" where reading again can help. */
function ReadFailure({
  error,
  onRetry,
}: {
  readonly error: unknown;
  readonly onRetry: () => void;
}) {
  const { t } = useTranslation();
  const { title, message, action } = repositoryErrorKeys(error);
  // A read never fails for lack of storage; should it anyhow, reading again is no fix.
  const canRetry = action !== null && action.kind !== 'manage-storage';
  return (
    <View accessibilityRole="alert" style={styles.failure}>
      <Text accessibilityRole="header" style={styles.failureTitle}>
        {t(title)}
      </Text>
      <Text>{t(message)}</Text>
      {canRetry ? <ActionButton label={t(action.label)} onPress={onRetry} /> : null}
    </View>
  );
}

/**
 * What a failed save leaves: a recheck where the message offers "Neu laden" (the save may have
 * landed, or the list was stale), no save at all where it offers no button (a failed rollback asks
 * for a restart), else nothing – nothing was written and the same move can be tried again.
 */
function saveLockOf(error: unknown): SaveLock {
  const { action } = repositoryErrorKeys(error);
  if (action === null) return 'permanent';
  return action.kind === 'reload' ? 'recheck' : 'none';
}

/**
 * Lets VoiceOver read `announcement` each time `moved` changes. Android reads the text by itself,
 * as a live region; announcing there too would read it twice.
 */
function useAnnouncement(moved: Moved | null, announcement: string | null) {
  useEffect(() => {
    if (announcement === null || Platform.OS !== 'ios') return;
    AccessibilityInfo.announceForAccessibility(announcement);
  }, [moved, announcement]);
}

const styles = StyleSheet.create({
  // The frame of `RouteEntityScreen` centres its content; the list takes the full width.
  scroll: { alignSelf: 'stretch', flex: 1 },
  list: { gap: 20 },
  row: { gap: 8 },
  floorName: { fontSize: 18, fontWeight: '600' },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  moved: { fontWeight: '600' },
  failure: {
    gap: 8,
    padding: 12,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#B3261E',
    backgroundColor: '#FDECEA',
  },
  failureTitle: { fontSize: 18, fontWeight: 'bold' },
});
