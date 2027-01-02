/**
 * "Zuhause bearbeiten" for the Property the route names (spec F1 point 1; #317), reached from the
 * property overview. The fields start with the stored name and address; after saving, the screen
 * goes back to the overview, which reads again and shows the new name. "Zuhause löschen" (#37)
 * names in a dialog how many Floors, Rooms, … go along to the trash
 * (`features/trash/cascade-delete.ts`); after the delete the screen leads back to Home.
 */
import type { Property } from '@nordbrise/home-core';
import { router } from 'expo-router';
import { useRef } from 'react';

import type { Repositories } from '../../services/data-access/guarded-repositories';
import type { FindEntity, RouteParam } from '../objects/route-entity';
import { RouteEntityScreen } from '../objects/route-entity-screen';
import { useCascadeDelete } from '../trash/use-cascade-delete';
import { EditPropertyForm } from './edit-property-form';
import { readStoredPropertyEdit, recheckProperty, saveProperty } from './save-property';

/** The route Home sits on. */
const HOME_ROUTE = '/';

/** Module level, so the screen's lookup runs once per ID, not on every render. */
const findProperty: FindEntity<Property> = (repositories, id) => repositories.property.findById(id);

/** Props of `EditPropertyScreen`. */
export interface EditPropertyScreenProps {
  /** The route's `propertyId`, as `useLocalSearchParams` hands it over. */
  readonly propertyId: RouteParam;
}

/** The form with the Property's name and address, or why it cannot be shown. */
export function EditPropertyScreen({ propertyId }: EditPropertyScreenProps) {
  return (
    <RouteEntityScreen
      param={propertyId}
      find={findProperty}
      notFound={{
        title: 'routeEntity.property.notFoundTitle',
        message: 'routeEntity.property.notFound',
      }}
      // A form keeps its input and its outcome: no read on return may replace it.
      reloadOnReturn={false}
    >
      {(property, { repositories }) => (
        <PropertyEditor property={property} repositories={repositories} />
      )}
    </RouteEntityScreen>
  );
}

/**
 * After the Property went to the trash, or after a failed delete whose outcome is open: Home,
 * which reads again and shows the next Property or the onboarding.
 */
function leaveToHome() {
  router.dismissTo(HOME_ROUTE);
}

function PropertyEditor({
  property,
  repositories,
}: {
  readonly property: Property;
  readonly repositories: Repositories;
}) {
  const allowLeaving = useRef<() => void>(() => undefined);
  const startDelete = useCascadeDelete({
    onDeleted: () => {
      allowLeaving.current();
      leaveToHome();
    },
    // The Property may still be there, so the form asks before it drops changed input.
    onReload: leaveToHome,
  });
  const root = { entity: 'property', id: property.id } as const;
  return (
    <EditPropertyForm
      property={property}
      save={(input) => saveProperty(repositories, { propertyId: property.id, ...input })}
      recheck={(input) => recheckProperty(repositories, { propertyId: property.id, ...input })}
      readStored={() => readStoredPropertyEdit(repositories, property.id)}
      leave={() => router.back()}
      onDelete={(allow) => {
        allowLeaving.current = allow;
        startDelete({
          kind: 'property',
          name: property.name,
          countCascade: () => repositories.trash.countCascade(root),
          moveToTrash: () => repositories.trash.moveToTrash(root),
        });
      }}
    />
  );
}
