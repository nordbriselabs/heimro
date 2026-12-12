/**
 * "Zuhause bearbeiten" for the Property the route names (spec F1 point 1; #317), reached from the
 * property overview. The fields start with the stored name and address; after saving, the screen
 * goes back to the overview, which reads again and shows the new name.
 */
import type { Property } from '@nordbrise/home-core';
import { router } from 'expo-router';

import type { FindEntity, RouteParam } from '../objects/route-entity';
import { RouteEntityScreen } from '../objects/route-entity-screen';
import { EditPropertyForm } from './edit-property-form';
import { recheckProperty, saveProperty } from './save-property';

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
        <EditPropertyForm
          property={property}
          save={(input) => saveProperty(repositories, { propertyId: property.id, ...input })}
          recheck={(input) => recheckProperty(repositories, { propertyId: property.id, ...input })}
          leave={() => router.back()}
        />
      )}
    </RouteEntityScreen>
  );
}
