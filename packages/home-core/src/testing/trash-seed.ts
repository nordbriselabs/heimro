/**
 * Test-only: seeding rows and trash groups by raw SQL for the cascade, restore and purge tests
 * (ADR-0026). `photo_alignment` and `setting` cannot be written through the helpers before F7 and
 * M4 or M5 register their JSON schemas, and raw SQL also writes rows the helpers would refuse, so
 * the tests build every row by hand, `annotation` included; group markers
 * come from the cascade (`trash-cascade.ts`) or, for the purge tests and the damaged rows only
 * foreign data holds, by hand (`moveToTrash` below).
 * Works on every `SyncDatabase`, the expo-sqlite stand-in included. Synthetic data only; import it
 * from `*.test.ts`, never from source or `src/index.ts`.
 */
import { sql } from 'drizzle-orm';
import type { SyncDatabase } from '../database/types';
import { SYNCED_ENTITIES, type SyncedEntity } from '../sync';
import type { RawRow } from './upgrade-fixtures';

/** When the seeded rows were created: 2026-11-01T09:00:00.000Z. */
export const SEEDED_AT = Date.parse('2026-11-01T09:00:00.000Z');

/** When a seeded group went to the trash by default, one hour later. */
export const TRASHED_AT = SEEDED_AT + 3_600_000;

/**
 * Inserts `row` into `table` with `created_at` and `updated_at` = `SEEDED_AT`, active and without
 * a marker unless `row` says otherwise. The names are the test's own literals; values are bound.
 */
export function insertRow(db: SyncDatabase, table: SyncedEntity, row: RawRow): void {
  const full: RawRow = { created_at: SEEDED_AT, updated_at: SEEDED_AT, ...row };
  const columns = Object.keys(full).map((column) => sql.identifier(column));
  const values = Object.values(full).map((value) => sql`${value}`);
  db.run(
    sql`INSERT INTO ${sql.identifier(table)} (${sql.join(columns, sql`, `)}) VALUES (${sql.join(values, sql`, `)})`,
  );
}

/** Where a seeded row goes to the trash: its group marker and its `deleted_at`. */
export interface TrashPlacement {
  /** The `trash_group_id` to store: the root's `id`, or anything a damaged row may hold. */
  readonly marker: string | null;
  readonly deletedAt?: number;
}

/** Moves the row `id` of `table` to the trash as `placement` says, by hand (no cascade). */
export function moveToTrash(
  db: SyncDatabase,
  table: SyncedEntity,
  id: string,
  { marker, deletedAt = TRASHED_AT }: TrashPlacement,
): void {
  db.run(
    sql`UPDATE ${sql.identifier(table)} SET deleted_at = ${deletedAt}, updated_at = ${deletedAt}, trash_group_id = ${marker} WHERE id = ${id}`,
  );
}

/** Sets `column` of the row `id` of `table` to `value`, e.g. a cover photo after its photo. */
export function setColumn(
  db: SyncDatabase,
  table: SyncedEntity,
  id: string,
  column: string,
  value: string | null,
): void {
  db.run(
    sql`UPDATE ${sql.identifier(table)} SET ${sql.identifier(column)} = ${value} WHERE id = ${id}`,
  );
}

/** Every row of every synced table and of `change_log`, in rowid order: compare before and after. */
export function storedState(db: SyncDatabase): Record<string, readonly unknown[]> {
  return Object.fromEntries(
    [...SYNCED_ENTITIES, 'change_log'].map((table) => [
      table,
      db.all(sql`SELECT * FROM ${sql.identifier(table)} ORDER BY rowid`),
    ]),
  );
}

/** The row `id` of `table` as stored, or undefined. */
export function storedRow(
  db: SyncDatabase,
  table: SyncedEntity,
  id: string,
): Record<string, unknown> | undefined {
  const [row] = db.all<Record<string, unknown>>(
    sql`SELECT * FROM ${sql.identifier(table)} WHERE id = ${id}`,
  );
  return row;
}

/** One `change_log` entry without its sequential `id` and `device_id`. */
export interface LoggedChange {
  readonly entity: string;
  readonly entity_id: string;
  readonly op: string;
  readonly changed_fields: string | null;
  readonly changed_at: number;
}

/** The `change_log` entries in order. */
export function loggedChanges(db: SyncDatabase): LoggedChange[] {
  return db.all<LoggedChange>(
    sql`SELECT entity, entity_id, op, changed_fields, changed_at FROM change_log ORDER BY id`,
  );
}

