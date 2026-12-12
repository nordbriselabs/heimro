/**
 * The timeline tables of migration 0003: event and its links to photos, materials and documents
 * (spec → "Data model", "Field types and conventions", "Indexes"; F10; D4 on #40). They are
 * created in M1 already, so F10 needs no migration of existing data (spec → "Data model").
 *
 * Like `tables.ts`, `drawing.ts` and `records.ts`: every foreign key keeps Drizzle's default
 * `ON UPDATE no action ON DELETE no action`, so the database never deletes or nulls a row by
 * itself; how the soft-delete cascade (#55) and the purge (#105) treat these references is
 * designed there. There are no CHECK constraints (ADR-0011, point 10; #31): the `enum` options
 * only type the column.
 *
 * The links are n:m tables of their own instead of a `parent_type` column (spec → "Data model").
 * Each link keeps its own UUID and sync fields, and a partial unique index allows at most one
 * active link per pair (#40). Each link table also keeps a plain index on `event_id`: the unique
 * index leads with it, but a partial index cannot serve the foreign key lookup SQLite makes when
 * a referenced row is deleted, which has no `deleted_at` condition.
 */
import { isNull } from 'drizzle-orm';
import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { EVENT_KINDS } from '../entities/event';
import { CURRENCIES } from '../entities/money';
import { idColumn, syncTimestamps, trashGroupColumn } from './columns';
import { contact, document, material } from './records';
import { photo, property, room, wall } from './tables';

/**
 * Spec entity Event: one entry of the renovation timeline (F10). It always carries `property_id`;
 * the most specific of `wall_id`, `room_id` and `property_id` decides where it belongs. The
 * repository (M7) checks the chain as for Photo, so a wall event also carries its room.
 * `maintenance_task_id` follows in M8 as a nullable `ADD COLUMN` (spec → "Data model").
 *
 * Named after its table like every table export; it shadows the DOM global `event` only where it
 * is imported, and home-core has no DOM.
 */
export const event = sqliteTable(
  'event',
  {
    id: idColumn(),
    propertyId: text('property_id')
      .notNull()
      .references(() => property.id),
    roomId: text('room_id').references(() => room.id),
    wallId: text('wall_id').references(() => wall.id),
    title: text('title').notNull(),
    kind: text('kind', { enum: EVENT_KINDS }).notNull(),
    /** A calendar day, TEXT `YYYY-MM-DD` (spec → "Field types and conventions"). */
    startedOn: text('started_on').notNull(),
    /** A calendar day, TEXT `YYYY-MM-DD`: the last day of a period (F10, "date or period"). */
    endedOn: text('ended_on'),
    /** The cost in cents, in `currency` (spec → "Field types and conventions"). */
    costCents: integer('cost_cents', { mode: 'number' }),
    /** Next to `cost_cents`; the stored default `'EUR'` is fixed by #40. */
    currency: text('currency', { enum: CURRENCIES }).notNull().default('EUR'),
    /** The contractor (F9). */
    contactId: text('contact_id').references(() => contact.id),
    note: text('note'),
    ...syncTimestamps(),
    ...trashGroupColumn(),
  },
  (table) => [
    index('event_property_id_idx').on(table.propertyId),
    index('event_room_id_idx').on(table.roomId),
    index('event_wall_id_idx').on(table.wallId),
    index('event_contact_id_idx').on(table.contactId),
    index('event_updated_at_idx').on(table.updatedAt),
    // The timeline per property: newest first, filtered by year (F10).
    index('event_property_id_started_on_active_idx')
      .on(table.propertyId, table.startedOn)
      .where(isNull(table.deletedAt)),
    // The timeline and the cost overview per room (F10).
    index('event_room_id_started_on_active_idx')
      .on(table.roomId, table.startedOn)
      .where(isNull(table.deletedAt)),
  ],
);

/** Spec entity EventPhoto: links a photo to an event (F10). */
export const eventPhoto = sqliteTable(
  'event_photo',
  {
    id: idColumn(),
    eventId: text('event_id')
      .notNull()
      .references(() => event.id),
    photoId: text('photo_id')
      .notNull()
      .references(() => photo.id),
    ...syncTimestamps(),
    ...trashGroupColumn(),
  },
  (table) => [
    index('event_photo_event_id_idx').on(table.eventId),
    index('event_photo_photo_id_idx').on(table.photoId),
    index('event_photo_updated_at_idx').on(table.updatedAt),
    uniqueIndex('event_photo_event_id_photo_id_active_unique_idx')
      .on(table.eventId, table.photoId)
      .where(isNull(table.deletedAt)),
  ],
);

/** Spec entity EventMaterial: links a material to an event (F10). */
export const eventMaterial = sqliteTable(
  'event_material',
  {
    id: idColumn(),
    eventId: text('event_id')
      .notNull()
      .references(() => event.id),
    materialId: text('material_id')
      .notNull()
      .references(() => material.id),
    ...syncTimestamps(),
    ...trashGroupColumn(),
  },
  (table) => [
    index('event_material_event_id_idx').on(table.eventId),
    index('event_material_material_id_idx').on(table.materialId),
    index('event_material_updated_at_idx').on(table.updatedAt),
    uniqueIndex('event_material_event_id_material_id_active_unique_idx')
      .on(table.eventId, table.materialId)
      .where(isNull(table.deletedAt)),
  ],
);

/** Spec entity EventDocument: links a document to an event (F10). */
export const eventDocument = sqliteTable(
  'event_document',
  {
    id: idColumn(),
    eventId: text('event_id')
      .notNull()
      .references(() => event.id),
    documentId: text('document_id')
      .notNull()
      .references(() => document.id),
    ...syncTimestamps(),
    ...trashGroupColumn(),
  },
  (table) => [
    index('event_document_event_id_idx').on(table.eventId),
    index('event_document_document_id_idx').on(table.documentId),
    index('event_document_updated_at_idx').on(table.updatedAt),
    uniqueIndex('event_document_event_id_document_id_active_unique_idx')
      .on(table.eventId, table.documentId)
      .where(isNull(table.deletedAt)),
  ],
);
