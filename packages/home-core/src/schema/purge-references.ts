/**
 * What the purge does with a reference from a row outside a purge group to a member of it
 * (ADR-0026, point 2). For home-core only; not exported from `src/index.ts`, and not from
 * `src/schema/index.ts` either, which holds tables only.
 *
 * `purge-references.test.ts` reads `pragma_foreign_key_list` of every table of the migrated schema
 * and fails while a foreign key is missing from this list, a `parent` reference is nullable, or an
 * `assignment` or `link` reference is NOT NULL. So every migration that adds a reference must
 * classify it here.
 */
import type { SchemaColumnRef } from './json-columns';

/**
 * How the purge treats an outside row that references a member of the group:
 * - `parent` – a NOT NULL reference: the outside row blocks the purge, active or trashed.
 * - `assignment` – a nullable placement (Room, Wall, Property): an active row blocks, a trashed
 *   row is cleared.
 * - `link` – a nullable link to another item: always cleared, active or trashed.
 */
export type PurgeReferenceKind = 'parent' | 'assignment' | 'link';

/** One foreign key column (`table.column`, by stored SQLite names) and how the purge treats it. */
export interface PurgeReferenceRule extends SchemaColumnRef {
  readonly kind: PurgeReferenceKind;
}

/** Builds one frozen rule, so the list below stays readable. */
const rule = (table: string, column: string, kind: PurgeReferenceKind): PurgeReferenceRule =>
  Object.freeze({ table, column, kind });

/**
 * Every foreign key of the schema (version 3: 20 `parent`, 8 `assignment`, 7 `link` references),
 * by table name, then column order. Frozen, entries included: the purge decides from it whether
 * it may delete data for good.
 */
export const PURGE_REFERENCE_RULES: readonly PurgeReferenceRule[] = Object.freeze([
  rule('annotation', 'photo_id', 'parent'),
  rule('annotation', 'source_annotation_id', 'link'),
  rule('calibration', 'photo_id', 'parent'),
  rule('contact', 'property_id', 'assignment'),
  rule('device', 'property_id', 'parent'),
  rule('device', 'room_id', 'assignment'),
  // A link, not an assignment: deleting a Contact never takes its Devices along (spec → "Edge
  // cases").
  rule('device', 'contact_id', 'link'),
  rule('document', 'property_id', 'parent'),
  rule('document', 'room_id', 'assignment'),
  // A link, not an assignment: deleting a Device never takes its Documents along.
  rule('document', 'device_id', 'link'),
  rule('document', 'contact_id', 'link'),
  rule('event', 'property_id', 'parent'),
  rule('event', 'room_id', 'assignment'),
  rule('event', 'wall_id', 'assignment'),
  rule('event', 'contact_id', 'link'),
  rule('event_document', 'event_id', 'parent'),
  rule('event_document', 'document_id', 'parent'),
  rule('event_material', 'event_id', 'parent'),
  rule('event_material', 'material_id', 'parent'),
  rule('event_photo', 'event_id', 'parent'),
  rule('event_photo', 'photo_id', 'parent'),
  rule('floor', 'property_id', 'parent'),
  rule('material', 'room_id', 'parent'),
  rule('material', 'wall_id', 'assignment'),
  rule('material', 'label_photo_id', 'link'),
  rule('measurement', 'annotation_id', 'parent'),
  rule('photo', 'property_id', 'parent'),
  rule('photo', 'room_id', 'assignment'),
  rule('photo', 'wall_id', 'assignment'),
  rule('photo_alignment', 'base_photo_id', 'parent'),
  rule('photo_alignment', 'overlay_photo_id', 'parent'),
  rule('property', 'cover_photo_id', 'link'),
  rule('reminder', 'document_id', 'parent'),
  rule('room', 'floor_id', 'parent'),
  rule('wall', 'room_id', 'parent'),
]);
