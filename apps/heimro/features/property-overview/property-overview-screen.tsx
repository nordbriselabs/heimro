/**
 * The property overview, the content of the Home tab (spec "Screens and navigation", F1): the
 * property's name and address with the way to edit them, then each floor as a section with its
 * rooms as tiles. A tile opens the room detail; each section offers to create a room on its floor,
 * also when it has rooms already. Below the floors are the ways to create another floor and to
 * sort and rename them. The camera button (#297) stands below the scrolling part, right above the
 * tab bar, so it is always in reach and never covers a room or a button. Without a property the
 * screen shows the onboarding's form to create one, and right after it the step for the first room,
 * which leads into the camera (#298). Every state that shows no rooms explains why and offers the
 * next step where there is one (`apps/heimro/CLAUDE.md` → "Error messages"). Coming back to the tab
 * reads the overview again.
 */
import type { EntityId, Property, Room } from '@nordbrise/home-core';
import type { ParseKeys } from 'i18next';
import { router } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { useDataAccess } from '../../services/data-access/data-access-context';
import { repositoryErrorKeys } from '../../services/data-access/repository-error-message';
import { RepairFailedNotice } from '../backup/repair-failed-notice';
import { useRepairProblem } from '../backup/repair-problem-context';
import { StartFailedNotice } from '../backup/start-failed-notice';
import {
  CreatePropertyForm,
  EMPTY_CREATE_PROPERTY_DRAFT,
  type CreatePropertyDraft,
} from '../onboarding/create-property-form';
import { FirstRoomStep } from '../onboarding/first-room-step';
import { useOpenOnce } from '../navigation/use-open-once';
import { useReloadOnReturn } from '../navigation/use-reload-on-return';
import { useRequestNewPhoto } from '../photos/new-photo-request';
import { ActionButton } from '../ui/action-button';
import { colors, spacing } from '../ui/theme';
import {
  loadPropertyOverview,
  type FloorSection,
  type PropertyOverviewLoad,
} from './property-overview';

/** The route of "Zuhause bearbeiten"; `propertyId` is filled in. */
const EDIT_PROPERTY_ROUTE = '/property/edit';

/** The route of "Geschoss anlegen"; `propertyId` is filled in. */
const CREATE_FLOOR_ROUTE = '/floor/new';

/** The route of "Geschosse bearbeiten"; `propertyId` is filled in. */
const EDIT_FLOORS_ROUTE = '/floor/edit';

/** The route of the room detail; `roomId` is filled in per tile. */
const ROOM_ROUTE = '/room/[roomId]';

/** The route of "Raum anlegen"; `floorId` is filled in per section. */
const CREATE_ROOM_ROUTE = '/room/new';

/** Test ID of the part that scrolls. */
export const OVERVIEW_SCROLL_TEST_ID = 'property-overview-scroll';

/** Android's minimum touch target, as in `ActionButton`. */
const MIN_TOUCH_TARGET = 48;

/**
 * A key the message view shows: the overview's own texts, a repository error's or safe mode's.
 * Without `createRoomOn`, the only one that takes a value: the view passes none.
 */
type MessageKey = Exclude<
  Extract<
    ParseKeys,
    | `propertyOverview.${string}`
    | `dataAccess.error.${string}`
    | 'routeEntity.dataUnavailableTitle'
    | 'routeEntity.dataUnavailable'
  >,
  'propertyOverview.createRoomOn'
>;

/** What the screen shows: what it read last, and whether the onboarding goes on. */
interface Shown {
  readonly overview: PropertyOverviewLoad;
  /**
   * The property the onboarding's form creates: its first room is the next step. In memory only, so
   * the next start shows the overview.
   */
  readonly onboardedId: EntityId | null;
}

/** Whether the first room is the next step: the property shown is the onboarded one. */
function isFirstRoomNext({ overview, onboardedId }: Shown): boolean {
  return overview.kind === 'ready' && overview.property.id === onboardedId;
}

/**
 * What to show on return to the screen, after reading `read`. A failed read leaves the step for the
 * first room as it is: the message would take its input away. The step ends when its property is no
 * longer the one shown, such as after restoring an older one from the trash: the new room would go
 * to a property the overview does not show.
 */
