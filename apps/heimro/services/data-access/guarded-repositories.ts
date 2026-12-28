/**
 * The repositories the screens use (spec F1): those of `home-core` over the started database,
 * each write first asking the data lock whether a restore or the writing of support data blocks
 * writes (ADR-0012 R0: "every write is blocked (repositories and file service refuse)"; §6). Reads
 * never wait for the data lock: they change nothing, and a restore swaps the database only after
 * its commit point. After a `rollback-failed` every call is refused until a restart (#403), and once
 * the app holds another database, every call on the old repositories is refused (#304).
 */
import {
  createAnnotationRepository,
  createCalibrationRepository,
  createContactRepository,
  createDeviceRepository,
  createDocumentRepository,
  createFloorRepository,
  createHintRepository,
  createMeasurementRepository,
  createPhotoAlignmentRepository,
  createPhotoRepository,
  createPropertyRepository,
  createRoomRepository,
  createTrashRepository,
  createWallRepository,
  DatabaseError,
  type AnnotationRepository,
  type CalibrationRepository,
  type ContactRepository,
  type DeviceRepository,
  type DocumentRepository,
  type FloorRepository,
  type HintRepository,
  type MeasurementRepository,
  type PhotoAlignmentRepository,
  type PhotoRepository,
  type PropertyRepository,
  type RepositoryContext,
  type RoomRepository,
  type TrashRepository,
  type WallRepository,
} from '@nordbrise/home-core';

import type { DataLock } from '../backup/data-lock';

/**
 * Every repository a screen may use: one per entity of F1, F2, F4 and F7, the Contacts, Devices
 * and Documents of F5 and F9, the trash, and the hints seen on this device.
 */
export interface Repositories {
  readonly property: PropertyRepository;
  readonly floor: FloorRepository;
  readonly room: RoomRepository;
  readonly wall: WallRepository;
  readonly photo: PhotoRepository;
  /** Contractors and companies (F9, #471). */
  readonly contact: ContactRepository;
  /** The devices of a home and its rooms (F5, #471). */
  readonly device: DeviceRepository;
  /** Quotes, contracts, invoices and manuals (F5, #471). */
  readonly document: DocumentRepository;
  /** The markings of a photo (F4, #219). */
  readonly annotation: AnnotationRepository;
  /** The distances of a marking to floor, ceiling or a wall edge (F4, #224). */
  readonly measurement: MeasurementRepository;
  /** The reference measure of a photo (F4, #223). */
  readonly calibration: CalibrationRepository;
  /** How an overlay photo lies on a base photo of the same wall (F7, ADR-0043, #252). */
  readonly photoAlignment: PhotoAlignmentRepository;
  /** Moves any cascade root to the trash with its cascade, and restores it (#1). */
  readonly trash: TrashRepository;
  /** Which one-time hints the user has closed on this device (`device_local`, #275). */
  readonly hint: HintRepository;
}

/** What the guard asks before every write: the app's data lock (`data-lock.ts`). */
export type WriteGate = Pick<DataLock, 'writesBlocked'>;

/**
 * A write was refused because an operation that blocks writes holds the data lock: a restore
 * (ADR-0012 R0–R12) or the writing of support data (§6). Thrown before the repository is called,
 * so nothing was written and no transaction was opened. The app maps it with
 * `repositoryErrorKeys` to a message that says to wait for that operation and save again.
 */
export class WritesBlockedError extends Error {
  override readonly name = 'WritesBlockedError';
  readonly code = 'writesBlocked';

  constructor() {
    super('an operation that blocks writes holds the data lock; writes are refused until it ends');
  }
}

/**
 * Every repository call after a `rollback-failed` was refused: the connection may still be inside
 * the transaction whose ROLLBACK failed, so the database may hold part of it, and home-core asks
 * the app to close the connection, never write on it again and ask for a full restart
 * (`DatabaseErrorDetail` `rollback-failed`). Reads are refused too: the closed connection cannot
 * read, and before the close a read on it would show the half-written transaction as if it were
 * saved. Thrown before the repository is called, so the database is not touched. The app maps it
 * with `repositoryErrorKeys` to the restart message, without a button.
 */
export class RestartRequiredError extends Error {
  override readonly name = 'RestartRequiredError';
  readonly code = 'restartRequired';

  constructor() {
    super('a ROLLBACK failed on this connection; every call is refused until the app restarts');
  }
}

/**
 * A repository call was refused because the app no longer holds the database these repositories
 * were built over: a restore replaced it (#287), or a retry of the start did. A screen has new
 * repositories by then; the old ones can still be called by a flow that waited for a dialog. Reads
 * are refused too, so no flow asks about rows of the old database and then acts on the answer.
 * Thrown before the repository is called, so nothing was written, neither to the old nor to the new
 * database. The app maps it with `repositoryErrorKeys` to a message without a button.
 */
