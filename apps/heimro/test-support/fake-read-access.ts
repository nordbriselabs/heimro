/**
 * A `ready` data access for Jest whose repositories answer only the reads the screens use
 * (`property.list`, `floor.findById`, `floor.listByProperty`, `room.listByFloor`, `room.findById`,
 * `wall.findById`, `wall.listByRoom`, `photo.findById`, `photo.listByWall`, `annotation.listByPhoto`,
 * `measurement.listByAnnotation`, `calibration.getByPhoto`, `photoAlignment.getByPair`,
 * `document.listByProperty`, `device.listByProperty`, `contact.listByProperty`, `hint.isSeen`) from
 * fixed lists. The lists
 * stand for what a repository returns: they come back in the order given, so a test passes them in
 * the stored order (`sortOrder`, for photos `takenAt`, for markings and distances `createdAt`) with
 * no row from the trash, as `home-core` reads them. No other repository or method exists, and
 * `newId` throws, so a test that needs more fails loudly.
 * Outside `__tests__/`, because Jest runs every file there as a test file. Import it from tests
 * only. Synthetic data only.
 */
import type {
  Annotation,
  AnnotationListEntry,
  Calibration,
  Contact,
  Device,
  Document,
  EntityId,
  Floor,
  HintKey,
  InvalidAnnotationEntry,
  Measurement,
  Photo,
  PhotoAlignment,
  Property,
  Room,
  Wall,
} from '@nordbrise/home-core';

import type { DataAccess } from '../services/data-access/data-access';
import type { Repositories } from '../services/data-access/guarded-repositories';

/** A fixed millisecond timestamp for the synthetic rows. */
const SYNTHETIC_TIME = 1_764_000_000_000;

/** The Floor of a synthetic Room when the test names none. */
const SYNTHETIC_FLOOR_ID = '01900000-0000-7000-8000-00000000f100';

/** An active synthetic Property without address and cover photo. */
export function syntheticProperty(id: EntityId, name: string): Property {
  return {
    id,
    name,
    address: null,
    coverPhotoId: null,
    createdAt: SYNTHETIC_TIME,
    updatedAt: SYNTHETIC_TIME,
    deletedAt: null,
  };
}

/** An active synthetic Floor of the Property `propertyId` at position `sortOrder`. */
export function syntheticFloor(
  id: EntityId,
  propertyId: EntityId,
  name: string,
  sortOrder: number,
): Floor {
  return {
    id,
    propertyId,
    name,
    sortOrder,
    createdAt: SYNTHETIC_TIME,
    updatedAt: SYNTHETIC_TIME,
    deletedAt: null,
  };
}

/** An active synthetic Room on the Floor `floorId` (a synthetic one if not given). */
export function syntheticRoom(id: EntityId, name: string, floorId = SYNTHETIC_FLOOR_ID): Room {
  return {
    id,
    floorId,
    name,
    notes: null,
    sortOrder: 0,
    createdAt: SYNTHETIC_TIME,
    updatedAt: SYNTHETIC_TIME,
    deletedAt: null,
  };
}

/** An active synthetic Wall in the Room `roomId`. */
export function syntheticWall(id: EntityId, roomId: EntityId, name: string): Wall {
  return {
    id,
    roomId,
    name,
    widthCm: null,
    heightCm: null,
    createdAt: SYNTHETIC_TIME,
    updatedAt: SYNTHETIC_TIME,
    deletedAt: null,
  };
}

/** The synthetic Property of a synthetic Photo. */
const SYNTHETIC_PROPERTY_ID = '01900000-0000-7000-8000-00000000f000';

/** The synthetic Room of a synthetic Photo. */
const SYNTHETIC_ROOM_ID = '01900000-0000-7000-8000-00000000f200';

/**
 * An active synthetic Photo of the Wall `wallId` (a room or property photo for `null`), taken at
 * the synthetic time, with its file at `photo/<id>.jpg`; `fields` overrides any of its values.
 */
