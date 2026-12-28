/**
 * The Wall in the save step of a new photo (#296): its name with its room, or, where one has to be
 * chosen, the rooms, the Walls of the chosen room and a new Wall with one tap. A missing room or
 * floor is created on the screen of the Home tab for it, which opens above the step; the photo stays
 * in the step below. So does it while the user looks into the trash, which is another tab.
 */
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View } from 'react-native';

import { repositoryErrorKeys } from '../../services/data-access/repository-error-message';
import { unusedNameSuggestions } from '../floors/floor-name-suggestions';
import { TRASH_ROUTE } from '../more/more-screen';
import { useOpenOnce } from '../navigation/use-open-once';
import { ActionButton } from '../ui/action-button';
import { ChoiceField } from '../ui/choice-field';
import { FieldNote, formStyles } from '../ui/form-text-field';
import { OptionChoice } from '../ui/option-choice';
import { failureAnnouncement, SaveFailure, useAnnouncement } from '../ui/save-failure';
import { SuggestionChips } from '../ui/suggestion-chips';
import { WALL_NAME_SUGGESTIONS } from '../walls/wall-name-suggestions';
import {
  isChosenGone,
  isPickerOpen,
  openRoom,
  type ChosenWall,
  type FloorPlaces,
  type RoomPlaces,
} from './assign-wall';
import type { WallChoiceControl } from './use-wall-choice';

/** Where a floor, a room and a wall with a typed name are created. */
const CREATE_FLOOR_ROUTE = '/floor/new';
const CREATE_ROOM_ROUTE = '/room/new';
const CREATE_WALL_ROUTE = '/wall/new';

/** Props of `WallChoiceField`. */
export interface WallChoiceFieldProps {
  readonly control: WallChoiceControl;
  /** The Wall is shown and cannot be changed now. */
  readonly disabled: boolean;
  /** Whether a message of the step already says that the Wall is gone. */
  readonly isGoneSaid: boolean;
}

export function WallChoiceField({ control, disabled, isGoneSaid }: WallChoiceFieldProps) {
  const { t } = useTranslation();
  const { choice } = control;
  const { chosen } = choice;
  if (!disabled && isPickerOpen(choice)) {
    return (
      <View style={formStyles.field}>
        <Text style={formStyles.label}>{t('photoSaveStep.wallLabel')}</Text>
        {chosen !== null && isChosenGone(choice) && !isGoneSaid ? (
          <FieldNote text={t('photoSaveStep.wallGone', { name: chosen.name })} kind="issue" />
        ) : null}
        <WallPicker control={control} />
      </View>
    );
  }
  return (
    <View style={formStyles.field}>
      {chosen === null ? null : <ChosenWallText wall={chosen} />}
      {disabled ? null : (
        <ActionButton label={t('photoSaveStep.changeWall')} onPress={control.change} />
      )}
    </View>
  );
}

function ChosenWallText({ wall: { name, place } }: { readonly wall: ChosenWall }) {
  const { t } = useTranslation();
  return (
    <>
      <Text style={styles.text}>{t('photoSaveStep.wall', { name })}</Text>
      {place === null ? null : <Text>{t('photoSaveStep.room', place)}</Text>}
    </>
  );
}

