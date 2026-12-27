/**
 * "Gerät bearbeiten" for the Device the route names (spec F5, #474). After saving, the screen goes
 * back; if there is no such Device, it says so and leads to the list.
 */
import type { Device } from '@nordbrise/home-core';
import { router } from 'expo-router';

import type { FindEntity, RouteParam } from '../objects/route-entity';
import { RouteEntityScreen } from '../objects/route-entity-screen';
import { DeviceForm } from './device-form';

/** The route of the Documents tab, which holds the list of devices. */
const DOCUMENTS_ROUTE = '/documents';

/** Module level, so the screen's lookup runs once per ID, not on every render. */
const findDevice: FindEntity<Device> = (repositories, id) => repositories.device.findById(id);

/** Props of `EditDeviceScreen`. */
export interface EditDeviceScreenProps {
  /** The route's `deviceId`, as `useLocalSearchParams` hands it over. */
  readonly deviceId: RouteParam;
}

/** The form with the stored values, or why it cannot be shown. */
export function EditDeviceScreen({ deviceId }: EditDeviceScreenProps) {
  return (
    <RouteEntityScreen
      param={deviceId}
      find={findDevice}
      notFound={{
        title: 'routeEntity.device.notFoundTitle',
        message: 'routeEntity.device.notFound',
      }}
      wayOut={{ label: 'routeEntity.toDocuments', route: DOCUMENTS_ROUTE }}
      // A form keeps its input and its outcome: no read on return may replace it.
      reloadOnReturn={false}
    >
      {(device, { repositories }) => (
        <DeviceForm
          device={device}
          propertyId={device.propertyId}
          target={{ kind: 'stored', id: device.id }}
          repositories={repositories}
          onSaved={() => router.back()}
        />
      )}
    </RouteEntityScreen>
  );
}
