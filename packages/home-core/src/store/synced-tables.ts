/**
 * The Drizzle table of every synced entity (`SYNCED_ENTITIES`), by its stored `change_log.entity`
 * value. The write helpers pick the table from this allow-list, never from input.
 */
import type { SQLiteTable } from 'drizzle-orm/sqlite-core';
import { annotation, calibration, measurement, photoAlignment } from '../schema/drawing';
import { contact, device, document, material, reminder } from '../schema/records';
import { setting } from '../schema/setting';
import { floor, photo, property, room, wall } from '../schema/tables';
import { event, eventDocument, eventMaterial, eventPhoto } from '../schema/timeline';
import type { SyncedEntity } from '../sync';

/**
 * Each synced entity's table. `satisfies` makes the compiler refuse a missing or an extra entity;
 * a test checks that every key is its table's SQLite name.
 */
export const SYNCED_TABLES = Object.freeze({
  property,
  floor,
  room,
  wall,
  photo,
  annotation,
  measurement,
  calibration,
  photo_alignment: photoAlignment,
  material,
  device,
  document,
  reminder,
  contact,
  event,
  event_photo: eventPhoto,
  event_material: eventMaterial,
  event_document: eventDocument,
  setting,
} as const satisfies Record<SyncedEntity, SQLiteTable>);

/** The table of the synced entity `E`. */
export type SyncedTable<E extends SyncedEntity> = (typeof SYNCED_TABLES)[E];

/**
 * The field key of the trash group marker `trash_group_id` (ADR-0026, point 1), a column of every
 * synced table. Internal to home-core: it stays out of `SyncFields`, the entity interfaces and
 * every row the helpers and repositories hand out.
 */
export const TRASH_GROUP_KEY = 'trashGroupId';

/**
 * A row of the synced entity `E` as home-core hands it out: every column Drizzle selects except
 * the trash group marker (`TRASH_GROUP_KEY`). Distributes over a union of entities, so a row of
 * `'floor' | 'room'` is a Floor row or a Room row, as before the marker existed.
 */
export type SyncedRow<E extends SyncedEntity> = E extends SyncedEntity
  ? Omit<SyncedTable<E>['$inferSelect'], typeof TRASH_GROUP_KEY>
  : never;
