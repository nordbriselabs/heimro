import { afterEach, describe, expect, it } from 'vitest';
import {
  purgeReferenceViolations,
  readForeignKeyColumns,
  type ForeignKeyColumn,
} from '../testing/foreign-key-classification';
import { openInMemoryDatabase, type InMemoryDatabase } from '../testing/in-memory-database';
import { openMigratedDatabase, type MigratedTestDatabase } from '../testing/migrated-database';
import { PURGE_REFERENCE_RULES, type PurgeReferenceKind } from './purge-references';

// ADR-0026, point 2: every foreign key has a written rule for the purge, and none can slip into a
// migration unclassified. Synthetic schemas only; no stored values are read.

const key = ({ table, column }: { table: string; column: string }) => `${table}.${column}`;

const keysOfKind = (kind: PurgeReferenceKind) =>
  PURGE_REFERENCE_RULES.filter((rule) => rule.kind === kind).map(key);

let migrated: MigratedTestDatabase | undefined;
let artificial: InMemoryDatabase | undefined;

afterEach(() => {
  migrated?.client.close();
  migrated = undefined;
  artificial?.$client.close();
  artificial = undefined;
});

/** The foreign keys of the schema the bundled migrations build. */
function foreignKeysOfMigratedSchema(): ForeignKeyColumn[] {
  migrated = openMigratedDatabase();
  return readForeignKeyColumns(migrated.database);
}

/** The foreign keys of a schema built from `ddl` alone, on a fresh in-memory database. */
function foreignKeysOf(ddl: string): ForeignKeyColumn[] {
  artificial = openInMemoryDatabase();
  artificial.$client.exec(ddl);
  return readForeignKeyColumns(artificial);
}

/** A parent table, and a child with one NOT NULL and one nullable reference to it. */
const ARTIFICIAL_SCHEMA = `
  CREATE TABLE box (id text PRIMARY KEY NOT NULL);
  CREATE TABLE item (
    id text PRIMARY KEY NOT NULL,
    box_id text NOT NULL REFERENCES box(id),
    spare_box_id text REFERENCES box(id)
  );
`;

