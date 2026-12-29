/**
 * "Gerät anlegen" for the Property the route names (spec F5, #474), reached with "+ Gerät" in the
 * Documents tab or on a room's page (#479), or "Neues Gerät" in the form of a document (#475). After
 * saving, the screen goes back to where it came from: the list or the room, which read again, or
 * that form, which gets the new device.
 */
import type { Device, EntityId, Property } from '@nordbrise/home-core';
import { router } from 'expo-router';
import { useState } from 'react';

import type { ReadyDataAccess } from '../../services/data-access/data-access';
import type { FindEntity, RouteParam } from '../objects/route-entity';
import { RouteEntityScreen } from '../objects/route-entity-screen';
import { startRoomOf } from '../rooms/start-room';
import { DeviceForm } from './device-form';
import { deliverNewDevice } from './new-device-request';
import type { DeviceTarget } from './save-device';

/** Module level, so the screen's lookup runs once per ID, not on every render. */
const findProperty: FindEntity<Property> = (repositories, id) => repositories.property.findById(id);

/** Props of `CreateDeviceScreen`. */
export interface CreateDeviceScreenProps {
  /** The route's `propertyId`, as `useLocalSearchParams` hands it over. */
  readonly propertyId: RouteParam;
  /** The route's `requestId`: the form below that waits for the new Device, if any (#475). */
  readonly requestId?: RouteParam;
  /** The route's `roomId`: the room the form starts with, if any (#479). */
  readonly roomId?: RouteParam;
}

/** The form for a new Device, or why it cannot be shown. */
export function CreateDeviceScreen({ propertyId, requestId, roomId }: CreateDeviceScreenProps) {
  return (
    <RouteEntityScreen
      param={propertyId}
      find={findProperty}
      notFound={{
        title: 'routeEntity.property.notFoundTitle',
        message: 'routeEntity.property.notFound',
      }}
      // A form keeps its input, its Device ID and its outcome: no read on return may replace it.
      reloadOnReturn={false}
    >
      {(property, access) => (
        <NewDeviceForm
          propertyId={property.id}
          roomId={roomId}
          access={access}
          onSaved={(device) => {
            deliverNewDevice(requestId, device);
            router.back();
          }}
        />
      )}
    </RouteEntityScreen>
  );
}

function NewDeviceForm({
  propertyId,
  roomId,
  access,
  onSaved,
}: {
  readonly propertyId: EntityId;
  readonly roomId: RouteParam;
  readonly access: ReadyDataAccess;
  readonly onSaved: (device: Device) => void;
}) {
  // The ID is created once per form and kept for every retry (`DeviceTarget`).
  const [target] = useState<DeviceTarget>(() => ({ kind: 'new', id: access.newId(), propertyId }));
  const [startRoomId] = useState(() => startRoomOf(access.repositories, propertyId, roomId));
  return (
    <DeviceForm
      device={null}
      startRoomId={startRoomId}
      propertyId={propertyId}
      target={target}
      repositories={access.repositories}
      onSaved={onSaved}
    />
  );
}