export class DataReplacedError extends Error {
  override readonly name = 'DataReplacedError';
  readonly code = 'dataReplaced';

  constructor() {
    super('the app holds another database now; calls on the old repositories are refused');
  }
}

/**
 * What the database slot says about the database of these repositories: it is the one the app holds
 * (`current`), it is not (`replaced`), or the slot asks for a restart (`restart-required`).
 */
export type ConnectionState = 'current' | 'replaced' | 'restart-required';

/** What the guard needs besides the repositories. */
export interface RepositoryGuards {
  /** Asked before every write: refuses it while a restore or support data writing runs. */
  readonly gate: WriteGate;
  /** Asked before every call: refuses it once the app no longer holds this database. */
  readonly connectionState: () => ConnectionState;
  /**
   * Called once, when a call threw `rollback-failed`, before that error reaches the caller: closes
   * the connection (home-core: "The app closes this connection"). Must not throw; if it does, the
   * guard drops that error and still throws `rollback-failed`, and it refuses every later call
   * whether the close worked or not.
   */
  readonly onRollbackFailed: () => void;
}

/** The repositories of `home-core` over `context`, every call guarded by `guards`. */
export function createGuardedRepositories(
  context: RepositoryContext,
  guards: RepositoryGuards,
): Repositories {
  return guardRepositories(
    {
      property: createPropertyRepository(context),
      floor: createFloorRepository(context),
      room: createRoomRepository(context),
      wall: createWallRepository(context),
      photo: createPhotoRepository(context),
      contact: createContactRepository(context),
      device: createDeviceRepository(context),
      document: createDocumentRepository(context),
      annotation: createAnnotationRepository(context),
      measurement: createMeasurementRepository(context),
      calibration: createCalibrationRepository(context),
      photoAlignment: createPhotoAlignmentRepository(context),
      trash: createTrashRepository(context),
      hint: createHintRepository(context),
    },
    guards,
  );
}

/**
 * Proxy: `repositories` with every write refused while `guards.gate` blocks writes, and every call
 * refused once any call threw `rollback-failed` – app-wide, since all screens share these
 * repositories, until a new start builds new ones over a new connection. Each repository is
 * wrapped method by method in an object typed as its interface, so a method that `home-core` adds
 * later fails the type check here until it is sorted into read or write.
 */
export function guardRepositories(
  repositories: Repositories,
  guards: RepositoryGuards,
): Repositories {
  const guard = createCallGuard(guards);
  return {
    property: guardProperty(repositories.property, guard),
    floor: guardFloor(repositories.floor, guard),
    room: guardRoom(repositories.room, guard),
    wall: guardWall(repositories.wall, guard),
    photo: guardPhoto(repositories.photo, guard),
    contact: guardContact(repositories.contact, guard),
    device: guardDevice(repositories.device, guard),
    document: guardDocument(repositories.document, guard),
    annotation: guardAnnotation(repositories.annotation, guard),
    measurement: guardMeasurement(repositories.measurement, guard),
    calibration: guardCalibration(repositories.calibration, guard),
    photoAlignment: guardPhotoAlignment(repositories.photoAlignment, guard),
    trash: guardTrash(repositories.trash, guard),
    hint: guardHint(repositories.hint, guard),
  };
}

/** Runs a repository call through the guard's checks; see `createCallGuard`. */
interface CallGuard {
  /** Runs `call` unless a `rollback-failed` stopped the connection or the app holds another one. */
  read<T>(call: () => T): T;
  /** Like `read`, and refuses while the data lock blocks writes. */
  write<T>(call: () => T): T;
}

/**
 * The guard's state: whether a call threw `rollback-failed`. Checked first, so a restart request
 * wins over a waiting restore. Set before `onRollbackFailed` runs, so even a call made from it is
 * refused.
 */
function createCallGuard({ gate, connectionState, onRollbackFailed }: RepositoryGuards): CallGuard {
  let rollbackFailed = false;
  const run = <T>(call: () => T): T => {
    if (rollbackFailed) throw new RestartRequiredError();
    const state = connectionState();
    if (state === 'restart-required') throw new RestartRequiredError();
    if (state === 'replaced') throw new DataReplacedError();
    try {
      return call();
    } catch (error: unknown) {
      if (isRollbackFailed(error)) {
        rollbackFailed = true;
        runHandlerKeepingError(onRollbackFailed);
      }
      throw error;
    }
  };
  return {
    read: run,
    write: (call) =>
      run(() => {
        if (gate.writesBlocked()) throw new WritesBlockedError();
        return call();
      }),
  };
}

