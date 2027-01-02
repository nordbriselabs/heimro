/**
 * "Wand anlegen" in the Room the route names (spec F1 point 4), reached from the room detail: a
 * tap on a suggestion creates the Wall at once, or a free name is typed. Only the name: width,
 * height and everything else come with their issues. After saving, the screen goes back to the
 * room detail, which reads again and shows the new Wall.
 */
import type { Room } from '@nordbrise/home-core';
import { router } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { format } from '../../i18n/format';
import type { ReadyDataAccess } from '../../services/data-access/data-access';
import { unusedNameSuggestions } from '../floors/floor-name-suggestions';
import type { FindEntity, RouteParam } from '../objects/route-entity';
import { RouteEntityScreen } from '../objects/route-entity-screen';
import { RoomNameForm } from '../rooms/room-name-form';
import { readStoredName } from '../rooms/save-room';
import { createWallInRoom, recheckCreatedWall, renameWall } from './save-wall';
import { readWalls } from './wall-list';
import { wallNameIssueText } from './wall-name-issue';
import { WALL_NAME_SUGGESTIONS } from './wall-name-suggestions';

/** Module level, so the screen's lookup runs once per ID, not on every render. */
const findRoom: FindEntity<Room> = (repositories, id) => repositories.room.findById(id);

/** Props of `CreateWallScreen`. */
export interface CreateWallScreenProps {
  /** The route's `roomId`, as `useLocalSearchParams` hands it over. */
  readonly roomId: RouteParam;
}

/** The form for a new Wall, or why it cannot be shown (Room gone, data not loaded). */
export function CreateWallScreen({ roomId }: CreateWallScreenProps) {
  return (
    <RouteEntityScreen
      param={roomId}
      find={findRoom}
      notFound={{ title: 'routeEntity.room.notFoundTitle', message: 'routeEntity.room.notFound' }}
      // A form keeps its input, its Wall ID and its outcome: no read on return may replace it.
      reloadOnReturn={false}
    >
      {(room, access) => <CreateWallForm room={room} access={access} />}
    </RouteEntityScreen>
  );
}

function CreateWallForm({
  room,
  access,
}: {
  readonly room: Room;
  readonly access: ReadyDataAccess;
}) {
  const { t } = useTranslation();
  // Created once per visit of the screen and kept for every retry, so a try that landed although
  // it reported an error cannot create a second Wall (`save-wall.ts`).
  const [wallId] = useState(() => access.newId());
  // Read once per visit, as the form keeps its state: the suggestions do not jump while typing.
  const [existingWalls] = useState(() => readWalls(access.repositories, room.id));
  const target = { wallId, roomId: room.id };
  // Walls are compared by name as Floors are. A failed read only costs the filter: a Wall may
  // share its name with another.
  const names = unusedNameSuggestions(
    WALL_NAME_SUGGESTIONS.map((key) => t(key)),
    existingWalls.kind === 'read' ? existingWalls.walls : [],
  );
  const introKey = names.length === 0 ? 'wallCreate.intro' : 'wallCreate.introWithSuggestions';
  return (
    <RoomNameForm
      intro={t(introKey, { room: room.name })}
      initialName=""
      nameLabel="wallCreate.nameLabel"
      saveLabel="wallCreate.save"
      suggestions={{ names, hint: t('wallCreate.suggestionHint') }}
      nameIssueText={(issue) => wallNameIssueText(issue, { t, formatNumber: format.number })}
      save={(name, isCreated) =>
        isCreated
          ? renameWall(access.repositories, { wallId, name })
          : createWallInRoom(access.repositories, { ...target, name })
      }
      recheck={(name) => recheckCreatedWall(access.repositories, { ...target, name })}
      readStored={() => readStoredName(() => access.repositories.wall.findById(wallId), '')}
      leave={() => router.back()}
    />
  );
}
