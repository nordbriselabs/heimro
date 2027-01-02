/**
 * The onboarding's step "Erster Raum" (#298), shown by the overview right after "Zuhause anlegen":
 * a suggestion with one tap or a name of one's own, on a chosen Floor; then the camera opens. A
 * Property without Floors gets one first. Skipping leads to the overview. Nothing of the step is
 * stored but the Room itself, so the next start shows the overview.
 */
import type { EntityId, Floor, Property } from '@nordbrise/home-core';
import { router } from 'expo-router';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { format } from '../../i18n/format';
import type { ReadyDataAccess } from '../../services/data-access/data-access';
import { useOpenOnce } from '../navigation/use-open-once';
import { RoomNameForm } from '../rooms/room-name-form';
import { roomNameIssueText } from '../rooms/room-name-issue';
import { ROOM_NAME_SUGGESTIONS } from '../rooms/room-name-suggestions';
import { createRoomOnFloor, recheckCreatedRoom } from '../rooms/save-room';
import { ActionButton } from '../ui/action-button';
import { formStyles } from '../ui/form-text-field';
import { OptionChoice } from '../ui/option-choice';
import { colors, fontSize, spacing } from '../ui/theme';

/** The route of "Geschoss anlegen"; `propertyId` is filled in. */
const CREATE_FLOOR_ROUTE = '/floor/new';

/** Props of `FirstRoomStep`. */
export interface FirstRoomStepProps {
  readonly access: ReadyDataAccess;
  readonly property: Property;
  /** The Property's Floors in their stored order; empty for the template without Floors. */
  readonly floors: readonly Floor[];
  /** Called once: the Room `roomId` is stored. */
  readonly onCreated: (roomId: EntityId) => void;
  /** Goes on without a Room, to the overview. */
  readonly onSkip: () => void;
}

export function FirstRoomStep({ access, property, floors, onCreated, onSkip }: FirstRoomStepProps) {
  const { t } = useTranslation();
  const [lowestFloor] = floors;
  // The lowest one of a house is its basement, so the ground floor comes first where there is one.
  const groundFloor = floors.find(({ name }) => name === t('onboarding.floorName.groundFloor'));
  const startFloor = groundFloor ?? lowestFloor;
  return (
    <View style={styles.page}>
      <View style={styles.skip}>
        <ActionButton kind="secondary" label={t('firstRoom.skip')} onPress={onSkip} />
      </View>
      <Text accessibilityRole="header" style={styles.title}>
        {t('firstRoom.title')}
      </Text>
      {startFloor === undefined ? (
        <NoFloor propertyId={property.id} />
      ) : (
        <FirstRoomForm
          access={access}
          floors={floors}
          startFloor={startFloor}
          onCreated={onCreated}
          onGone={onSkip}
        />
      )}
    </View>
  );
}

/** A Room needs a Floor: leads to "Geschoss anlegen", which comes back to this step. */
function NoFloor({ propertyId }: { readonly propertyId: EntityId }) {
  const { t } = useTranslation();
  const createFloor = useOpenOnce(() =>
    router.push({ pathname: CREATE_FLOOR_ROUTE, params: { propertyId } }),
  );
  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.noFloor}>
      <Text>{t('firstRoom.noFloor')}</Text>
      <ActionButton label={t('firstRoom.createFloor')} onPress={createFloor} />
    </ScrollView>
  );
}

interface FirstRoomFormProps {
  readonly access: ReadyDataAccess;
  readonly floors: readonly Floor[];
  /** The Floor that is chosen at first, and again when the chosen one is gone. */
  readonly startFloor: Floor;
  readonly onCreated: (roomId: EntityId) => void;
  /** The chosen Floor is gone, and the Room is not stored. */
  readonly onGone: () => void;
}

function FirstRoomForm({ access, floors, startFloor, onCreated, onGone }: FirstRoomFormProps) {
  const { t } = useTranslation();
  // Created once and kept for every retry, so a try that landed although it reported an error
  // cannot create a second Room (`save-room.ts`).
  const [roomId] = useState(() => access.newId());
  const [floorId, setFloorId] = useState(startFloor.id);
  // The overview reads the Floors again on return from another tab, so the chosen one can be gone.
  const floor = floors.find(({ id }) => id === floorId) ?? startFloor;
  const isStored = useRef(false);
  const target = { roomId, floorId: floor.id };
  return (
    <RoomNameForm
      intro={t('firstRoom.intro', { floor: floor.name })}
      choice={(isLocked) =>
        floors.length === 1 ? null : (
          <View style={formStyles.field}>
            <Text style={formStyles.label}>{t('firstRoom.floorLabel')}</Text>
            <OptionChoice
              label={t('firstRoom.floorLabel')}
              options={floors.map(({ id, name }) => ({ value: id, name }))}
              chosen={floor.id}
              onChoose={setFloorId}
              disabled={isLocked}
            />
          </View>
        )
      }
      initialName=""
      nameLabel="roomCreate.nameLabel"
      saveLabel="roomCreate.save"
      notSavedKey="roomName.notCreated"
      suggestions={{
        names: ROOM_NAME_SUGGESTIONS.map((key) => t(key)),
        hint: t('roomCreate.suggestionHint'),
      }}
      nameIssueText={(issue) => roomNameIssueText(issue, { t, formatNumber: format.number })}
      save={(name) => {
        const outcome = createRoomOnFloor(access.repositories, { ...target, name });
        isStored.current = outcome.kind === 'saved';
        return outcome;
      }}
      recheck={() => {
        const found = recheckCreatedRoom(access.repositories, target);
        isStored.current = found.kind === 'saved';
        return found;
      }}
      readStored="never-asks"
      leave={() => (isStored.current ? onCreated(roomId) : onGone())}
    />
  );
}

const styles = StyleSheet.create({
  // One frame for all parts: the form measures its distance to the keyboard within it.
  page: {
    flex: 1,
    gap: spacing.section,
    paddingHorizontal: spacing.pageEdge,
    paddingTop: spacing.related,
  },
  title: { fontSize: fontSize.title, fontWeight: 'bold', color: colors.text },
  scroll: { flex: 1 },
  noFloor: { gap: spacing.section },
  // Always in reach, and where the overview shows the property's name: a double tap must not hit a
  // button there, above all not the camera button at the bottom. It ends above "Zuhause bearbeiten"
  // in every font size, as long as its label fits on one line: the overview's style `headerText`
  // keeps that distance.
  skip: { alignItems: 'flex-end' },
});
