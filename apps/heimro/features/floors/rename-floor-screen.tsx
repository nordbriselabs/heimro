/**
 * "Geschoss umbenennen" for the Floor the route names (spec F1 point 2), reached from "Geschosse
 * bearbeiten". The field starts with the stored name; after saving, the screen goes back, and the
 * screen below reads again and shows the new name.
 */
import type { Floor } from '@nordbrise/home-core';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { format } from '../../i18n/format';
import type { ReadyDataAccess } from '../../services/data-access/data-access';
import type { FindEntity, RouteParam } from '../objects/route-entity';
import { RouteEntityScreen } from '../objects/route-entity-screen';
import { RoomNameForm } from '../rooms/room-name-form';
import { readStoredName } from '../rooms/save-room';
import { floorNameIssueText } from './floor-name-issue';
import { recheckRenamedFloor, renameFloor } from './save-floor';

/** Module level, so the screen's lookup runs once per ID, not on every render. */
const findFloor: FindEntity<Floor> = (repositories, id) => repositories.floor.findById(id);

/** Props of `RenameFloorScreen`. */
export interface RenameFloorScreenProps {
  /** The route's `floorId`, as `useLocalSearchParams` hands it over. */
  readonly floorId: RouteParam;
}

/** The form with the Floor's name, or why it cannot be shown (Floor gone, data not loaded). */
export function RenameFloorScreen({ floorId }: RenameFloorScreenProps) {
  return (
    <RouteEntityScreen
      param={floorId}
      find={findFloor}
      notFound={{ title: 'routeEntity.floor.notFoundTitle', message: 'routeEntity.floor.notFound' }}
      // A form keeps its input and its outcome: no read on return may replace it.
      reloadOnReturn={false}
    >
      {(floor, access) => <RenameFloorForm floor={floor} access={access} />}
    </RouteEntityScreen>
  );
}

function RenameFloorForm({
  floor,
  access,
}: {
  readonly floor: Floor;
  readonly access: ReadyDataAccess;
}) {
  const { t } = useTranslation();
  return (
    <RoomNameForm
      intro={t('floorRename.intro', { floor: floor.name })}
      initialName={floor.name}
      nameLabel="floorRename.nameLabel"
      saveLabel="floorRename.save"
      // No suggestions when renaming: the user changes a name already chosen.
      suggestions={null}
      nameIssueText={(issue) => floorNameIssueText(issue, { t, formatNumber: format.number })}
      save={(name) => renameFloor(access.repositories, { floorId: floor.id, name })}
      recheck={(name) => recheckRenamedFloor(access.repositories, { floorId: floor.id, name })}
      readStored={() => readStoredName(() => access.repositories.floor.findById(floor.id), null)}
      leave={() => router.back()}
    />
  );
}
