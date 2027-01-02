/**
 * "Raum umbenennen" for the Room the route names (spec F1 point 3), reached from the room detail.
 * The field starts with the stored name; after saving, the screen goes back to the room detail,
 * which reads again and shows the new name.
 */
import type { Room } from '@nordbrise/home-core';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { format } from '../../i18n/format';
import type { ReadyDataAccess } from '../../services/data-access/data-access';
import type { FindEntity, RouteParam } from '../objects/route-entity';
import { RouteEntityScreen } from '../objects/route-entity-screen';
import { RoomNameForm } from './room-name-form';
import { roomNameIssueText } from './room-name-issue';
import { readStoredName, recheckRenamedRoom, renameRoom } from './save-room';

/** Module level, so the screen's lookup runs once per ID, not on every render. */
const findRoom: FindEntity<Room> = (repositories, id) => repositories.room.findById(id);

/** Props of `RenameRoomScreen`. */
export interface RenameRoomScreenProps {
  /** The route's `roomId`, as `useLocalSearchParams` hands it over. */
  readonly roomId: RouteParam;
}

/** The form with the Room's name, or why it cannot be shown (Room gone, data not loaded). */
export function RenameRoomScreen({ roomId }: RenameRoomScreenProps) {
  return (
    <RouteEntityScreen
      param={roomId}
      find={findRoom}
      notFound={{ title: 'routeEntity.room.notFoundTitle', message: 'routeEntity.room.notFound' }}
      // A form keeps its input, its Room ID and its outcome: no read on return may replace it.
      reloadOnReturn={false}
    >
      {(room, access) => <RenameRoomForm room={room} access={access} />}
    </RouteEntityScreen>
  );
}

function RenameRoomForm({
  room,
  access,
}: {
  readonly room: Room;
  readonly access: ReadyDataAccess;
}) {
  const { t } = useTranslation();
  return (
    <RoomNameForm
      intro={t('roomRename.intro')}
      initialName={room.name}
      nameLabel="roomRename.nameLabel"
      saveLabel="roomRename.save"
      // No suggestions when renaming: the user changes a name already chosen.
      suggestions={null}
      nameIssueText={(issue) => roomNameIssueText(issue, { t, formatNumber: format.number })}
      save={(name) => renameRoom(access.repositories, { roomId: room.id, name })}
      recheck={(name) => recheckRenamedRoom(access.repositories, { roomId: room.id, name })}
      readStored={() => readStoredName(() => access.repositories.room.findById(room.id), null)}
      leave={() => router.back()}
    />
  );
}
