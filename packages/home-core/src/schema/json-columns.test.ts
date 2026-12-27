import { getTableConfig, type SQLiteTable } from 'drizzle-orm/sqlite-core';
import { describe, expect, it } from 'vitest';
import * as schema from './index';
import { JSON_COLUMNS, type SchemaColumnRef } from './json-columns';

// Every TEXT column must be classified, so a new one cannot slip past the JSON check of
// ADR-0012 R6 unnoticed: either it holds JSON (`JSON_COLUMNS`, checked by a Zod schema), or it is
// listed here as plain text.

/**
 * Every TEXT column that is not in `JSON_COLUMNS`, by table: ids and foreign keys, enum values,
 * free text and paths. Adding a TEXT column to the schema means adding it here or to
 * `JSON_COLUMNS`.
 */
const PLAIN_TEXT_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  change_log: [
    'entity',
    'entity_id',
    'op',
    // A JSON array of names, but not a Zod-checked JSON column: its bounded format has its own
    // reader in `src/store/changed-fields.ts` (spec → "`change_log` format").
    'changed_fields',
    'device_id',
  ],
  device_local: ['key', 'value'],
  property: ['id', 'name', 'address', 'cover_photo_id', 'trash_group_id'],
  floor: ['id', 'property_id', 'name', 'trash_group_id'],
  room: ['id', 'floor_id', 'name', 'notes', 'trash_group_id'],
  wall: ['id', 'room_id', 'name', 'trash_group_id'],
  photo: [
    'id',
    'property_id',
    'room_id',
    'wall_id',
    'file_path',
    'stage',
    'note',
    'trash_group_id',
  ],
  annotation: [
    'id',
    'photo_id',
    'kind',
    'utility_type',
    'label',
    'note',
    'source_annotation_id',
    'trash_group_id',
  ],
  measurement: ['id', 'annotation_id', 'reference', 'trash_group_id'],
  calibration: ['id', 'photo_id', 'trash_group_id'],
  photo_alignment: ['id', 'base_photo_id', 'overlay_photo_id', 'trash_group_id'],
  material: [
    'id',
    'room_id',
    'wall_id',
    'category',
    'manufacturer',
    'product',
    'color_code',
    'batch',
    'unit',
    'shop',
    'purchased_at',
    'label_photo_id',
    'trash_group_id',
  ],
  contact: [
    'id',
    'property_id',
    'name',
    'company',
    'trade',
    'phone',
    'email',
    'website',
    'note',
    'trash_group_id',
  ],
  device: [
    'id',
    'property_id',
    'room_id',
    'contact_id',
    'name',
    'manufacturer',
    'model',
    'serial_number',
    'installed_at',
    'note',
    'trash_group_id',
  ],
  document: [
    'id',
    'property_id',
    'room_id',
    'device_id',
    'contact_id',
    'title',
    'vendor',
    'date',
    'currency',
    'warranty_until',
    'file_path',
    'file_type',
    'trash_group_id',
    'kind',
  ],
  reminder: ['id', 'document_id', 'remind_at', 'trash_group_id'],
  event: [
    'id',
    'property_id',
    'room_id',
    'wall_id',
    'title',
    'kind',
    'started_on',
    'ended_on',
    'currency',
    'contact_id',
    'note',
    'trash_group_id',
  ],
  event_photo: ['id', 'event_id', 'photo_id', 'trash_group_id'],
  event_material: ['id', 'event_id', 'material_id', 'trash_group_id'],
  event_document: ['id', 'event_id', 'document_id', 'trash_group_id'],
  setting: ['id', 'key', 'trash_group_id'],
};

const ALL_TABLES: readonly SQLiteTable[] = Object.values(schema);

const key = ({ table, column }: SchemaColumnRef) => `${table}.${column}`;

/** Every TEXT column of every table in `src/schema/index.ts`, as `table.column`, sorted. */
function textColumnsOfSchema(): string[] {
  return ALL_TABLES.flatMap((table) => {
    const config = getTableConfig(table);
    return config.columns
      .filter((column) => column.getSQLType() === 'text')
      .map((column) => key({ table: config.name, column: column.name }));
  }).sort();
}

const plainTextKeys = Object.entries(PLAIN_TEXT_COLUMNS).flatMap(([table, columns]) =>
  columns.map((column) => key({ table, column })),
);
const jsonKeys = JSON_COLUMNS.map(key);

describe('JSON_COLUMNS', () => {
  it('lists exactly the JSON columns: five of the drawing tables and setting.value', () => {
    expect(jsonKeys).toEqual([
      'annotation.points',
      'calibration.point_a',
      'calibration.point_b',
      'photo_alignment.transform',
      'photo_alignment.control_points',
      'setting.value',
    ]);
  });

  it('is frozen, entries included, so no caller can widen or narrow the check', () => {
    expect(Object.isFrozen(JSON_COLUMNS)).toBe(true);
    for (const entry of JSON_COLUMNS) expect(Object.isFrozen(entry)).toBe(true);
  });
});

describe('TEXT column classification', () => {
  it('classifies every TEXT column of the schema as JSON or plain text', () => {
    const classified = new Set([...jsonKeys, ...plainTextKeys]);
    const unclassified = textColumnsOfSchema().filter((column) => !classified.has(column));

    expect(unclassified).toEqual([]);
  });

  it('lists only TEXT columns that exist, each exactly once', () => {
    const listed = [...jsonKeys, ...plainTextKeys].sort();

    expect(listed).toEqual(textColumnsOfSchema());
    expect(new Set(listed).size).toBe(listed.length);
  });
});