/**
 * Runs `onRollbackFailed` so that a handler that throws, against its contract, can never replace
 * the `rollback-failed` error: the caller must still see that error and show the restart message.
 * What the handler throws is dropped on purpose – the guard is already closed, so nothing reads or
 * writes on the connection, and the handler reports its own failures (`closeAfterRollbackFailed`).
 */
function runHandlerKeepingError(onRollbackFailed: () => void): void {
  try {
    onRollbackFailed();
  } catch {
    // Dropped on purpose (see above): the original error is the one the caller needs.
  }
}

function isRollbackFailed(error: unknown): boolean {
  return error instanceof DatabaseError && error.detail.code === 'rollback-failed';
}

function guardProperty(repository: PropertyRepository, guard: CallGuard): PropertyRepository {
  return {
    findById: (id) => guard.read(() => repository.findById(id)),
    list: () => guard.read(() => repository.list()),
    create: (id, input) => guard.write(() => repository.create(id, input)),
    createWithFloors: (id, input) => guard.write(() => repository.createWithFloors(id, input)),
    update: (id, patch) => guard.write(() => repository.update(id, patch)),
  };
}

function guardFloor(repository: FloorRepository, guard: CallGuard): FloorRepository {
  return {
    findById: (id) => guard.read(() => repository.findById(id)),
    listByProperty: (propertyId) => guard.read(() => repository.listByProperty(propertyId)),
    create: (id, input) => guard.write(() => repository.create(id, input)),
    update: (id, patch) => guard.write(() => repository.update(id, patch)),
    reorder: (propertyId, floorIds) => guard.write(() => repository.reorder(propertyId, floorIds)),
  };
}

function guardRoom(repository: RoomRepository, guard: CallGuard): RoomRepository {
  return {
    findById: (id) => guard.read(() => repository.findById(id)),
    listByFloor: (floorId) => guard.read(() => repository.listByFloor(floorId)),
    create: (id, input) => guard.write(() => repository.create(id, input)),
    update: (id, patch) => guard.write(() => repository.update(id, patch)),
    reorder: (floorId, roomIds) => guard.write(() => repository.reorder(floorId, roomIds)),
  };
}

function guardWall(repository: WallRepository, guard: CallGuard): WallRepository {
  return {
    findById: (id) => guard.read(() => repository.findById(id)),
    listByRoom: (roomId) => guard.read(() => repository.listByRoom(roomId)),
    findLastUsed: () => guard.read(() => repository.findLastUsed()),
    create: (id, input) => guard.write(() => repository.create(id, input)),
    update: (id, patch) => guard.write(() => repository.update(id, patch)),
    countCascade: (id) => guard.read(() => repository.countCascade(id)),
    moveToTrash: (id) => guard.write(() => repository.moveToTrash(id)),
    restore: (id) => guard.write(() => repository.restore(id)),
  };
}

function guardPhoto(repository: PhotoRepository, guard: CallGuard): PhotoRepository {
  return {
    findById: (id) => guard.read(() => repository.findById(id)),
    listByProperty: (propertyId) => guard.read(() => repository.listByProperty(propertyId)),
    listByRoom: (roomId) => guard.read(() => repository.listByRoom(roomId)),
    listByWall: (wallId) => guard.read(() => repository.listByWall(wallId)),
    listWallSummariesByRoom: (roomId) =>
      guard.read(() => repository.listWallSummariesByRoom(roomId)),
    create: (id, input) => guard.write(() => repository.create(id, input)),
    update: (id, patch) => guard.write(() => repository.update(id, patch)),
    setCoverPhoto: (propertyId, photoId) =>
      guard.write(() => repository.setCoverPhoto(propertyId, photoId)),
    countCascade: (id) => guard.read(() => repository.countCascade(id)),
    moveToTrash: (id) => guard.write(() => repository.moveToTrash(id)),
    restore: (id) => guard.write(() => repository.restore(id)),
  };
}

function guardContact(repository: ContactRepository, guard: CallGuard): ContactRepository {
  return {
    findById: (id) => guard.read(() => repository.findById(id)),
    listByProperty: (propertyId) => guard.read(() => repository.listByProperty(propertyId)),
    create: (id, input) => guard.write(() => repository.create(id, input)),
    update: (id, patch) => guard.write(() => repository.update(id, patch)),
    countCascade: (id) => guard.read(() => repository.countCascade(id)),
    moveToTrash: (id) => guard.write(() => repository.moveToTrash(id)),
    restore: (id) => guard.write(() => repository.restore(id)),
  };
}