function shownAfterReturn(previous: Shown, read: PropertyOverviewLoad): Shown {
  const next = { ...previous, overview: read };
  if (!isFirstRoomNext(previous) || isFirstRoomNext(next)) return next;
  return read.kind === 'failed' ? previous : { ...next, onboardedId: null };
}

/** Shows the overview of the property, or why it cannot, with a next step. */
export function PropertyOverviewScreen() {
  const access = useDataAccess();
  const repairProblem = useRepairProblem();
  // `access` never changes here: its provider mounts the screens anew for another one.
  const [shown, setShown] = useState<Shown>(() => ({
    overview: loadPropertyOverview(access),
    onboardedId: null,
  }));
  const { overview } = shown;
  /** Reads again, with the first room of `onboardedId` as the next step; null for no such step. */
  const readWith = (onboardedId: EntityId | null) =>
    setShown({ overview: loadPropertyOverview(access), onboardedId });
  const retry = () => readWith(shown.onboardedId);
  // Back from editing the property or creating a room, or from another tab: show what was saved
  // there.
  const reloadOnReturn = useCallback(() => {
    const read = loadPropertyOverview(access);
    setShown((previous) => shownAfterReturn(previous, read));
  }, [access]);
  useReloadOnReturn(reloadOnReturn);
  const requestNewPhoto = useRequestNewPhoto();
  // The onboarding's inputs and IDs: kept here, as a failed read in between unmounts the form.
  const createPropertyDraft = useRef<CreatePropertyDraft>(EMPTY_CREATE_PROPERTY_DRAFT);

  // Also over data that did load: once a restart is required, nobody should go on working with it.
  if (repairProblem !== null) return <RepairFailedNotice state={repairProblem} />;

  switch (overview.kind) {
    case 'ready':
      if (isFirstRoomNext(shown) && access.kind === 'ready') {
        return (
          <FirstRoomStep
            access={access}
            property={overview.property}
            floors={overview.sections.map(({ floor }) => floor)}
            onCreated={(roomId) => {
              readWith(null);
              requestNewPhoto({ roomId });
            }}
            onSkip={() => readWith(null)}
          />
        );
      }
      return (
        <View style={styles.page}>
          <Overview property={overview.property} sections={overview.sections} />
          <CameraButton onPress={() => requestNewPhoto({ roomId: null })} />
        </View>
      );
    case 'no-property':
      // The onboarding: once the property is saved, reading again goes on with its first room.
      return (
        <CreatePropertyForm
          access={overview.access}
          draft={createPropertyDraft}
          reloadOverview={readWith}
        />
      );
    case 'data-unavailable':
      if (access.kind === 'unavailable' && access.reason === 'data-folder-unexpected') {
        return <StartFailedNotice />;
      }
      return (
        <MessageView
          title="routeEntity.dataUnavailableTitle"
          message="routeEntity.dataUnavailable"
        />
      );
    case 'failed':
      return <ReadFailure error={overview.error} onRetry={retry} />;
  }
}

/** Opens the camera without a given wall; the photo gets its wall after the shot. */
function CameraButton({ onPress }: { readonly onPress: () => void }) {
  const { t } = useTranslation();
  return (
    <View style={styles.camera}>
      <ActionButton label={t('propertyOverview.takePhoto')} onPress={onPress} />
    </View>
  );
}

