/**
 * Reads what one section of the Documents tab shows (#471; spec → "Screens and navigation"): the
 * documents, devices or contacts of the home. Only the open section is read, so an entry this
 * version cannot read in one of them never hides the other two. Pure over the data access, so the
 * screen only renders the result and the tests need no navigator.
 */
import type { Contact, Device, Document, EntityId, Property } from '@nordbrise/home-core';

import { compareNames } from '../../i18n/compare-names';
import type { DataAccess } from '../../services/data-access/data-access';
import type { Repositories } from '../../services/data-access/guarded-repositories';

/** The sections of the tab, in their order; the tab opens on the first. */
export const DOCUMENTS_SECTIONS = Object.freeze(['documents', 'devices', 'contacts'] as const);

/** One of `DOCUMENTS_SECTIONS`. */
export type DocumentsSection = (typeof DOCUMENTS_SECTIONS)[number];

/** A room of the home, as the filter and a device's row name it. */
export interface RoomName {
  readonly id: EntityId;
  readonly name: string;
  /** The floor's name if another room has the same name, to tell them apart; else null. */
  readonly floor: string | null;
}

/** A device with the room it stands in; null for a device of the home as a whole. */
export interface DeviceEntry {
  readonly device: Device;
  readonly room: RoomName | null;
}

/** The outcome of reading a section, discriminated by `kind`. */
export type DocumentsTabLoad =
  | {
      readonly kind: 'documents';
      /** Newest first by date, those without a date last, as the repository orders them. */
      readonly documents: readonly Document[];
      /** Every room of the home, by floor, in the stored order. */
      readonly rooms: readonly RoomName[];
      /** The home a new document belongs to. */
      readonly propertyId: EntityId;
    }
  | {
      readonly kind: 'devices';
      /** By name. */
      readonly devices: readonly DeviceEntry[];
      /** The home a new device belongs to. */
      readonly propertyId: EntityId;
    }
  | {
      readonly kind: 'contacts';
      /** Those of the home and those for all, by name. */
      readonly contacts: readonly Contact[];
      /** The home a new contact belongs to. */
      readonly propertyId: EntityId;
    }
  | HomeProblem;

/** Why nothing of the home could be read, discriminated by `kind`. */
export type HomeProblem =
  /** No active property yet: there is nothing to file documents under. */
  | { readonly kind: 'no-property' }
  /** The database did not start (safe mode): there are no repositories to ask. */
  | { readonly kind: 'data-unavailable' }
  /** A repository threw; the screen maps the error with `repositoryErrorKeys`. */
  | { readonly kind: 'failed'; readonly error: unknown };

/** Reads `section` of the property the app shows. */
export function loadDocumentsTab(access: DataAccess, section: DocumentsSection): DocumentsTabLoad {
  return readHome(access, (repositories, property) => readSection(repositories, property, section));
}

/** Runs `read` for the property the app shows: the oldest one, as Home does. */
export function readHome<Load>(
  access: DataAccess,
  read: (repositories: Repositories, property: Property) => Load,
): Load | HomeProblem {
  if (access.kind === 'unavailable') return { kind: 'data-unavailable' };
  const { repositories } = access;
  try {
    const [property] = repositories.property.list();
    if (property === undefined) return { kind: 'no-property' };
    return read(repositories, property);
  } catch (error: unknown) {
    return { kind: 'failed', error };
  }
}

function readSection(
  repositories: Repositories,
  property: Property,
  section: DocumentsSection,
): DocumentsTabLoad {
  switch (section) {
    case 'documents':
      return {
        kind: 'documents',
        documents: repositories.document.listByProperty(property.id),
        rooms: readRooms(repositories, property.id),
        propertyId: property.id,
      };
    case 'devices':
      return {
        kind: 'devices',
        devices: readDeviceEntries(repositories, repositories.device.listByProperty(property.id)),
        propertyId: property.id,
      };
    case 'contacts': {
      const contacts = [...repositories.contact.listByProperty(property.id)];
      return {
        kind: 'contacts',
        contacts: contacts.sort((a, b) => compareNames(a.name, b.name)),
        propertyId: property.id,
      };
    }
  }
}

/** Each of `devices` with its room, by name; they may stand in several homes. */
export function readDeviceEntries(
  repositories: Repositories,
  devices: readonly Device[],
): readonly DeviceEntry[] {
  const homes = [...new Set(devices.map(({ propertyId }) => propertyId))];
  const rooms = new Map(
    homes.flatMap((home) => readRooms(repositories, home)).map((room) => [room.id, room]),
  );
  const entries = devices.map((device) => ({
    device,
    room: (device.roomId === null ? undefined : rooms.get(device.roomId)) ?? null,
  }));
  return entries.sort((a, b) => compareNames(a.device.name, b.device.name));
}

/** The active room `roomId` of the home `propertyId`; null if there is none, as in the trash. */
export function readRoom(
  repositories: Repositories,
  propertyId: EntityId,
  roomId: EntityId,
): RoomName | null {
  return readRooms(repositories, propertyId).find(({ id }) => id === roomId) ?? null;
}

/** Every room of the home `propertyId`, by floor, in the stored order. */
export function readRooms(repositories: Repositories, propertyId: EntityId): readonly RoomName[] {
  const rooms = repositories.floor
    .listByProperty(propertyId)
    .flatMap((floor) =>
      repositories.room
        .listByFloor(floor.id)
        .map(({ id, name }) => ({ id, name, floor: floor.name })),
    );
  return rooms.map((room) => {
    const shared = rooms.some(({ id, name }) => id !== room.id && name === room.name);
    return shared ? room : { ...room, floor: null };
  });
}
