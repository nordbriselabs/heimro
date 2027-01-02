/**
 * "Geschoss anlegen" for the Property the route names (spec F1 point 2, screen "Edit
 * floor/room"): a tap on a suggestion creates the Floor at once, or a name of one's own is typed.
 * The new Floor goes to the end of the Property's Floors; after saving, the screen goes back to
 * the overview or to "Geschosse bearbeiten", which read again and show it.
 */
import type { Property } from '@nordbrise/home-core';
import { router } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { format } from '../../i18n/format';
import type { ReadyDataAccess } from '../../services/data-access/data-access';
import type { FindEntity, RouteParam } from '../objects/route-entity';
import { RouteEntityScreen } from '../objects/route-entity-screen';
import { RoomNameForm } from '../rooms/room-name-form';
import { readStoredName } from '../rooms/save-room';
import { floorNameIssueText } from './floor-name-issue';
import { FLOOR_NAME_SUGGESTIONS, unusedNameSuggestions } from './floor-name-suggestions';
import { readFloors } from './floor-order';
import { createFloorOfProperty, recheckCreatedFloor, renameFloor } from './save-floor';

/** Module level, so the screen's lookup runs once per ID, not on every render. */
const findProperty: FindEntity<Property> = (repositories, id) => repositories.property.findById(id);

/** Props of `CreateFloorScreen`. */
export interface CreateFloorScreenProps {
  /** The route's `propertyId`, as `useLocalSearchParams` hands it over. */
  readonly propertyId: RouteParam;
}

/** The form for a new Floor, or why it cannot be shown (Property gone, data not loaded). */
export function CreateFloorScreen({ propertyId }: CreateFloorScreenProps) {
  return (
    <RouteEntityScreen
      param={propertyId}
      find={findProperty}
      notFound={{
        title: 'routeEntity.property.notFoundTitle',
        message: 'routeEntity.property.notFound',
      }}
      // A form keeps its input, its Floor ID and its outcome: no read on return may replace it.
      reloadOnReturn={false}
    >
      {(property, access) => <CreateFloorForm property={property} access={access} />}
    </RouteEntityScreen>
  );
}

function CreateFloorForm({
  property,
  access,
}: {
  readonly property: Property;
  readonly access: ReadyDataAccess;
}) {
  const { t } = useTranslation();
  // Created once per visit of the screen and kept for every retry, so a try that landed although
  // it reported an error cannot create a second Floor (`save-floor.ts`).
  const [floorId] = useState(() => access.newId());
  // Read once per visit, as the form keeps its state: the suggestions do not jump while typing.
  const [existingFloors] = useState(() => readFloors(access.repositories, property.id));
  const target = { floorId, propertyId: property.id };
  // A failed read only costs the filter: a Floor may share its name with another.
  const names = unusedNameSuggestions(
    FLOOR_NAME_SUGGESTIONS.map((key) => t(key)),
    existingFloors.kind === 'read' ? existingFloors.floors : [],
  );
  const introKey = names.length === 0 ? 'floorCreate.intro' : 'floorCreate.introWithSuggestions';
  return (
    <RoomNameForm
      intro={t(introKey, { property: property.name })}
      initialName=""
      nameLabel="floorCreate.nameLabel"
      saveLabel="floorCreate.save"
      suggestions={{ names, hint: t('floorCreate.suggestionHint') }}
      nameIssueText={(issue) => floorNameIssueText(issue, { t, formatNumber: format.number })}
      save={(name, isCreated) =>
        isCreated
          ? renameFloor(access.repositories, { floorId, name })
          : createFloorOfProperty(access.repositories, { ...target, name })
      }
      recheck={(name) => recheckCreatedFloor(access.repositories, { ...target, name })}
      readStored={() => readStoredName(() => access.repositories.floor.findById(floorId), '')}
      leave={() => router.back()}
    />
  );
}