export function syntheticPhoto(
  id: EntityId,
  wallId: EntityId | null,
  fields: Partial<Omit<Photo, 'id' | 'wallId'>> = {},
): Photo {
  return {
    id,
    propertyId: SYNTHETIC_PROPERTY_ID,
    roomId: wallId === null ? null : SYNTHETIC_ROOM_ID,
    wallId,
    filePath: `photo/${id}.jpg`,
    widthPx: 1600,
    heightPx: 1200,
    stage: 'shell',
    takenAt: SYNTHETIC_TIME,
    note: null,
    createdAt: SYNTHETIC_TIME,
    updatedAt: SYNTHETIC_TIME,
    deletedAt: null,
    ...fields,
  };
}

/** An active synthetic Document of `propertyId`: kind `other`, everything optional unknown. */
export function syntheticDocument(
  id: EntityId,
  propertyId: EntityId,
  fields: Partial<Omit<Document, 'id' | 'propertyId'>> = {},
): Document {
  return {
    id,
    propertyId,
    roomId: null,
    deviceId: null,
    contactId: null,
    title: 'Dokument',
    kind: 'other',
    vendor: null,
    date: null,
    amountCents: null,
    currency: 'EUR',
    warrantyUntil: null,
    filePath: `document/${id}.pdf`,
    fileType: 'pdf',
    createdAt: SYNTHETIC_TIME,
    updatedAt: SYNTHETIC_TIME,
    deletedAt: null,
    ...fields,
  };
}

/** An active synthetic Device of `propertyId` in the Room `roomId` (`null` for none). */
export function syntheticDevice(
  id: EntityId,
  propertyId: EntityId,
  name: string,
  roomId: EntityId | null,
): Device {
  return {
    id,
    propertyId,
    roomId,
    contactId: null,
    name,
    manufacturer: null,
    model: null,
    serialNumber: null,
    installedAt: null,
    note: null,
    createdAt: SYNTHETIC_TIME,
    updatedAt: SYNTHETIC_TIME,
    deletedAt: null,
  };
}

/** An active synthetic Contact for all Properties; `fields` overrides any of its values. */
export function syntheticContact(
  id: EntityId,
  name: string,
  fields: Partial<Omit<Contact, 'id' | 'name'>> = {},
): Contact {
  return {
    id,
    propertyId: null,
    name,
    company: null,
    trade: 'other',
    phone: null,
    email: null,
    website: null,
    note: null,
    createdAt: SYNTHETIC_TIME,
    updatedAt: SYNTHETIC_TIME,
    deletedAt: null,
    ...fields,
  };
}

/** What the fake repositories hold. */
export interface FakeReadData {
  readonly properties?: readonly Property[];
  readonly floors?: readonly Floor[];
  readonly rooms?: readonly Room[];
  readonly walls?: readonly Wall[];
  /** In the stored order (`takenAt`, `createdAt`, `id`), as `listByWall` returns them. */
  readonly photos?: readonly Photo[];
  /** In the stored order (`createdAt`, `id`), as `listByPhoto` returns them. */
  readonly annotations?: readonly FakeAnnotationEntry[];
  /** In the stored order (`createdAt`, `id`), as `listByAnnotation` returns them. */
  readonly measurements?: readonly Measurement[];
  /** The active reference measures, at most one per Photo, as `getByPhoto` returns them. */
  readonly calibrations?: readonly Calibration[];
  /** The active alignments, at most one per ordered pair, as `getByPair` returns them. */
  readonly alignments?: readonly PhotoAlignment[];
  /** In the stored order (newest `date` first, without a date last), as `listByProperty` returns. */
  readonly documents?: readonly Document[];
  /** In the stored order (`createdAt`, `id`), as `listByProperty` returns them. */
  readonly devices?: readonly Device[];
  /** In the stored order (`createdAt`, `id`), those for all Properties included. */
  readonly contacts?: readonly Contact[];
  /** The hints already seen on the device; by default none, as on a fresh install. */
  readonly seenHints?: readonly HintKey[];
}

/**
 * A marking of the fake: a valid entry as `listByPhoto` returns it, or a broken one with the Photo
 * it lies on beside it (the repository's broken entry carries no Photo).
 */
