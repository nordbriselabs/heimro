/**
 * A `ready` data access for Jest whose Contact repository can create and change Contacts:
 * `contact.create` and `contact.update` store into memory what `contact.findById` and
 * `contact.listByProperty` then read, like the real repository does in one transaction (all or
 * nothing). Texts are checked and cleaned with `home-core`'s own rules (`checkContactPatch`), so a
 * test sees the same issues and stored values the app does. A queued failure is thrown before
 * anything is stored, as a failed write transaction leaves nothing behind; `landThenFail` stores
 * first and then throws, like a `COMMIT` that reported an error but landed. A queued read failure
 * makes the next `contact.findById` throw. Documents, Devices, Floors and Rooms can only be read, for
 * the contact's page. Every other method is missing, so a test that needs more fails loudly. Outside `__tests__/`, because Jest runs every file there as a test file. Import it
 * from tests only. Synthetic data only.
 */
import {
  checkContactPatch,
  DatabaseError,
  type Contact,
  type ContactPatch,
  type Device,
  type Document,
  type EntityId,
  type Floor,
  type Property,
  type Room,
} from '@nordbrise/home-core';

import type { ReadyDataAccess } from '../services/data-access/data-access';
import type { Repositories } from '../services/data-access/guarded-repositories';
import type { QueuedFailure } from './fake-property-store';
import { syntheticContact } from './fake-read-access';

/** What the store starts with. */
export interface FakeContactStoreData {
  readonly properties: readonly Property[];
  readonly contacts?: readonly Contact[];
  /** In the order `document.listByContact` returns them. */
  readonly documents?: readonly Document[];
  readonly devices?: readonly Device[];
  readonly floors?: readonly Floor[];
  readonly rooms?: readonly Room[];
}

/** The fake access with what the test inspects and steers. */
export interface FakeContactStore {
  readonly access: ReadyDataAccess;
  /** The active Contacts as stored now. */
  readonly contacts: () => readonly Contact[];
  /** How many calls of `create` and `update` there were. */
  readonly writeCalls: () => number;
  /** Makes the next calls of `create` or `update` fail, one entry per call. */
  queueFailure(failure: QueuedFailure): void;
  /** Makes the next calls of `contact.findById` throw `error`, one entry per call. */
  queueReadFailure(error: unknown): void;
  /** Moves the Contact to the trash, as deleting it on another screen would. */
  removeContact(id: EntityId): void;
  /** Takes the Contact out of the trash again. */
  restoreContact(id: EntityId): void;
  /** Deletes the Contact in the trash for good. */
  purgeContact(id: EntityId): void;
  /** Moves the Property to the trash. */
  removeProperty(id: EntityId): void;
}

