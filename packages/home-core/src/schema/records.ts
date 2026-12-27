/**
 * The record tables of migration 0002: material, contact, device, document and reminder (spec →
 * "Data model", "Field types and conventions", "Indexes"; F3, F5, F9). Contact is created in M1
 * already, so F9 needs no migration of existing data (spec → "Data model").
 *
 * Like `tables.ts` and `drawing.ts`: every foreign key keeps Drizzle's default `ON UPDATE no
 * action ON DELETE no action` (the repositories cascade soft deletes and set a link to NULL
 * themselves, a purge deletes leaves first), and there are no CHECK constraints (ADR-0011, point
 * 10; #31): the `enum` options only type the column.
 *
 * Calendar days (`purchased_at`, `installed_at`, `date`, `warranty_until`, `remind_at`) are TEXT
 * `YYYY-MM-DD`, never ms timestamps, whatever their name says (spec → "Field types and
 * conventions"; #40): time zones must never shift a day. Money is INTEGER cents next to a
 * `currency` (`CURRENCIES`). The boolean `done` is `INTEGER NOT NULL DEFAULT 0` with the SQL
 * literal 0, and `quantity` is REAL, like the measures of `drawing.ts`.
 */
import { isNull, sql } from 'drizzle-orm';
import { index, integer, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { CONTACT_TRADES } from '../entities/contact';
import { DOCUMENT_FILE_TYPES, DOCUMENT_KINDS } from '../entities/document';
import { MATERIAL_CATEGORIES } from '../entities/material';
import { CURRENCIES } from '../entities/money';
import { idColumn, syncTimestamps, trashGroupColumn } from './columns';
import { photo, property, room, wall } from './tables';

/**
 * Spec entity Material: paint, tile, flooring … of a room (F3). It always belongs to a room and
 * optionally to a wall of that room; the repository checks the wall belongs to the room.
 */
export const material = sqliteTable(
  'material',
  {
    id: idColumn(),
    roomId: text('room_id')
      .notNull()
      .references(() => room.id),
    wallId: text('wall_id').references(() => wall.id),
    category: text('category', { enum: MATERIAL_CATEGORIES }).notNull(),
    manufacturer: text('manufacturer'),
    product: text('product'),
    colorCode: text('color_code'),
    batch: text('batch'),
    /** How much was bought, in `unit`; REAL, so a whole number reads back as `typeof` `real`. */
    quantity: real('quantity'),
    /** Free text, e.g. "l" or "m²" (#40); no enum. */
    unit: text('unit'),
    shop: text('shop'),
    /** A calendar day, TEXT `YYYY-MM-DD`; not a timestamp despite the `_at`. */
    purchasedAt: text('purchased_at'),
    /** The photo of the label (F3). */
    labelPhotoId: text('label_photo_id').references(() => photo.id),
    ...syncTimestamps(),
    ...trashGroupColumn(),
  },
  (table) => [
    index('material_room_id_idx').on(table.roomId),
    index('material_wall_id_idx').on(table.wallId),
    index('material_label_photo_id_idx').on(table.labelPhotoId),
    index('material_updated_at_idx').on(table.updatedAt),
    index('material_room_id_active_idx').on(table.roomId).where(isNull(table.deletedAt)),
  ],
);

/**
 * Spec entity Contact: a contractor or company (F9), referenced by Device ("installed by"),
 * Document and Event. `property_id` is optional (spec → "Data model"); a cascade takes a
 * contact to the trash only from its property, never from a floor or room.
 */
export const contact = sqliteTable(
  'contact',
  {
    id: idColumn(),
    propertyId: text('property_id').references(() => property.id),
    name: text('name').notNull(),
    company: text('company'),
    trade: text('trade', { enum: CONTACT_TRADES }).notNull(),
    phone: text('phone'),
    email: text('email'),
    website: text('website'),
    note: text('note'),
    ...syncTimestamps(),
    ...trashGroupColumn(),
  },
  (table) => [
    index('contact_property_id_idx').on(table.propertyId),
    index('contact_updated_at_idx').on(table.updatedAt),
  ],
);

/**
 * Spec entity Device: e.g. a heating or a washing machine (F5). It always carries `property_id`
 * and optionally the room it stands in; the repository checks the room belongs to the property.
 */
export const device = sqliteTable(
  'device',
  {
    id: idColumn(),
    propertyId: text('property_id')
      .notNull()
      .references(() => property.id),
    roomId: text('room_id').references(() => room.id),
    /** The contact who installed it (F9, "installed by"). */
    contactId: text('contact_id').references(() => contact.id),
    name: text('name').notNull(),
    manufacturer: text('manufacturer'),
    model: text('model'),
    serialNumber: text('serial_number'),
    /** A calendar day, TEXT `YYYY-MM-DD`; not a timestamp despite the `_at` (#40). */
    installedAt: text('installed_at'),
    note: text('note'),
    ...syncTimestamps(),
    ...trashGroupColumn(),
  },
  (table) => [
    index('device_property_id_idx').on(table.propertyId),
    index('device_room_id_idx').on(table.roomId),
    index('device_contact_id_idx').on(table.contactId),
    index('device_updated_at_idx').on(table.updatedAt),
    index('device_property_id_active_idx').on(table.propertyId).where(isNull(table.deletedAt)),
    index('device_room_id_active_idx').on(table.roomId).where(isNull(table.deletedAt)),
  ],
);

/**
 * Spec entity Document: an invoice, receipt or warranty as a photo or PDF (F5). It always carries
 * `property_id`; the most specific of `room_id` and `device_id` decides where it belongs. Named
 * after its table like every table export; it shadows the DOM global `document` only where it
 * is imported, and home-core has no DOM.
 */
export const document = sqliteTable(
  'document',
  {
    id: idColumn(),
    propertyId: text('property_id')
      .notNull()
      .references(() => property.id),
    roomId: text('room_id').references(() => room.id),
    deviceId: text('device_id').references(() => device.id),
    /** The contractor (F9), instead of free text. */
    contactId: text('contact_id').references(() => contact.id),
    title: text('title').notNull(),
    /**
     * The vendor as text; keeps the company name when the contact is unlinked (spec → "Edge
     * cases").
     */
    vendor: text('vendor'),
    /** A calendar day, TEXT `YYYY-MM-DD` (#40). */
    date: text('date'),
    /** The amount in cents, in `currency` (spec → "Field types and conventions"). */
    amountCents: integer('amount_cents', { mode: 'number' }),
    /** Next to `amount_cents`; the stored default `'EUR'` is fixed by #40. */
    currency: text('currency', { enum: CURRENCIES }).notNull().default('EUR'),
    /** A calendar day, TEXT `YYYY-MM-DD`: the last day of the warranty. */
    warrantyUntil: text('warranty_until'),
    /** Relative to `files/` in the data folder (ADR-0011), named by the ADR-0012 naming rule. */
    filePath: text('file_path').notNull(),
    fileType: text('file_type', { enum: DOCUMENT_FILE_TYPES }).notNull(),
    /**
     * What the document is (`DOCUMENT_KINDS`, ADR-0059), independent of `file_type`. Added by
     * migration 0007, so in the stored table it is the last column. The SQL default `'other'` is
     * what every row from before the migration reads; a repository still writes the kind in every
     * create (ADR-0059 §3).
     */
    kind: text('kind', { enum: DOCUMENT_KINDS }).notNull().default('other'),
    ...syncTimestamps(),
    ...trashGroupColumn(),
  },
  (table) => [
    index('document_property_id_idx').on(table.propertyId),
    index('document_room_id_idx').on(table.roomId),
    index('document_device_id_idx').on(table.deviceId),
    index('document_contact_id_idx').on(table.contactId),
    index('document_updated_at_idx').on(table.updatedAt),
    index('document_property_id_date_active_idx')
      .on(table.propertyId, table.date)
      .where(isNull(table.deletedAt)),
    index('document_room_id_date_active_idx')
      .on(table.roomId, table.date)
      .where(isNull(table.deletedAt)),
  ],
);

/**
 * Spec entity Reminder: a local notification for a document, e.g. before its warranty ends (F5).
 * At most one active reminder per document (spec → "Data model"), held by a partial unique index.
 * No notification ID: the OS ID is device-local, and reminders are rescheduled on every start
 * (#40).
 */
export const reminder = sqliteTable(
  'reminder',
  {
    id: idColumn(),
    documentId: text('document_id')
      .notNull()
      .references(() => document.id),
    /**
     * A calendar day, TEXT `YYYY-MM-DD`, so a time zone change never shifts it (spec → "Edge
     * cases").
     */
    remindAt: text('remind_at').notNull(),
    done: integer('done', { mode: 'boolean' })
      .notNull()
      .default(sql`0`),
    ...syncTimestamps(),
    ...trashGroupColumn(),
  },
  (table) => [
    index('reminder_document_id_idx').on(table.documentId),
    index('reminder_updated_at_idx').on(table.updatedAt),
    uniqueIndex('reminder_document_id_active_unique_idx')
      .on(table.documentId)
      .where(isNull(table.deletedAt)),
    index('reminder_remind_at_active_idx').on(table.remindAt).where(isNull(table.deletedAt)),
  ],
);
