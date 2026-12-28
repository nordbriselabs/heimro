/**
 * What a form of the Documents tab offers for its links (#474): the rooms and the contacts of a
 * home, for a device and a document, and for a document the devices as well (#475). Each
 * is read on its own, so a contact this version cannot read never stops the user from choosing a
 * room or typing on. Read again when the user comes back to the form, such as from "Neuer Kontakt";
 * only the lists change, never the input.
 */
import type { Contact, EntityId, Room } from '@nordbrise/home-core';
import { useCallback, useMemo, useState } from 'react';

import { compareNames } from '../../i18n/compare-names';
import type { Repositories } from '../../services/data-access/guarded-repositories';
import { useReloadOnReturn } from '../navigation/use-reload-on-return';
import { readDeviceEntries, type DeviceEntry } from './documents-tab';

/** One list, or the error its field explains in place of the entries. */
export type ChoicesRead<Entry> =
  | { readonly kind: 'read'; readonly entries: readonly Entry[] }
  | { readonly kind: 'failed'; readonly error: unknown };

/** The rooms of one floor. */
export interface FloorRooms {
  readonly floor: string;
  /** In the stored order, never empty. */
  readonly rooms: readonly Room[];
}

/** Both lists. */
export interface LinkChoices {
  /** By floor in the stored order; a floor without a room is left out. */
  readonly rooms: ChoicesRead<FloorRooms>;
  /** Those of the home and those for all, by name. */
  readonly contacts: ChoicesRead<Contact>;
}

/** Reads both lists of the Property `propertyId`. Never throws. */
export function readLinkChoices(
  repositories: Pick<Repositories, 'floor' | 'room' | 'contact'>,
  propertyId: EntityId,
): LinkChoices {
  return {
    rooms: readEntries(() =>
      repositories.floor
        .listByProperty(propertyId)
        .map(({ id, name }) => ({ floor: name, rooms: repositories.room.listByFloor(id) }))
        .filter(({ rooms }) => rooms.length > 0),
    ),
    contacts: readEntries(() =>
      [...repositories.contact.listByProperty(propertyId)].sort((a, b) =>
        compareNames(a.name, b.name),
      ),
    ),
  };
}

/** Reads the devices of the Property `propertyId` with their rooms, by name. Never throws. */
export function readDeviceChoices(
  repositories: Repositories,
  propertyId: EntityId,
): ChoicesRead<DeviceEntry> {
  return readEntries(() =>
    readDeviceEntries(repositories, repositories.device.listByProperty(propertyId)),
  );
}

/** What the form of a document offers: the lists, the devices, and reading all of them again. */
export interface DocumentLinkChoices {
  readonly choices: LinkChoices;
  readonly devices: ChoicesRead<DeviceEntry>;
  readonly reload: () => void;
}

/** The lists for a form, read again on every return to it and by `reload`. */
export function useLinkChoices(
  repositories: Repositories,
  propertyId: EntityId,
): { readonly choices: LinkChoices; readonly reload: () => void } {
  const [attempt, setAttempt] = useState(0);
  const choices = useMemo(
    () => readLinkChoices(repositories, propertyId),
    // `attempt` is not read inside on purpose: it is only the trigger to read again.
    [repositories, propertyId, attempt],
  );
  const reload = useCallback(() => setAttempt((previous) => previous + 1), []);
  useReloadOnReturn(reload);
  return { choices, reload };
}

/** `useLinkChoices` for the form of a document, with the devices. */
export function useDocumentLinkChoices(
  repositories: Repositories,
  propertyId: EntityId,
): DocumentLinkChoices {
  const { choices, reload } = useLinkChoices(repositories, propertyId);
  const devices = useMemo(
    () => readDeviceChoices(repositories, propertyId),
    // Read again together with the choices, when the user comes back to the form.
    [repositories, propertyId, choices],
  );
  return { choices, devices, reload };
}

function readEntries<Entry>(read: () => readonly Entry[]): ChoicesRead<Entry> {
  try {
    return { kind: 'read', entries: read() };
  } catch (error: unknown) {
    return { kind: 'failed', error };
  }
}