describe('PURGE_REFERENCE_RULES', () => {
  it('holds exactly the 20 parent references of ADR-0026, point 2', () => {
    expect(keysOfKind('parent')).toEqual([
      'annotation.photo_id',
      'calibration.photo_id',
      'device.property_id',
      'document.property_id',
      'event.property_id',
      'event_document.event_id',
      'event_document.document_id',
      'event_material.event_id',
      'event_material.material_id',
      'event_photo.event_id',
      'event_photo.photo_id',
      'floor.property_id',
      'material.room_id',
      'measurement.annotation_id',
      'photo.property_id',
      'photo_alignment.base_photo_id',
      'photo_alignment.overlay_photo_id',
      'reminder.document_id',
      'room.floor_id',
      'wall.room_id',
    ]);
  });

  it('holds exactly the 8 assignments of ADR-0026, point 2', () => {
    expect(keysOfKind('assignment')).toEqual([
      'contact.property_id',
      'device.room_id',
      'document.room_id',
      'event.room_id',
      'event.wall_id',
      'material.wall_id',
      'photo.room_id',
      'photo.wall_id',
    ]);
  });

  it('holds exactly the 7 links of ADR-0026, point 2', () => {
    expect(keysOfKind('link')).toEqual([
      'annotation.source_annotation_id',
      'device.contact_id',
      'document.device_id',
      'document.contact_id',
      'event.contact_id',
      'material.label_photo_id',
      'property.cover_photo_id',
    ]);
  });

  it('lists each reference once, 35 in all', () => {
    const keys = PURGE_REFERENCE_RULES.map(key);

    expect(keys).toHaveLength(35);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('is frozen, entries included, so no caller can change what the purge may delete', () => {
    expect(Object.isFrozen(PURGE_REFERENCE_RULES)).toBe(true);
    for (const rule of PURGE_REFERENCE_RULES) expect(Object.isFrozen(rule)).toBe(true);
  });

  it('classifies every foreign key of the migrated schema, parents NOT NULL, the rest nullable', () => {
    const foreignKeys = foreignKeysOfMigratedSchema();

    expect(foreignKeys).toHaveLength(PURGE_REFERENCE_RULES.length);
    expect(purgeReferenceViolations(foreignKeys, PURGE_REFERENCE_RULES)).toEqual([]);
  });
});

describe('readForeignKeyColumns', () => {
  it('lists each foreign key column with its NOT NULL flag, by table, then column', () => {
    expect(foreignKeysOf(ARTIFICIAL_SCHEMA)).toEqual([
      { table: 'item', column: 'box_id', notNull: true },
      { table: 'item', column: 'spare_box_id', notNull: false },
    ]);
  });

  it('finds nothing in a schema without foreign keys', () => {
    expect(foreignKeysOf('CREATE TABLE box (id text PRIMARY KEY NOT NULL);')).toEqual([]);
  });
});

describe('purgeReferenceViolations on an artificial schema', () => {
  it('passes when every reference is classified to fit its nullability', () => {
    const foreignKeys = foreignKeysOf(ARTIFICIAL_SCHEMA);

    expect(
      purgeReferenceViolations(foreignKeys, [
        { table: 'item', column: 'box_id', kind: 'parent' },
        { table: 'item', column: 'spare_box_id', kind: 'link' },
      ]),
    ).toEqual([]);
  });

  it('fails for an unclassified reference, naming table and column', () => {
    const foreignKeys = foreignKeysOf(ARTIFICIAL_SCHEMA);

    expect(
      purgeReferenceViolations(foreignKeys, [{ table: 'item', column: 'box_id', kind: 'parent' }]),
    ).toEqual(['item.spare_box_id: foreign key not classified']);
  });

  it('fails for a nullable parent reference', () => {
    const foreignKeys = foreignKeysOf(ARTIFICIAL_SCHEMA);

    expect(
      purgeReferenceViolations(foreignKeys, [
        { table: 'item', column: 'box_id', kind: 'parent' },
        { table: 'item', column: 'spare_box_id', kind: 'parent' },
      ]),
    ).toEqual(['item.spare_box_id: parent reference is nullable']);
  });

  it.each<PurgeReferenceKind>(['assignment', 'link'])(
    'fails for a NOT NULL %s reference',
    (kind) => {
      const foreignKeys = foreignKeysOf(ARTIFICIAL_SCHEMA);

      expect(
        purgeReferenceViolations(foreignKeys, [
          { table: 'item', column: 'box_id', kind },
          { table: 'item', column: 'spare_box_id', kind: 'assignment' },
        ]),
      ).toEqual([`item.box_id: ${kind} reference is NOT NULL`]);
    },
  );

  it('fails for a rule whose column holds no foreign key', () => {
    const foreignKeys = foreignKeysOf(ARTIFICIAL_SCHEMA);

    expect(
      purgeReferenceViolations(foreignKeys, [
        { table: 'item', column: 'box_id', kind: 'parent' },
        { table: 'item', column: 'spare_box_id', kind: 'link' },
        { table: 'box', column: 'id', kind: 'link' },
      ]),
    ).toEqual(['box.id: classified, but no foreign key']);
  });

  it('never names a stored value, even when the table holds rows', () => {
    artificial = openInMemoryDatabase();
    artificial.$client.exec(ARTIFICIAL_SCHEMA);
    artificial.$client.exec(
      "INSERT INTO box (id) VALUES ('box-synthetic-1');" +
        "INSERT INTO item (id, box_id, spare_box_id) VALUES ('item-synthetic-1', 'box-synthetic-1', 'box-synthetic-1');",
    );

    const violations = purgeReferenceViolations(readForeignKeyColumns(artificial), []);

    expect(violations).toEqual([
      'item.box_id: foreign key not classified',
      'item.spare_box_id: foreign key not classified',
    ]);
    expect(violations.join('\n')).not.toContain('synthetic');
  });
});
