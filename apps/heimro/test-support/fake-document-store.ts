/**
 * A `ready` data access for Jest whose Document repository can change Documents, over the Device
 * store (`fake-device-store.ts`), so a document's page leads to its device, contact and room.
 * `document.update` changes only the given fields, checked with `home-core`'s own rules, one day
 * alone against the stored other one, like the real transaction. A queued failure is thrown before
 * anything is stored; `landThenFail` stores first and then throws, like a `COMMIT` that reported an
 * error but landed. Every other method is missing, so a test that needs more fails loudly. Outside
 * `__tests__/`, because Jest runs every file there as a test file. Import it from tests only.
 * Synthetic data only.
 */
import {
  checkDocumentPatch,
  DatabaseError,
  type Document,
  type DocumentPatch,
  type EntityId,
} from '@nordbrise/home-core';

import type { ReadyDataAccess } from '../services/data-access/data-access';
import type { Repositories } from '../services/data-access/guarded-repositories';
import {
  fakeDeviceStore,
  type FakeDeviceStore,
  type FakeDeviceStoreData,
} from './fake-device-store';
import type { QueuedFailure } from './fake-property-store';

/** The fake access with what the test inspects and steers. */
export interface FakeDocumentStore {
  readonly access: ReadyDataAccess;
  /** The Devices, Rooms and Contacts below; steer their reads and trash there. */
  readonly linked: FakeDeviceStore;
  /** The active Documents as stored now. */
  readonly documents: () => readonly Document[];
  /** The patch of every call of `update`, in order. */
  readonly patches: () => readonly DocumentPatch[];
  /** Makes the next calls of `update` fail, one entry per call. */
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
  const patches: DocumentPatch[] = [];
  const failures: QueuedFailure[] = [];
  let readError: unknown = null;

  const update: Repositories['document']['update'] = (id, patch) => {
    patches.push(patch);
    const checked = checkDocumentPatch(patch);
    if (!checked.ok) return checked;
    const failure = failures.shift();
    if (failure?.kind === 'throw') throw failure.error;
    const current = documents.find((document) => document.id === id);
    if (current === undefined) {
      throw new DatabaseError({ code: 'entity-deleted', entity: 'document', id });
    }
    // A left-out field is `undefined` in the cleaned patch and keeps its stored value.
    const given = Object.fromEntries(
      Object.entries(checked.value).filter(([, value]) => value !== undefined),
    );
    const next: Document = { ...current, ...given };
    if ('date' in given || 'warrantyUntil' in given) {
      const days = checkDocumentPatch({ date: next.date, warrantyUntil: next.warrantyUntil });
      if (!days.ok) return days;
    }
    documents = documents.map((document) => (document.id === id ? next : document));
    if (failure?.kind === 'landThenFail') throw failure.error;
    return { ok: true, value: next };
  };

  const listBy =
    (column: 'propertyId' | 'deviceId' | 'contactId') =>
    (id: EntityId): readonly Document[] =>
      documents.filter((document) => document[column] === id);

  const repositories = {
    ...linked.access.repositories,
    document: {
      ...linked.access.repositories.document,
      update,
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
