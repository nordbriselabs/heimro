/**
 * The entity tables of M1's first migration: property → floor → room → wall, and photo (spec →
 * "Data model", "Indexes"). One module, because `property.cover_photo_id` and `photo.property_id`
 * point at each other; two modules would import each other.
 *
 * Every foreign key keeps Drizzle's default `ON UPDATE no action ON DELETE no action`: rows are
 * never hard-deleted (ADR-0004), the repositories cascade soft deletes, and the 30-day purge must
 * fail loudly rather than let the database delete or null rows on its own. No CHECK constraints
 * (ADR-0011, point 10; #31): enum `enum` options only type the column.
 */
import { isNull } from 'drizzle-orm';
import { index, integer, sqliteTable, text, type AnySQLiteColumn } from 'drizzle-orm/sqlite-core';
import { PHOTO_STAGES } from '../entities/photo';
import { idColumn, syncTimestamps, trashGroupColumn } from './columns';

/** Spec entity Property; row type `Property`. */
export const property = sqliteTable(
  'property',
  {
    id: idColumn(),
    name: text('name').notNull(),
    address: text('address'),
    // Lazy and typed, because `photo` is declared below and references `property` itself.
    coverPhotoId: text('cover_photo_id').references((): AnySQLiteColumn => photo.id),
    ...syncTimestamps(),
    ...trashGroupColumn(),
  },
  (table) => [
    index('property_cover_photo_id_idx').on(table.coverPhotoId),
    index('property_updated_at_idx').on(table.updatedAt),
  ],
);

/** Spec entity Floor; row type `Floor`. */
export const floor = sqliteTable(
  'floor',
  {
    id: idColumn(),
    propertyId: text('property_id')
      .notNull()
      .references(() => property.id),
    name: text('name').notNull(),
    sortOrder: integer('sort_order', { mode: 'number' }).notNull(),
    ...syncTimestamps(),
    ...trashGroupColumn(),
  },
  (table) => [
    index('floor_property_id_idx').on(table.propertyId),
    index('floor_updated_at_idx').on(table.updatedAt),
    index('floor_property_id_sort_order_active_idx')
      .on(table.propertyId, table.sortOrder)
      .where(isNull(table.deletedAt)),
  ],
);

/** Spec entity Room; row type `Room`. */
export const room = sqliteTable(
  'room',
  {
    id: idColumn(),
    floorId: text('floor_id')
      .notNull()
      .references(() => floor.id),
    name: text('name').notNull(),
    notes: text('notes'),
    sortOrder: integer('sort_order', { mode: 'number' }).notNull(),
    ...syncTimestamps(),
    ...trashGroupColumn(),
  },
  (table) => [
    index('room_floor_id_idx').on(table.floorId),
    index('room_updated_at_idx').on(table.updatedAt),
    index('room_floor_id_sort_order_active_idx')
      .on(table.floorId, table.sortOrder)
      .where(isNull(table.deletedAt)),
  ],
);

/** Spec entity Wall; row type `Wall`. */
export const wall = sqliteTable(
  'wall',
  {
    id: idColumn(),
    roomId: text('room_id')
      .notNull()
      .references(() => room.id),
    name: text('name').notNull(),
    widthCm: integer('width_cm', { mode: 'number' }),
    heightCm: integer('height_cm', { mode: 'number' }),
    ...syncTimestamps(),
    ...trashGroupColumn(),
  },
  (table) => [
    index('wall_room_id_idx').on(table.roomId),
    index('wall_updated_at_idx').on(table.updatedAt),
    index('wall_room_id_active_idx').on(table.roomId).where(isNull(table.deletedAt)),
  ],
);

/**
 * Spec entity Photo. It always carries `property_id`; the most specific of `room_id` and
 * `wall_id` decides where it belongs, and the repository checks the chain is consistent.
 */
export const photo = sqliteTable(
  'photo',
  {
    id: idColumn(),
    propertyId: text('property_id')
      .notNull()
      .references(() => property.id),
    roomId: text('room_id').references(() => room.id),
    wallId: text('wall_id').references(() => wall.id),
    /** Relative to `files/` in the data folder (ADR-0011), never absolute. */
    filePath: text('file_path').notNull(),
    widthPx: integer('width_px', { mode: 'number' }).notNull(),
    heightPx: integer('height_px', { mode: 'number' }).notNull(),
    stage: text('stage', { enum: PHOTO_STAGES }).notNull(),
    /** A moment, ms UTC (spec → "Field types and conventions"). */
    takenAt: integer('taken_at', { mode: 'number' }).notNull(),
    note: text('note'),
    ...syncTimestamps(),
    ...trashGroupColumn(),
  },
  (table) => [
    index('photo_property_id_idx').on(table.propertyId),
    index('photo_room_id_idx').on(table.roomId),
    index('photo_wall_id_idx').on(table.wallId),
    index('photo_updated_at_idx').on(table.updatedAt),
    index('photo_wall_id_taken_at_active_idx')
      .on(table.wallId, table.takenAt)
      .where(isNull(table.deletedAt)),
    index('photo_room_id_taken_at_active_idx')
      .on(table.roomId, table.takenAt)
      .where(isNull(table.deletedAt)),
  ],
);
