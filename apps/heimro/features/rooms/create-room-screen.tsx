/**
 * "Raum anlegen" on the Floor the route names (spec F1 point 3, "Core flows" → Onboarding, step
 * 3): a tap on a suggestion creates the Room at once, or a name of one's own is typed. The new
 * Room goes to the end of its Floor; after saving, the screen goes back to the overview, which
 * reads again and shows it.
 */
import type { Floor } from '@nordbrise/home-core';
import { router } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { format } from '../../i18n/format';
import type { ReadyDataAccess } from '../../services/data-access/data-access';
import type { FindEntity, RouteParam } from '../objects/route-entity';
import { RouteEntityScreen } from '../objects/route-entity-screen';
import { ROOM_NAME_SUGGESTIONS } from './room-name-suggestions';
import { RoomNameForm } from './room-name-form';
import { roomNameIssueText } from './room-name-issue';
import { createRoomOnFloor, readStoredName, recheckCreatedRoom, renameRoom } from './save-room';

/** Module level, so the screen's lookup runs once per ID, not on every render. */
const findFloor: FindEntity<Floor> = (repositories, id) => repositories.floor.findById(id);

/** Props of `CreateRoomScreen`. */
export interface CreateRoomScreenProps {
  /** The route's `floorId`, as `useLocalSearchParams` hands it over. */
  readonly floorId: RouteParam;
}

/** The form for a new Room, or why it cannot be shown (Floor gone, data not loaded). */
export function CreateRoomScreen({ floorId }: CreateRoomScreenProps) {
  return (
    <RouteEntityScreen
      param={floorId}
      find={findFloor}
      notFound={{ title: 'routeEntity.floor.notFoundTitle', message: 'routeEntity.floor.notFound' }}
      // A form keeps its input, its Room ID and its outcome: no read on return may replace it.
      reloadOnReturn={false}
    >
      {(floor, access) => <CreateRoomForm floor={floor} access={access} />}
    </RouteEntityScreen>
  );
}

function CreateRoomForm({
  floor,
  access,
}: {
  readonly floor: Floor;
  readonly access: ReadyDataAccess;
}) {
  const { t } = useTranslation();
  // Created once per visit of the screen and kept for every retry, so a try that landed although
  // it reported an error cannot create a second Room (`save-room.ts`).
  const [roomId] = useState(() => access.newId());
  const target = { roomId, floorId: floor.id };
  return (
    <RoomNameForm
      intro={t('roomCreate.intro', { floor: floor.name })}
      initialName=""
      nameLabel="roomCreate.nameLabel"
      saveLabel="roomCreate.save"
      notSavedKey="roomName.notCreated"
      suggestions={{
        names: ROOM_NAME_SUGGESTIONS.map((key) => t(key)),
        hint: t('roomCreate.suggestionHint'),
      }}
      nameIssueText={(issue) => roomNameIssueText(issue, { t, formatNumber: format.number })}
      save={(name, isCreated) =>
        isCreated
          ? renameRoom(access.repositories, { roomId, name })
          : createRoomOnFloor(access.repositories, { ...target, name })
      }
      recheck={(name) => recheckCreatedRoom(access.repositories, { ...target, name })}
      readStored={() => readStoredName(() => access.repositories.room.findById(roomId), '')}
      leave={() => router.back()}
    />
  );
}