/** A store over `data` whose `newId` hands out `01900000-0000-7000-8000-00000000d<n>`. */
export function fakeContactStore(data: FakeContactStoreData): FakeContactStore {
  let properties = [...data.properties];
  let contacts = [...(data.contacts ?? [])];
  const trashed = new Map<EntityId, Contact>();
  const documentsOf = (contactId: EntityId) =>
    (data.documents ?? []).filter((document) => document.contactId === contactId);
  const failures: QueuedFailure[] = [];
  const readFailures: unknown[] = [];
  let writeCalls = 0;
  let issued = 0;
  const newId = (): EntityId => {
    issued += 1;
    return `01900000-0000-7000-8000-00000000d${issued.toString(16).padStart(3, '0')}`;
  };

  /** Checks `patch`, then stores what `write` makes of the cleaned values unless a failure waits. */
  const run = (patch: ContactPatch, write: (cleaned: ContactPatch) => Contact) => {
    writeCalls += 1;
    const checked = checkContactPatch(patch);
    if (!checked.ok) return checked;
    const failure = failures.shift();
    if (failure?.kind === 'throw') throw failure.error;
    const contact = write(checked.value);
    contacts = [...contacts.filter(({ id }) => id !== contact.id), contact];
    if (failure?.kind === 'landThenFail') throw failure.error;
    return { ok: true, value: contact } as const;
  };

  const create: Repositories['contact']['create'] = (id, { propertyId = null, ...fields }) =>
    run(fields, ({ name = '', ...cleaned }) => {
      if (propertyId !== null && !properties.some((property) => property.id === propertyId)) {
        throw new DatabaseError({ code: 'entity-not-found', entity: 'property', id: propertyId });
      }
      if (trashed.has(id) || contacts.some((contact) => contact.id === id)) {
        throw new DatabaseError({ code: 'entity-exists', entity: 'contact', id });
      }
      return syntheticContact(id, name, { ...cleaned, propertyId });
    });

  const update: Repositories['contact']['update'] = (id, patch) =>
    run(patch, (cleaned) => {
      const current = contacts.find((contact) => contact.id === id);
      if (current === undefined) throw goneError(id);
      return { ...current, ...cleaned };
    });

  /** What a call on a Contact that is not active throws. */
  const goneError = (id: EntityId) =>
    new DatabaseError({
      code: trashed.has(id) ? 'entity-deleted' : 'entity-not-found',
      entity: 'contact',
      id,
    });

  const repositories = {
    property: {
      list: () => properties,
      findById: (id: EntityId) => properties.find((property) => property.id === id) ?? null,
    },
    document: {
      listByContact: documentsOf,
      sumInvoicesByContact: (contactId: EntityId) => {
        const amounts = documentsOf(contactId)
          .filter(({ kind }) => kind === 'invoice')
          .map(({ amountCents }) => amountCents);
        return {
          totalCents: amounts.reduce<number>((total, amount) => total + (amount ?? 0), 0),
          withoutAmount: amounts.filter((amount) => amount === null).length,
        };
      },
    },
    device: {
      listByContact: (contactId: EntityId) =>
        (data.devices ?? []).filter((device) => device.contactId === contactId),
    },
    floor: {
      listByProperty: (propertyId: EntityId) =>
        (data.floors ?? []).filter((floor) => floor.propertyId === propertyId),
    },
    room: {
      listByFloor: (floorId: EntityId) =>
        (data.rooms ?? []).filter((room) => room.floorId === floorId),
    },
    contact: {
      create,
      update,
      countCascade: (id: EntityId) => {
        if (!contacts.some((contact) => contact.id === id)) throw goneError(id);
        return {};
      },
      findById: (id: EntityId) => {
        // `length`, not the shifted value: a queued error may be any value, `undefined` included.
        if (readFailures.length > 0) throw readFailures.shift();
        return contacts.find((contact) => contact.id === id) ?? null;
      },
      listByProperty: (propertyId: EntityId) =>
        contacts.filter(
          (contact) => contact.propertyId === null || contact.propertyId === propertyId,
        ),
    },
  };
  return {
    // Only the listed methods exist; the cast is the point of a partial fake.
    access: { kind: 'ready', repositories: repositories as unknown as Repositories, newId },
    contacts: () => contacts,
    writeCalls: () => writeCalls,
    queueFailure: (failure) => failures.push(failure),
    queueReadFailure: (error) => readFailures.push(error),
    removeContact: (id) => {
      const removed = contacts.find((contact) => contact.id === id);
      if (removed !== undefined) trashed.set(id, removed);
      contacts = contacts.filter((contact) => contact.id !== id);
    },
    restoreContact: (id) => {
      const restored = trashed.get(id);
      if (restored === undefined) throw new Error('test: the contact is not in the trash');
      trashed.delete(id);
      contacts = [...contacts, restored];
    },
    purgeContact: (id) => {
      if (!trashed.delete(id)) throw new Error('test: the contact is not in the trash');
    },
    removeProperty: (id) => {
      properties = properties.filter((property) => property.id !== id);
    },
  };
}
