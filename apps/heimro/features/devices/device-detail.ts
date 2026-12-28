/**
 * Reading the page of a device (F5, #474): the Device with its Room, the Contact who installed it
 * and its Documents. Pure over the repositories, so the screen only renders the result.
 */
import type { Contact, Device, Document } from '@nordbrise/home-core';

import { readRooms, type RoomName } from '../documents/documents-tab';
import { readPart, type PartRead } from '../objects/part-read';
import type { FindEntity } from '../objects/route-entity';

/** A Device with everything its page shows. */
export interface DeviceDetail {
  readonly device: Device;
  /** Null for none, and for one in the trash. */
  readonly room: PartRead<RoomName | null>;
  /** Null for none, and for one in the trash: the link stays, but there is nothing to show. */
  readonly contact: PartRead<Contact | null>;
  /** Newest first by date, those without a date last, as the repository orders them. */
  readonly documents: PartRead<readonly Document[]>;
}

/**
 * Reads the active Device `id` with what belongs to it. Null if there is no active one. A part that
 * cannot be read comes back as `failed`, so the rest of the page stays within reach.
 */
export const findDeviceDetail: FindEntity<DeviceDetail> = (repositories, id) => {
  const device = repositories.device.findById(id);
  if (device === null) return null;
  const { propertyId, roomId, contactId } = device;
  return {
    device,
    room: readPart(() =>
      roomId === null
        ? null
        : (readRooms(repositories, propertyId).find((room) => room.id === roomId) ?? null),
    ),
    contact: readPart(() => (contactId === null ? null : repositories.contact.findById(contactId))),
    documents: readPart(() => repositories.document.listByDevice(device.id)),
  };
};
