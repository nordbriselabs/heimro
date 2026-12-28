/**
 * A `ready` data access for Jest whose Document repository can create and change Documents, over the
 * Device store (`fake-device-store.ts`), so a document's page leads to its device, contact and room.
 * `document.change` changes only the given fields and links, all or nothing like the real
 * transaction: checked with `home-core`'s own rules, one day alone against the stored other one, a
 * new Room, Device or Contact must be there and a Room be the one of the Device; a link that did
 * not change is not checked. `document.create` checks the same way, and never stores an ID twice. A
 * queued failure is thrown before anything is stored; `landThenFail` stores first and then throws,
 * like a `COMMIT` that reported an error but landed. Every other method is missing, so a test that
 * needs more fails loudly. Outside `__tests__/`, because Jest runs every file there as a test file.
 * Import it from tests only. Synthetic data only.
 */
import {
  checkDocumentPatch,
  DatabaseError,
  vendorOfContact,
  type Document,
  type DocumentChange,
  type EntityId,
  type SyncedEntity,
} from '@nordbrise/home-core';

import type { ReadyDataAccess } from '../services/data-access/data-access';
import type { Repositories } from '../services/data-access/guarded-repositories';
import {
  fakeDeviceStore,
  type FakeDeviceStore,
  type FakeDeviceStoreData,
} from './fake-device-store';
import type { QueuedFailure } from './fake-property-store';
import { syntheticDocument } from './fake-read-access';

/** The fake access with what the test inspects and steers. */
export interface FakeDocumentStore {
  readonly access: ReadyDataAccess;
  /** The Devices, Rooms and Contacts below; steer their reads and trash there. */
  readonly linked: FakeDeviceStore;
  /** The active Documents as stored now. */
  readonly documents: () => readonly Document[];
  /** What every call of `change` was given, in order. */
  readonly patches: () => readonly DocumentChange[];
  /** Makes the next calls of `create` or `change` fail, one entry per call. */
  queueFailure(failure: QueuedFailure): void;
  /** Makes every `findById` throw `error` until it is called with null. */
  failReads(error: unknown): void;
  /** Moves the Document to the trash, as deleting it on another screen would. */
  remove(id: EntityId): void;
  /** Takes the Document `document` out of the trash. */
  restore(document: Document): void;
}

/** A store over `data`. */
export function fakeDocumentStore(data: FakeDeviceStoreData): FakeDocumentStore {
  const linked = fakeDeviceStore(data);
  let documents = [...(data.documents ?? [])];
  const patches: DocumentChange[] = [];
  const failures: QueuedFailure[] = [];
  let readError: unknown = null;

  const found = <T>(entity: SyncedEntity, id: EntityId, row: T | undefined): T => {
    if (row === undefined) throw new DatabaseError({ code: 'entity-deleted', entity, id });
    return row;
  };

  /** The links after `change`, the new ones checked; a new Contact brings the vendor. */
  const linksOf = (current: Document, change: DocumentChange): Partial<Document> => {
    const {
      roomId = current.roomId,
      deviceId = current.deviceId,
      contactId = current.contactId,
    } = change;
    if (roomId !== current.roomId || deviceId !== current.deviceId) {
      if (deviceId !== null) {
        const device = found(
          'device',
          deviceId,
          linked.devices().find(({ id }) => id === deviceId),
        );
        if (device.roomId !== roomId) {
          throw new DatabaseError({
            code: 'assignment-mismatch',
            entity: 'document',
            column: 'room_id',
          });
        }
      }
      if (roomId !== null) {
        const { floor, room } = linked.access.repositories;
        const rooms = floor
          .listByProperty(current.propertyId)
          .flatMap(({ id }) => room.listByFloor(id));
        found(
          'room',
          roomId,
          rooms.find(({ id }) => id === roomId),
        );
      }
    }
    const links = { roomId, deviceId, contactId };
    if (contactId === null || contactId === current.contactId) return links;
    const contact = found(
      'contact',
      contactId,
      linked.contacts().find(({ id }) => id === contactId),
    );
    return { ...links, vendor: vendorOfContact(contact) };
  };

  const change: Repositories['document']['change'] = (id, given) => {
    patches.push(given);
    const checked = checkDocumentPatch(given);
    if (!checked.ok) return checked;
    const failure = failures.shift();
    if (failure?.kind === 'throw') throw failure.error;
    const current = found(
      'document',
      id,
      documents.find((document) => document.id === id),
    );
    // A left-out field is `undefined` in the cleaned patch and keeps its stored value.
    const fields = Object.fromEntries(
      Object.entries(checked.value).filter(([, value]) => value !== undefined),
    );
    const next: Document = { ...current, ...fields, ...linksOf(current, given) };
    if ('date' in fields || 'warrantyUntil' in fields) {
      const days = checkDocumentPatch({ date: next.date, warrantyUntil: next.warrantyUntil });
      if (!days.ok) return days;
    }
    documents = documents.map((document) => (document.id === id ? next : document));
    if (failure?.kind === 'landThenFail') throw failure.error;
    return { ok: true, value: next };
  };

  const create: Repositories['document']['create'] = (id, given) => {
    const { propertyId, filePath, fileType, roomId, deviceId, contactId, ...fields } = given;
    const checked = checkDocumentPatch(fields);
    if (!checked.ok) return checked;
    const failure = failures.shift();
    if (failure?.kind === 'throw') throw failure.error;
    const empty = syntheticDocument(id, propertyId, { filePath, fileType });
    const links = linksOf(empty, { roomId, deviceId, contactId });
    if (documents.some((document) => document.id === id)) {
      throw new DatabaseError({ code: 'entity-exists', entity: 'document', id });
    }
    // A left-out field is `undefined` in the cleaned one and keeps its default.
    const cleaned = Object.fromEntries(
      Object.entries(checked.value).filter(([, value]) => value !== undefined),
    );
    const created: Document = { ...empty, ...cleaned, ...links };
    documents = [...documents, created];
    if (failure?.kind === 'landThenFail') throw failure.error;
    return { ok: true, value: created };
  };

  const listBy =
    (column: 'propertyId' | 'deviceId' | 'contactId') =>
    (id: EntityId): readonly Document[] =>
      documents.filter((document) => document[column] === id);

  const repositories = {
    ...linked.access.repositories,
    document: {
      ...linked.access.repositories.document,
      create,
      change,
      findById: (id: EntityId) => {
        if (readError !== null) throw readError;
        return documents.find((document) => document.id === id) ?? null;
      },
      listByProperty: listBy('propertyId'),
      listByDevice: listBy('deviceId'),
      listByContact: listBy('contactId'),
    },
  };

  return {
    access: { ...linked.access, repositories },
    linked,
    documents: () => documents,
    patches: () => patches,
    queueFailure: (failure) => failures.push(failure),
    failReads: (error) => {
      readError = error;
    },
    remove: (id) => {
      documents = documents.filter((document) => document.id !== id);
    },
    restore: (document) => {
      documents = [...documents, document];
    },
  };
}
