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
import { router, type Href } from 'expo-router';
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
import { requestNewPhoto } from '../photos/new-photo-request';
import { ActionButton, type ActionButtonKind } from '../ui/action-button';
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

/** Whether the step for the first room shows its form, which needs a floor. */
function isFirstRoomFormOpen(shown: Shown): boolean {
  const { overview } = shown;
  return isFirstRoomNext(shown) && overview.kind === 'ready' && overview.sections.length > 0;
}

/**
 * What to show on return to the screen, after reading `read`. A failed read leaves the open form for
 * the first room as it is: the message would take its input away. Without a floor the step has no
 * input, and it would go on saying so although one may be stored by now (#644): there the message
 * shows, and the step goes on after the retry.
 */
function shownAfterReturn(previous: Shown, read: PropertyOverviewLoad): Shown {
  if (read.kind === 'failed' && isFirstRoomFormOpen(previous)) return previous;
  return shownAfterRead(read, previous.onboardedId);
}

/**
 * What to show after reading `overview`, with the first room of `onboardedId` as the next step. The
 * step ends for good once its property is not the one read, such as after restoring an older one from
 * the trash: the new room would go to a property the overview does not show. A failed read says
 * nothing about that, so the step stays open until the next one (#648).
 */
function shownAfterRead(overview: PropertyOverviewLoad, onboardedId: EntityId | null): Shown {
  const shown = { overview, onboardedId };
  if (overview.kind === 'failed' || isFirstRoomNext(shown)) return shown;
  return { overview, onboardedId: null };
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
    setShown(shownAfterRead(loadPropertyOverview(access), onboardedId));
  const retry = () => readWith(shown.onboardedId);
  // Back from editing the property or creating a room, or from another tab: show what was saved
  // there.
  const reloadOnReturn = useCallback(() => {
    const read = loadPropertyOverview(access);
    setShown((previous) => shownAfterReturn(previous, read));
  }, [access]);
  useReloadOnReturn(reloadOnReturn);
  // One lock for all buttons and tiles, so quick taps on two of them open one page (#640).
  const openOnce = useOpenOnce((open: () => void) => open());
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
              openOnce(() => requestNewPhoto({ roomId }));
            }}
            onSkip={() => readWith(null)}
          />
        );
      }
      return (
        <View style={styles.page}>
          <Overview
            property={overview.property}
            sections={overview.sections}
            openPage={(href) => openOnce(() => router.push(href))}
          />
          <CameraButton onPress={() => openOnce(() => requestNewPhoto({ roomId: null }))} />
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

/** Opens a page on top of the overview, unless a quick tap before opened one already. */
type OpenPage = (href: Href) => void;

/**
 * The property's name and its floors; with no floor yet, the way to create the first one. All of it
 * scrolls, so a large font never pushes a button below the camera button. The buttons are grey:
 * the camera button is the main action here.
 */
function Overview({
  property,
  sections,
  openPage,
}: {
  readonly property: Property;
  readonly sections: readonly FloorSection[];
  readonly openPage: OpenPage;
}) {
  return (
    <ScrollView
      testID={OVERVIEW_SCROLL_TEST_ID}
      style={styles.scroll}
      contentContainerStyle={styles.overview}
    >
      <PropertyHeader property={property} openPage={openPage} />
      <Floors propertyId={property.id} sections={sections} openPage={openPage} />
    </ScrollView>
  );
}

/** Each floor with its rooms and the ways to change the floors, or that there is no floor yet. */
function Floors({
  propertyId,
  sections,
  openPage,
}: {
  readonly propertyId: EntityId;
  readonly sections: readonly FloorSection[];
  readonly openPage: OpenPage;
}) {
  const { t } = useTranslation();
  const params = { propertyId };
  const createFloor = () => openPage({ pathname: CREATE_FLOOR_ROUTE, params });
  if (sections.length === 0) {
    return (
      <MessageView
        title="propertyOverview.noFloorsTitle"
        message="propertyOverview.noFloors"
        action={{
          label: 'propertyOverview.createFloor',
          kind: 'secondary',
          onPress: createFloor,
        }}
      />
    );
  }
  return (
    <>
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
                <RoomTile
                  key={room.id}
                  room={room}
                  onPress={() => openPage({ pathname: ROOM_ROUTE, params: { roomId: room.id } })}
                />
              ))}
            </View>
          )}
          <ActionButton
            kind="secondary"
            label={t('propertyOverview.createRoom')}
            // Every section has this button: the label for screen readers names the floor.
            accessibilityLabel={t('propertyOverview.createRoomOn', { floor: section.floor.name })}
            onPress={() =>
              openPage({ pathname: CREATE_ROOM_ROUTE, params: { floorId: section.floor.id } })
            }
          />
        </View>
      ))}
      <View style={styles.floorActions}>
        <ActionButton
          kind="secondary"
          label={t('propertyOverview.createFloor')}
          onPress={createFloor}
        />
        <ActionButton
          kind="secondary"
          label={t('propertyOverview.editFloors')}
          onPress={() => openPage({ pathname: EDIT_FLOORS_ROUTE, params })}
        />
      </View>
    </>
  );
}

/**
 * The property's name, its address below when there is one, and the way to change both – so a
 * saved address shows up here, too.
 */
function PropertyHeader({
  property,
  openPage,
}: {
  readonly property: Property;
  readonly openPage: OpenPage;
}) {
  const { t } = useTranslation();
  return (
    <View style={styles.header}>
      <View style={styles.headerText}>
        <Text accessibilityRole="header" style={styles.propertyName}>
          {property.name}
        </Text>
        {property.address === null ? null : (
          <Text style={styles.propertyAddress}>{property.address}</Text>
        )}
      </View>
      <ActionButton
        kind="secondary"
        label={t('propertyOverview.editProperty')}
        onPress={() =>
          openPage({ pathname: EDIT_PROPERTY_ROUTE, params: { propertyId: property.id } })
        }
      />
    </View>
  );
}

/** A room as a tile; tapping it opens the room detail. */
function RoomTile({ room, onPress }: { readonly room: Room; readonly onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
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
  readonly action?: {
    readonly label: MessageKey;
    /** `primary` when left out, as in `ActionButton`. */
    readonly kind?: ActionButtonKind;
    readonly onPress: () => void;
  } | null;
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
      {action === null ? null : (
        <ActionButton kind={action.kind} label={t(action.label)} onPress={action.onPress} />
      )}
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
  // At least as high as the screen, so the message without floors stands in the middle of the rest.
  overview: { flexGrow: 1, padding: 16, gap: 24 },
  header: { gap: 12 },
  // "Zuhause bearbeiten" starts 60 below the top (16 + 32 + 12) also when a small font makes the
  // name lower. "Überspringen" of the first room, shown in the same place just before, ends at 56
  // (`first-room-step.tsx`), so a double tap on it does not hit the button. In a larger font the
  // name grows faster than that label.
  headerText: { minHeight: 32 },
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
  // Grows, but never shrinks below its content, which the overview scrolls.
  message: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24 },
  messageTitle: { fontSize: 20, fontWeight: 'bold', textAlign: 'center' },
  messageText: { textAlign: 'center' },
});