/** The property's name and its floors; with no floor yet, the way to create the first one. */
function Overview({
  property,
  sections,
}: {
  readonly property: Property;
  readonly sections: readonly FloorSection[];
}) {
  const { t } = useTranslation();
  const params = { propertyId: property.id };
  const createFloor = useOpenOnce(() => router.push({ pathname: CREATE_FLOOR_ROUTE, params }));
  // One lock for every section, so quick taps on two of them open one form, too.
  const createRoom = useOpenOnce((floorId: EntityId) =>
    router.push({ pathname: CREATE_ROOM_ROUTE, params: { floorId } }),
  );
  const editFloors = useOpenOnce(() => router.push({ pathname: EDIT_FLOORS_ROUTE, params }));
  if (sections.length === 0) {
    return (
      <View style={styles.noFloors}>
        <PropertyHeader property={property} />
        <MessageView
          title="propertyOverview.noFloorsTitle"
          message="propertyOverview.noFloors"
          action={{
            label: 'propertyOverview.createFloor',
            onPress: createFloor,
          }}
        />
      </View>
    );
  }
  return (
    <ScrollView
      testID={OVERVIEW_SCROLL_TEST_ID}
      style={styles.scroll}
      contentContainerStyle={styles.overview}
    >
      <PropertyHeader property={property} />
      {sections.map((section) => (
        <View key={section.floor.id} style={styles.section}>
          <Text accessibilityRole="header" style={styles.floorName}>
            {section.floor.name}
          </Text>
          {section.rooms.length === 0 ? (
            <Text style={styles.noRooms}>{t('propertyOverview.noRooms')}</Text>
          ) : (
            <View style={styles.tiles}>
              {section.rooms.map((room) => (
                <RoomTile key={room.id} room={room} />
              ))}
            </View>
          )}
          <ActionButton
            label={t('propertyOverview.createRoom')}
            // Every section has this button: the label for screen readers names the floor.
            accessibilityLabel={t('propertyOverview.createRoomOn', { floor: section.floor.name })}
            onPress={() => createRoom(section.floor.id)}
          />
        </View>
      ))}
      <View style={styles.floorActions}>
        <ActionButton label={t('propertyOverview.createFloor')} onPress={createFloor} />
        <ActionButton label={t('propertyOverview.editFloors')} onPress={editFloors} />
      </View>
    </ScrollView>
  );
}

/**
 * The property's name, its address below when there is one, and the way to change both – so a
 * saved address shows up here, too.
 */
function PropertyHeader({ property }: { readonly property: Property }) {
  const { t } = useTranslation();
  const edit = useOpenOnce(() =>
    router.push({ pathname: EDIT_PROPERTY_ROUTE, params: { propertyId: property.id } }),
  );
  return (
    <View style={styles.header}>
      <View>
        <Text accessibilityRole="header" style={styles.propertyName}>
          {property.name}
        </Text>
        {property.address === null ? null : (
          <Text style={styles.propertyAddress}>{property.address}</Text>
        )}
      </View>
      <ActionButton label={t('propertyOverview.editProperty')} onPress={edit} />
    </View>
  );
}

/** A room as a tile; tapping it opens the room detail. */
function RoomTile({ room }: { readonly room: Room }) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => router.push({ pathname: ROOM_ROUTE, params: { roomId: room.id } })}
      style={({ pressed }) => [styles.tile, pressed ? styles.tilePressed : null]}
    >
      <Text style={styles.tileName}>{room.name}</Text>
    </Pressable>
  );
}

/** The message for an error the repository threw, with a retry where reading again can help. */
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

/** A state without rooms: title, message and an optional button with the next step. */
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
  page: { flex: 1 },
  camera: {
    paddingHorizontal: spacing.pageEdge,
    paddingVertical: spacing.related,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.surfacePressed,
    backgroundColor: colors.background,
  },
  scroll: { flex: 1 },
  overview: { padding: 16, gap: 24 },
  noFloors: { flex: 1, padding: 16 },
  header: { gap: 12 },
  propertyName: { fontSize: 24, fontWeight: 'bold' },
  // Quieter than the name; 7.4:1 on white, as the other secondary texts here.
  propertyAddress: { fontSize: 16, color: '#555555' },
  section: { gap: 12 },
  floorActions: { gap: 12 },
  floorName: { fontSize: 18, fontWeight: '600' },
  noRooms: { color: '#555555' },
  tiles: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  tile: {
    minHeight: 2 * MIN_TOUCH_TARGET,
    // Two tiles per row, the gap between them included, on every phone width.
    width: '47%',
    justifyContent: 'center',
    padding: 12,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#B0B7C3',
    backgroundColor: '#F4F6FA',
  },
  tilePressed: { backgroundColor: '#DDE3EE' },
  tileName: { fontSize: 16, fontWeight: '500', color: '#1A1A1A' },
  message: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24 },
  messageTitle: { fontSize: 20, fontWeight: 'bold', textAlign: 'center' },
  messageText: { textAlign: 'center' },
});