/** A Property row. */
export const propertyRow = (id: string): RawRow => ({ id, name: 'Synthetic house' });

/** A Floor row of `propertyId`. */
export const floorRow = (id: string, propertyId: string): RawRow => ({
  id,
  property_id: propertyId,
  name: 'EG',
  sort_order: 0,
});

/** A Room row of `floorId`. */
export const roomRow = (id: string, floorId: string): RawRow => ({
  id,
  floor_id: floorId,
  name: 'Bad',
  sort_order: 0,
});

/** A Wall row of `roomId`. */
export const wallRow = (id: string, roomId: string): RawRow => ({
  id,
  room_id: roomId,
  name: 'Nordwand',
});

/** Where a Photo or another placed item sits. */
export interface Placement {
  readonly propertyId: string;
  readonly roomId?: string | null;
  readonly wallId?: string | null;
}

/** A Photo row with the stored path `photo/<id>.jpg` unless `filePath` is given. */
export const photoRow = (
  id: string,
  { propertyId, roomId = null, wallId = null }: Placement,
  filePath = `photo/${id}.jpg`,
): RawRow => ({
  id,
  property_id: propertyId,
  room_id: roomId,
  wall_id: wallId,
  file_path: filePath,
  width_px: 4032,
  height_px: 3024,
  stage: 'shell',
  taken_at: SEEDED_AT,
});

/** A Contact row, global unless `propertyId` is given. */
export const contactRow = (id: string, propertyId: string | null = null): RawRow => ({
  id,
  property_id: propertyId,
  name: 'Synthetic contact',
  trade: 'electrical',
});

/** A Device row. */
export const deviceRow = (
  id: string,
  { propertyId, roomId = null }: Placement,
  contactId: string | null = null,
): RawRow => ({
  id,
  property_id: propertyId,
  room_id: roomId,
  contact_id: contactId,
  name: 'Synthetic boiler',
});

/** A Document row with a vendor text, which a purge never clears. */
export const documentRow = (
  id: string,
  { propertyId, roomId = null }: Placement,
  contactId: string | null = null,
): RawRow => ({
  id,
  property_id: propertyId,
  room_id: roomId,
  contact_id: contactId,
  title: 'Synthetic invoice',
  vendor: 'Synthetic vendor',
  file_path: `document/${id}.pdf`,
  file_type: 'pdf',
});

/** A Material row in `roomId`. */
export const materialRow = (
  id: string,
  roomId: string,
  labelPhotoId: string | null = null,
): RawRow => ({ id, room_id: roomId, category: 'paint', label_photo_id: labelPhotoId });

/** An Annotation row on `photoId`; `points` holds synthetic JSON, written by raw SQL only. */
export const annotationRow = (
  id: string,
  photoId: string,
  sourceAnnotationId: string | null = null,
): RawRow => ({
  id,
  photo_id: photoId,
  kind: 'line',
  utility_type: 'power',
  points: '[]',
  source_annotation_id: sourceAnnotationId,
});

/** A Measurement row of `annotationId`. */
export const measurementRow = (id: string, annotationId: string): RawRow => ({
  id,
  annotation_id: annotationId,
  reference: 'floor',
  distance_cm: 30,
});

/** A Photo alignment row from `basePhotoId` to `overlayPhotoId`; JSON by raw SQL only. */
export const alignmentRow = (id: string, basePhotoId: string, overlayPhotoId: string): RawRow => ({
  id,
  base_photo_id: basePhotoId,
  overlay_photo_id: overlayPhotoId,
  transform: '[]',
  control_points: '[]',
  error_px: 1.5,
});

/** An Event row. */
export const eventRow = (id: string, propertyId: string): RawRow => ({
  id,
  property_id: propertyId,
  title: 'Synthetic renovation',
  kind: 'renovation',
  started_on: '2026-10-01',
});

/** An Event-Photo link row. */
export const eventPhotoRow = (id: string, eventId: string, photoId: string): RawRow => ({
  id,
  event_id: eventId,
  photo_id: photoId,
});

/** A Setting row; `value` holds synthetic JSON, written by raw SQL only. */
export const settingRow = (id: string): RawRow => ({
  id,
  key: 'synthetic.preference',
  value: '7',
});