export type FakeAnnotationEntry =
  | Extract<AnnotationListEntry, { readonly status: 'valid' }>
  | (InvalidAnnotationEntry & { readonly photoId: EntityId });

/** The Photo an entry of `FakeReadData.annotations` lies on. */
function photoOf(entry: FakeAnnotationEntry): EntityId {
  return entry.status === 'valid' ? entry.annotation.photoId : entry.photoId;
}

/** A synthetic red power line from the left to the right edge, halfway down the Photo. */
export function syntheticAnnotation(
  id: EntityId,
  photoId: EntityId,
  fields: Partial<Omit<Annotation, 'id' | 'photoId'>> = {},
): Annotation {
  return {
    id,
    photoId,
    kind: 'line',
    utilityType: 'power',
    points: [
      { x: 0, y: 0.5 },
      { x: 1, y: 0.5 },
    ],
    label: null,
    note: null,
    sourceAnnotationId: null,
    isTransferred: false,
    createdAt: SYNTHETIC_TIME,
    updatedAt: SYNTHETIC_TIME,
    deletedAt: null,
    ...fields,
  };
}

/** A `ready` data access over `data`. */
export function fakeReadAccess(data: FakeReadData): DataAccess {
  const notFaked = (): never => {
    throw new Error('not faked: fakeReadAccess answers only the reads listed in its doc comment');
  };
  const repositories = {
    property: { list: () => data.properties ?? [] },
    floor: {
      findById: (id: EntityId) => data.floors?.find((floor) => floor.id === id) ?? null,
      listByProperty: (propertyId: EntityId) =>
        (data.floors ?? []).filter((floor) => floor.propertyId === propertyId),
    },
    room: {
      findById: (id: EntityId) => data.rooms?.find((room) => room.id === id) ?? null,
      listByFloor: (floorId: EntityId) =>
        (data.rooms ?? []).filter((room) => room.floorId === floorId),
    },
    wall: {
      findById: (id: EntityId) => data.walls?.find((wall) => wall.id === id) ?? null,
      listByRoom: (roomId: EntityId) => (data.walls ?? []).filter((wall) => wall.roomId === roomId),
    },
    photo: {
      findById: (id: EntityId) => data.photos?.find((photo) => photo.id === id) ?? null,
      listByWall: (wallId: EntityId) =>
        (data.photos ?? []).filter((photo) => photo.wallId === wallId),
    },
    annotation: {
      listByPhoto: (photoId: EntityId) =>
        (data.annotations ?? []).filter((entry) => photoOf(entry) === photoId),
    },
    measurement: {
      listByAnnotation: (annotationId: EntityId) =>
        (data.measurements ?? []).filter((entry) => entry.annotationId === annotationId),
    },
    calibration: {
      getByPhoto: (photoId: EntityId) =>
        data.calibrations?.find((calibration) => calibration.photoId === photoId) ?? null,
    },
    photoAlignment: {
      getByPair: (basePhotoId: EntityId, overlayPhotoId: EntityId) =>
        data.alignments?.find(
          (alignment) =>
            alignment.basePhotoId === basePhotoId && alignment.overlayPhotoId === overlayPhotoId,
        ) ?? null,
    },
    document: {
      listByProperty: (propertyId: EntityId) =>
        (data.documents ?? []).filter((document) => document.propertyId === propertyId),
    },
    device: {
      listByProperty: (propertyId: EntityId) =>
        (data.devices ?? []).filter((device) => device.propertyId === propertyId),
    },
    contact: {
      listByProperty: (propertyId: EntityId) =>
        (data.contacts ?? []).filter(
          (contact) => contact.propertyId === null || contact.propertyId === propertyId,
        ),
    },
    hint: { isSeen: (key: HintKey) => data.seenHints?.includes(key) ?? false },
  };
  return {
    kind: 'ready',
    // Only the listed reads exist; the cast is the point of a partial fake.
    repositories: repositories as unknown as Repositories,
    newId: notFaked,
  };
}