function guardDevice(repository: DeviceRepository, guard: CallGuard): DeviceRepository {
  return {
    findById: (id) => guard.read(() => repository.findById(id)),
    listByProperty: (propertyId) => guard.read(() => repository.listByProperty(propertyId)),
    listByRoom: (roomId) => guard.read(() => repository.listByRoom(roomId)),
    listByContact: (contactId) => guard.read(() => repository.listByContact(contactId)),
    create: (id, input) => guard.write(() => repository.create(id, input)),
    update: (id, patch) => guard.write(() => repository.update(id, patch)),
    change: (id, change) => guard.write(() => repository.change(id, change)),
    setRoom: (id, roomId) => guard.write(() => repository.setRoom(id, roomId)),
    setContact: (id, contactId) => guard.write(() => repository.setContact(id, contactId)),
    countCascade: (id) => guard.read(() => repository.countCascade(id)),
    moveToTrash: (id) => guard.write(() => repository.moveToTrash(id)),
    restore: (id) => guard.write(() => repository.restore(id)),
  };
}

function guardDocument(repository: DocumentRepository, guard: CallGuard): DocumentRepository {
  return {
    findById: (id) => guard.read(() => repository.findById(id)),
    listByProperty: (propertyId) => guard.read(() => repository.listByProperty(propertyId)),
    listByRoom: (roomId) => guard.read(() => repository.listByRoom(roomId)),
    listByDevice: (deviceId) => guard.read(() => repository.listByDevice(deviceId)),
    listByContact: (contactId) => guard.read(() => repository.listByContact(contactId)),
    sumInvoicesByContact: (contactId) =>
      guard.read(() => repository.sumInvoicesByContact(contactId)),
    create: (id, input) => guard.write(() => repository.create(id, input)),
    update: (id, patch) => guard.write(() => repository.update(id, patch)),
    change: (id, change) => guard.write(() => repository.change(id, change)),
    setAssignment: (id, assignment) => guard.write(() => repository.setAssignment(id, assignment)),
    setContact: (id, contactId) => guard.write(() => repository.setContact(id, contactId)),
    countCascade: (id) => guard.read(() => repository.countCascade(id)),
    moveToTrash: (id) => guard.write(() => repository.moveToTrash(id)),
    restore: (id) => guard.write(() => repository.restore(id)),
  };
}

function guardAnnotation(repository: AnnotationRepository, guard: CallGuard): AnnotationRepository {
  return {
    listByPhoto: (photoId) => guard.read(() => repository.listByPhoto(photoId)),
    create: (id, input) => guard.write(() => repository.create(id, input)),
    update: (id, patch) => guard.write(() => repository.update(id, patch)),
  };
}

function guardMeasurement(
  repository: MeasurementRepository,
  guard: CallGuard,
): MeasurementRepository {
  return {
    listByAnnotation: (annotationId) => guard.read(() => repository.listByAnnotation(annotationId)),
    create: (id, input) => guard.write(() => repository.create(id, input)),
    update: (id, patch) => guard.write(() => repository.update(id, patch)),
  };
}

function guardCalibration(
  repository: CalibrationRepository,
  guard: CallGuard,
): CalibrationRepository {
  return {
    getByPhoto: (photoId) => guard.read(() => repository.getByPhoto(photoId)),
    set: (id, input) => guard.write(() => repository.set(id, input)),
  };
}

function guardPhotoAlignment(
  repository: PhotoAlignmentRepository,
  guard: CallGuard,
): PhotoAlignmentRepository {
  return {
    getByPair: (basePhotoId, overlayPhotoId) =>
      guard.read(() => repository.getByPair(basePhotoId, overlayPhotoId)),
    set: (id, input) => guard.write(() => repository.set(id, input)),
    update: (id, patch) => guard.write(() => repository.update(id, patch)),
    transferAnnotations: (id, newId) =>
      guard.write(() => repository.transferAnnotations(id, newId)),
  };
}

/**
 * The preview of a cascade and the summary of a trash group only read; moving to the trash and
 * restoring write.
 */
function guardTrash(repository: TrashRepository, guard: CallGuard): TrashRepository {
  return {
    countCascade: (root) => guard.read(() => repository.countCascade(root)),
    moveToTrash: (root) => guard.write(() => repository.moveToTrash(root)),
    restore: (root) => guard.write(() => repository.restore(root)),
    describeGroup: (root) => guard.read(() => repository.describeGroup(root)),
    listGroups: () => guard.read(() => repository.listGroups()),
  };
}

function guardHint(repository: HintRepository, guard: CallGuard): HintRepository {
  return {
    isSeen: (key) => guard.read(() => repository.isSeen(key)),
    markSeen: (key) => guard.write(() => repository.markSeen(key)),
  };
}