function WallPicker({ control }: { readonly control: WallChoiceControl }) {
  const { t } = useTranslation();
  const { choice } = control;
  const { read } = choice;
  const open = useOpenOnce(router.push);
  if (read.kind === 'failed') {
    const { message, action } = repositoryErrorKeys(read.error);
    return (
      <>
        <Text>{t(message)}</Text>
        {/* No read fails for lack of storage; should one anyhow, reading again is no fix. */}
        {action === null || action.kind === 'manage-storage' ? null : (
          <ActionButton label={t(action.label)} onPress={control.refresh} />
        )}
      </>
    );
  }
  const { propertyId, floors } = read;
  if (propertyId === null) {
    return (
      <>
        <Text>{t('photoSaveStep.noHome')}</Text>
        <ActionButton label={t('photoSaveStep.toTrash')} onPress={() => open(TRASH_ROUTE)} />
      </>
    );
  }
  const createPlaces = (closeList?: () => void) => (
    <CreatePlaces
      floors={floors}
      onCreateRoom={(floorId) => {
        // The new room is chosen on the return, so its Walls come next, not the list of rooms.
        closeList?.();
        open({ pathname: CREATE_ROOM_ROUTE, params: { floorId } });
      }}
      onCreateFloor={() => open({ pathname: CREATE_FLOOR_ROUTE, params: { propertyId } })}
    />
  );
  if (floors.every(({ rooms }) => rooms.length === 0)) {
    return (
      <>
        <Text>{t(floors.length === 0 ? 'photoSaveStep.noFloor' : 'photoSaveStep.noRoom')}</Text>
        {createPlaces()}
      </>
    );
  }
  const room = openRoom(choice);
  return (
    <>
      <ChoiceField
        label={t('photoSaveStep.roomLabel')}
        none={t('photoSaveStep.noRoomChosen')}
        isRequired
        groups={floors
          .filter(({ rooms }) => rooms.length > 0)
          .map(({ name, rooms }) => ({ title: name, choices: rooms }))}
        chosen={room?.id ?? null}
        onChoose={(id) => {
          if (id !== null) control.chooseRoom(id);
        }}
        issue={null}
      >
        {createPlaces}
      </ChoiceField>
      {room === null ? null : (
        <WallsOfRoom
          room={room}
          control={control}
          onCreateOther={() => open({ pathname: CREATE_WALL_ROUTE, params: { roomId: room.id } })}
        />
      )}
    </>
  );
}

/** A button per floor for a new room on it, and one for a new floor. */
function CreatePlaces({
  floors,
  onCreateRoom,
  onCreateFloor,
}: {
  readonly floors: readonly FloorPlaces[];
  readonly onCreateRoom: (floorId: string) => void;
  readonly onCreateFloor: () => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      {floors.map(({ id, name }) => (
        <ActionButton
          key={id}
          label={t('photoSaveStep.createRoom', { floor: name })}
          onPress={() => onCreateRoom(id)}
        />
      ))}
      <ActionButton label={t('floorCreate.save')} onPress={onCreateFloor} />
    </>
  );
}

/** The Walls of the room, and new ones: a suggestion with one tap, or a name of one's own. */
function WallsOfRoom({
  room,
  control,
  onCreateOther,
}: {
  readonly room: RoomPlaces;
  readonly control: WallChoiceControl;
  readonly onCreateOther: () => void;
}) {
  const { t } = useTranslation();
  const { choice, addFailure } = control;
  const failure = addFailure === null ? null : repositoryErrorKeys(addFailure.error);
  useAnnouncement(addFailure?.error, failureAnnouncement(failure, t));
  const suggestions = unusedNameSuggestions(
    WALL_NAME_SUGGESTIONS.map((key) => t(key)),
    room.walls,
  );
  return (
    <>
      {room.walls.length === 0 ? (
        <Text>{t('photoSaveStep.noWalls')}</Text>
      ) : (
        <OptionChoice
          label={t('photoSaveStep.wallLabel')}
          options={room.walls.map(({ id, name }) => ({ value: id, name }))}
          chosen={choice.chosen?.id ?? null}
          onChoose={control.chooseWall}
        />
      )}
      <Text style={formStyles.label}>{t('photoSaveStep.newWall')}</Text>
      <SuggestionChips
        names={suggestions}
        hint={t('photoSaveStep.newWallHint')}
        onPick={(name) => control.add({ roomId: room.id, name })}
      />
      {failure === null || addFailure === null ? null : (
        <SaveFailure keys={failure} onRetry={addFailure.retry} onReload={addFailure.recheck} />
      )}
      <ActionButton label={t('photoSaveStep.otherWall')} onPress={onCreateOther} />
    </>
  );
}

const styles = StyleSheet.create({
  text: { fontSize: 16 },
});
