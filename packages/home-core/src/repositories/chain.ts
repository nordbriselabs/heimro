/**
 * The chain checks of property → floor → room → wall (spec → "Data model": the repositories check
 * that the chain is consistent; ADR-0004). A create or reorder below a row first checks, in its
 * own write transaction, that the row and every row above it up to the Property are there and not
 * in the trash. So nothing is created or reordered below a row in the trash, even if the data was
 * inconsistent once (an active Floor below a Property in the trash). An `update` checks only the
 * row itself (`updateEntity`), as the Floor's has since #100.
 *
 * Each check starts at the row the caller names and walks up through the parent IDs stored in the
 * rows, so the first row that fails decides the error. Every read goes through `readActiveRow`,
 * whose write lock keeps the answer until COMMIT; there is no second read logic.
 *
 * A row that copies parent IDs checks them with `requireActiveAssignment` (Photo and Device; later
 * Event): on top of the walk, each copied ID must equal the one the stored chain leads to
 * (`assignment-mismatch`). Document adds its Device (`requireActiveDocumentAssignment`); Material's
 * room and wall without a Property need a check of their own. No `update` changes a copied parent
 * ID; a Device changes its Room only through `DeviceRepository.setRoom` and `change`, and a Document
 * its Room and Device only through `DocumentRepository.setAssignment` and `change`. They run the same
 * check again (each `change` for a new Room or Device only).
 */
import { DatabaseError } from '../database/errors';
import type { Floor } from '../entities/floor';
import type { Property } from '../entities/property';
import type { Room } from '../entities/room';
import { readActiveRow } from '../store/entity-writes';
import type { Writer } from '../store/transaction';
import type { EntityId, SyncedEntity } from '../sync';

/** The column of a copied Room ID, in every table that copies one. */
const ROOM_ID_COLUMN = 'room_id';

/** The column of a copied Property ID, in every table that copies one. */
const PROPERTY_ID_COLUMN = 'property_id';

/**
 * The parent IDs a row copies (spec → "Data model"): always its Property, optionally a Room and
 * a Wall of that Room. The most specific one set decides where the row belongs.
 */
export interface ParentAssignment {
  readonly propertyId: EntityId;
  readonly roomId: EntityId | null;
  readonly wallId: EntityId | null;
}

/**
 * The Property `propertyId` is there and not in the trash.
 *
 * @returns The Property as stored.
 * @throws {DatabaseError} `entity-not-found` or `entity-deleted` naming the `property`; the Writer
 *   stays usable. `write-failed` for a driver error.
 */
export function requireActiveProperty(writer: Writer, propertyId: EntityId): Property {
  return readActiveRow(writer, 'property', propertyId);
}

/**
 * The Floor `floorId` and its Property are there and not in the trash, checked in that order.
 *
 * @returns The Floor as stored.
 * @throws {DatabaseError} `entity-not-found` or `entity-deleted` naming the first row that fails,
 *   `floor` or `property`; the Writer stays usable. `write-failed` for a driver error.
 */
export function requireActiveFloor(writer: Writer, floorId: EntityId): Floor {
  const floor = readActiveRow(writer, 'floor', floorId);
  requireActiveProperty(writer, floor.propertyId);
  return floor;
}

/**
 * The Room `roomId`, its Floor and that Floor's Property are there and not in the trash, checked
 * in that order.
 *
 * @returns The Room as stored.
 * @throws {DatabaseError} `entity-not-found` or `entity-deleted` naming the first row that fails,
 *   `room`, `floor` or `property`; the Writer stays usable. `write-failed` for a driver error.
 */
export function requireActiveRoom(writer: Writer, roomId: EntityId): Room {
  const room = readActiveRow(writer, 'room', roomId);
  requireActiveFloor(writer, room.floorId);
  return room;
}

/**
 * The most specific parent of `assignment` and every row above it are there and not in the
 * trash, and every copied parent ID equals the one the stored chain leads to (spec → "Data
 * model"; the #54 rule: `wall.room_id` is `roomId`, and the Property reached through the Room's
 * Floor is `propertyId`). Checked from the most specific parent up, so the first row that fails
 * decides: wall active → its room is `roomId` → room active → floor active → its property is
 * `propertyId` → property active. A wall without its room (`wallId` set, `roomId` null) disagrees
 * with the chain too. IDs compare as stored strings, so parents with IDs in older formats pass.
 *
 * @param entity The table being written, for `assignment-mismatch`.
 * @throws {DatabaseError} `entity-not-found` or `entity-deleted` naming the first row that fails,
 *   `wall`, `room`, `floor` or `property`; `assignment-mismatch` naming `entity` and the column
 *   whose ID disagrees, `room_id` or `property_id`. The Writer stays usable after each.
 *   `write-failed` for a driver error.
 */
export function requireActiveAssignment(
  writer: Writer,
  entity: SyncedEntity,
  assignment: ParentAssignment,
): void {
  const { propertyId, roomId, wallId } = assignment;
  if (wallId !== null) {
    const wall = readActiveRow(writer, 'wall', wallId);
    if (wall.roomId !== roomId) throw assignmentMismatch(entity, ROOM_ID_COLUMN);
  }
  if (roomId !== null) {
    const room = readActiveRow(writer, 'room', roomId);
    const floor = readActiveRow(writer, 'floor', room.floorId);
    if (floor.propertyId !== propertyId) throw assignmentMismatch(entity, PROPERTY_ID_COLUMN);
  }
  requireActiveProperty(writer, propertyId);
}

/** The parent IDs a Document copies: always its Property, optionally a Room and a Device. */
export interface DocumentParents {
  readonly propertyId: EntityId;
  readonly roomId: EntityId | null;
  readonly deviceId: EntityId | null;
}

/**
 * `requireActiveAssignment` for a Document, with its Device on top: the Device is there and not in
 * the trash, belongs to `propertyId`, and stands in exactly `roomId` (both `null` for a Device
 * without a Room). Checked in that order, then the Room and every row above it. So a Document of a
 * Device always carries that Device's Room, and the Room's list shows it.
 *
 * @throws {DatabaseError} `entity-not-found` or `entity-deleted` naming the first row that fails,
 *   `device`, `room`, `floor` or `property`; `assignment-mismatch` naming `document` and the column
 *   whose ID disagrees, `property_id` or `room_id`. The Writer stays usable after each.
 *   `write-failed` for a driver error.
 */
export function requireActiveDocumentAssignment(writer: Writer, parents: DocumentParents): void {
  const { propertyId, roomId, deviceId } = parents;
  if (deviceId !== null) {
    const device = readActiveRow(writer, 'device', deviceId);
    if (device.propertyId !== propertyId) throw assignmentMismatch('document', PROPERTY_ID_COLUMN);
    if (device.roomId !== roomId) throw assignmentMismatch('document', ROOM_ID_COLUMN);
  }
  requireActiveAssignment(writer, 'document', { propertyId, roomId, wallId: null });
}

/**
 * `assignment-mismatch` for `column` of `entity`; no ID and no value. Also used by links that
 * cross a Property and need a check of their own, such as `property.cover_photo_id`.
 */
export function assignmentMismatch(entity: SyncedEntity, column: string): DatabaseError {
  return new DatabaseError({ code: 'assignment-mismatch', entity, column });
}
