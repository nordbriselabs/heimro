import { asc, eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it } from 'vitest';
import { DatabaseError } from '../database/errors';
import type { ContactTrade } from '../entities/contact';
import type { DocumentFileType } from '../entities/document';
import type { MaterialCategory } from '../entities/material';
import type { Currency } from '../entities/money';
import { bundledMigrations } from '../migrations/bundle.generated';
import type { Migration } from '../migrations/migration';
import { runMigrations } from '../migrations/runner';
import { splitStatements } from '../migrations/statements';
import type { Clock, SyncFields } from '../sync';
import { openInMemoryDatabase, type InMemoryDatabase } from '../testing/in-memory-database';
import { fillVersionOne, VERSION_1_TABLES } from '../testing/upgrade-fixtures';
import {
  contact,
  device,
  document,
  floor,
  material,
  photo,
  property,
  reminder,
  room,
  wall,
} from './index';

// Migration 0002 (`records_schema`) is permanent once merged (ADR-0011). These tests pin how its
// tables behave, and that upgrading a filled version-1 database keeps every row. The seed goes
// through raw SQL (`src/testing/upgrade-fixtures.ts`), and every upgrade run passes its
// `targetVersion`, so this file keeps testing exactly 0002 when later migrations come. Synthetic
// data only.

const NOW = Date.parse('2026-11-24T10:00:00.000Z');
const LATER = NOW + 60_000;
const clock: Clock = { now: () => new Date(NOW) };
const noCopy = { clock, copyBeforeMigrating: { kind: 'none' } } as const;

/** The tables migration 0002 adds. */
const RECORD_TABLES = ['material', 'contact', 'device', 'document', 'reminder'] as const;

type RecordTable = (typeof RECORD_TABLES)[number];

/** The sync fields of an active row, with its trash group marker (ADR-0026): NULL while active. */
const syncFields = (id: string) => ({
  id,
  createdAt: NOW,
  updatedAt: NOW,
  deletedAt: null,
  trashGroupId: null,
});

let db: InMemoryDatabase;

afterEach(() => {
  db.$client.close();
});

/** Inserts property → floor → room → wall and two photos of that wall. */
function insertHierarchy(): void {
  db.insert(property)
    .values({ ...syncFields('property-1'), name: 'Haus' })
    .run();
  db.insert(floor)
    .values({ ...syncFields('floor-1'), propertyId: 'property-1', name: 'EG', sortOrder: 0 })
    .run();
  db.insert(room)
    .values({ ...syncFields('room-1'), floorId: 'floor-1', name: 'Küche', sortOrder: 0 })
    .run();
  db.insert(wall)
    .values({ ...syncFields('wall-1'), roomId: 'room-1', name: 'Nordwand' })
    .run();
  for (const id of ['photo-1', 'photo-2']) {
    db.insert(photo)
      .values({
        ...syncFields(id),
        propertyId: 'property-1',
        roomId: 'room-1',
        wallId: 'wall-1',
        filePath: `photos/${id}.jpg`,
        widthPx: 4000,
        heightPx: 3000,
        stage: 'shell',
        takenAt: NOW,
      })
      .run();
  }
}

function materialRow(id: string, roomId = 'room-1') {
  return { ...syncFields(id), roomId, category: 'paint' as const };
}

function contactRow(id: string) {
  return {
    ...syncFields(id),
    propertyId: 'property-1',
    name: 'Erika Beispiel',
    trade: 'electrical' as const,
  };
}

function deviceRow(id: string) {
  return { ...syncFields(id), propertyId: 'property-1', name: 'Gastherme' };
}

function documentRow(id: string) {
  return {
    ...syncFields(id),
    propertyId: 'property-1',
    title: 'Rechnung Gastherme',
    filePath: `documents/${id}.pdf`,
    fileType: 'pdf' as const,
  };
}

function reminderRow(id: string, documentId = 'document-1') {
  return { ...syncFields(id), documentId, remindAt: '2028-10-03' };
}

/** A row of every record table with every optional column set, linked to each other. */
const FULL_ROWS = {
  contact: {
    ...contactRow('contact-1'),
    company: 'Elektro Beispiel GmbH',
    phone: '+49 30 0000000',
    email: 'kontakt@example.com',
    website: 'https://example.com',
    note: 'Hat die Unterverteilung erneuert',
  },
  device: {
    ...deviceRow('device-1'),
    roomId: 'room-1',
    contactId: 'contact-1',
    manufacturer: 'Thermo Beispiel',
    model: 'TB 24',
    serialNumber: 'SN-0000-1234',
    installedAt: '2019-05-15',
    note: 'Wartung jährlich',
  },
  document: {
    ...documentRow('document-1'),
    roomId: 'room-1',
    deviceId: 'device-1',
    contactId: 'contact-1',
    vendor: 'Elektro Beispiel GmbH',
    date: '2026-11-02',
    amountCents: 129_900,
    currency: 'EUR' as const,
    warrantyUntil: '2028-11-02',
    kind: 'invoice' as const,
  },
  reminder: { ...reminderRow('reminder-1'), done: true },
  material: {
    ...materialRow('material-1'),
    wallId: 'wall-1',
    manufacturer: 'Farbwerk Nord',
    product: 'Innenweiß matt',
    colorCode: 'RAL 9010',
    batch: 'CH-2026-114',
    quantity: 2.5,
    unit: 'l',
    shop: 'Baumarkt Mitte',
    purchasedAt: '2026-03-01',
    labelPhotoId: 'photo-1',
  },
};

function insertFullRows(): void {
  db.insert(contact).values(FULL_ROWS.contact).run();
  db.insert(device).values(FULL_ROWS.device).run();
  db.insert(document).values(FULL_ROWS.document).run();
  db.insert(reminder).values(FULL_ROWS.reminder).run();
  db.insert(material).values(FULL_ROWS.material).run();
}

function ids(rows: readonly { id: string }[]): string[] {
  return rows.map(({ id }) => id);
}

/**
 * The storage type and value of `column` in every row of `table`, in rowid order. Both names
 * come from the tests, never from data.
 */
function stored(table: RecordTable, column: string): { type: string; value: unknown }[] {
  return db.$client
    .prepare(
      `SELECT typeof("${column}") AS type, "${column}" AS value FROM ${table} ORDER BY rowid`,
    )
    .all() as { type: string; value: unknown }[];
}

/** The ids of `table` whose `column` equals `value`; names come from the tests. */
function idsWhere(table: string, column: string, value: string): string[] {
  return db.$client
    .prepare(`SELECT id FROM ${table} WHERE "${column}" = ? ORDER BY id`)
    .all(value)
    .map((row) => (row as { id: string }).id);
}

function rowCount(table: RecordTable): number {
  const row = db.$client.prepare(`SELECT count(*) AS count FROM ${table}`).get() as {
    count: number;
  };
  return row.count;
}

describe('migration 0002: record tables', () => {
  beforeEach(() => {
    db = openInMemoryDatabase();
    runMigrations(db, noCopy);
    insertHierarchy();
  });

  it('rejects a material, contact, device, document or reminder whose parent does not exist', () => {
    const missing = 'missing-parent';
    const orphans = [
      () => db.insert(material).values(materialRow('material-x', missing)).run(),
      () =>
        db
          .insert(material)
          .values({ ...materialRow('material-y'), wallId: missing })
          .run(),
      () =>
        db
          .insert(material)
          .values({ ...materialRow('material-z'), labelPhotoId: missing })
          .run(),
      () =>
        db
          .insert(contact)
          .values({ ...contactRow('contact-x'), propertyId: missing })
          .run(),
      () =>
        db
          .insert(device)
          .values({ ...deviceRow('device-x'), propertyId: missing })
          .run(),
      () =>
        db
          .insert(device)
          .values({ ...deviceRow('device-y'), roomId: missing })
          .run(),
      () =>
        db
          .insert(device)
          .values({ ...deviceRow('device-z'), contactId: missing })
          .run(),
      () =>
        db
          .insert(document)
          .values({ ...documentRow('document-w'), propertyId: missing })
          .run(),
      () =>
        db
          .insert(document)
          .values({ ...documentRow('document-x'), roomId: missing })
          .run(),
      () =>
        db
          .insert(document)
          .values({ ...documentRow('document-y'), deviceId: missing })
          .run(),
      () =>
        db
          .insert(document)
          .values({ ...documentRow('document-z'), contactId: missing })
          .run(),
      () => db.insert(reminder).values(reminderRow('reminder-x', missing)).run(),
    ];

    for (const insertOrphan of orphans) {
      expect(insertOrphan).toThrow(/FOREIGN KEY constraint failed/);
    }
    for (const table of RECORD_TABLES) expect(rowCount(table)).toBe(0);
  });

  it('stores a contact without a property', () => {
    db.insert(contact)
      .values({ ...contactRow('contact-1'), propertyId: null })
      .run();

    expect(db.select({ propertyId: contact.propertyId }).from(contact).all()).toEqual([
      { propertyId: null },
    ]);
    expect(db.all(sql`PRAGMA foreign_key_check`)).toEqual([]);
  });

  // NO ACTION: the database never deletes or nulls a row on its own; a purge that forgets a leaf,
  // or a single delete that forgets to clear a link, fails instead of leaving a dangling
  // reference. Each parent below is referenced by exactly one row, so the named foreign key is
  // the one that refuses.
  describe('refuses a hard delete of a referenced row', () => {
    beforeEach(() => {
      db.insert(photo)
        .values({
          ...syncFields('photo-label'),
          propertyId: 'property-1',
          filePath: 'photos/photo-label.jpg',
          widthPx: 3000,
          heightPx: 4000,
          stage: 'finished',
          takenAt: NOW,
        })
        .run();
      db.insert(room)
        .values({ ...syncFields('room-2'), floorId: 'floor-1', name: 'Bad', sortOrder: 1 })
        .run();
      db.insert(wall)
        .values({ ...syncFields('wall-2'), roomId: 'room-1', name: 'Südwand' })
        .run();
      db.insert(material)
        .values({ ...materialRow('material-label'), labelPhotoId: 'photo-label' })
        .run();
      db.insert(material).values(materialRow('material-room', 'room-2')).run();
      db.insert(material)
        .values({ ...materialRow('material-wall'), wallId: 'wall-2' })
        .run();
      db.insert(contact).values(contactRow('contact-1')).run();
      db.insert(contact).values(contactRow('contact-2')).run();
      db.insert(device).values(deviceRow('device-1')).run();
      db.insert(device)
        .values({ ...deviceRow('device-2'), contactId: 'contact-2' })
        .run();
      db.insert(document)
        .values({ ...documentRow('document-1'), deviceId: 'device-1', contactId: 'contact-1' })
        .run();
      db.insert(reminder).values(reminderRow('reminder-1')).run();
    });

    it.each([
      { parent: 'photo', id: 'photo-label', child: 'material', column: 'label_photo_id' },
      { parent: 'room', id: 'room-2', child: 'material', column: 'room_id' },
      { parent: 'wall', id: 'wall-2', child: 'material', column: 'wall_id' },
      { parent: 'device', id: 'device-1', child: 'document', column: 'device_id' },
      { parent: 'contact', id: 'contact-1', child: 'document', column: 'contact_id' },
      { parent: 'contact', id: 'contact-2', child: 'device', column: 'contact_id' },
      { parent: 'document', id: 'document-1', child: 'reminder', column: 'document_id' },
    ] as const)(
      'refuses $parent $id while a $child points at it through $column, and keeps both rows',
      ({ parent, id, child, column }) => {
        const children = idsWhere(child, column, id);
        expect(children).toHaveLength(1);

        expect(() => db.$client.prepare(`DELETE FROM ${parent} WHERE id = ?`).run(id)).toThrow(
          /FOREIGN KEY constraint failed/,
        );
        expect(idsWhere(parent, 'id', id)).toEqual([id]);
        expect(idsWhere(child, column, id)).toEqual(children);
      },
    );
  });

  it('allows one active reminder per document, and a new one once the old one is trashed', () => {
    db.insert(document).values(documentRow('document-1')).run();
    db.insert(document).values(documentRow('document-2')).run();
    db.insert(reminder).values(reminderRow('reminder-1')).run();

    expect(() => db.insert(reminder).values(reminderRow('reminder-2')).run()).toThrow(
      /UNIQUE constraint failed/,
    );

    db.update(reminder)
      .set({ deletedAt: LATER, updatedAt: LATER })
      .where(eq(reminder.id, 'reminder-1'))
      .run();
    db.insert(reminder).values(reminderRow('reminder-2')).run();
    db.insert(reminder).values(reminderRow('reminder-3', 'document-2')).run();

    expect(ids(db.select().from(reminder).orderBy(asc(reminder.id)).all())).toEqual([
      'reminder-1',
      'reminder-2',
      'reminder-3',
    ]);
  });

  // A restore from the trash clears `deleted_at`. The repository checks for an active row first
  // (packages/home-core/CLAUDE.md); the index refuses if it does not.
  it('refuses to restore a trashed reminder while its document has an active one', () => {
    db.insert(document).values(documentRow('document-1')).run();
    db.insert(reminder)
      .values({ ...reminderRow('reminder-1'), deletedAt: LATER, updatedAt: LATER })
      .run();
    db.insert(reminder).values(reminderRow('reminder-2')).run();

    expect(() =>
      db
        .update(reminder)
        .set({ deletedAt: null, updatedAt: LATER })
        .where(eq(reminder.id, 'reminder-1'))
        .run(),
    ).toThrow(/UNIQUE constraint failed/);
    expect(
      db
        .select({ id: reminder.id, deletedAt: reminder.deletedAt })
        .from(reminder)
        .orderBy(asc(reminder.id))
        .all(),
    ).toEqual([
      { id: 'reminder-1', deletedAt: LATER },
      { id: 'reminder-2', deletedAt: null },
    ]);
  });

  it('stores an omitted currency as the text EUR, next to an INTEGER amount', () => {
    db.insert(document)
      .values({ ...documentRow('document-1'), amountCents: 4_990 })
      .run();
    db.insert(document).values(documentRow('document-2')).run();

    expect(stored('document', 'currency')).toEqual([
      { type: 'text', value: 'EUR' },
      { type: 'text', value: 'EUR' },
    ]);
    expect(stored('document', 'amount_cents')).toEqual([
      { type: 'integer', value: 4_990 },
      { type: 'null', value: null },
    ]);
    expect(
      db.select({ currency: document.currency }).from(document).orderBy(asc(document.id)).all(),
    ).toEqual([{ currency: 'EUR' }, { currency: 'EUR' }]);
  });

  it('stores an omitted done as the integer 0 and reads it as false', () => {
    db.insert(document).values(documentRow('document-1')).run();
    db.insert(reminder).values(reminderRow('reminder-1')).run();

    expect(db.select({ done: reminder.done }).from(reminder).all()).toEqual([{ done: false }]);
    expect(stored('reminder', 'done')).toEqual([{ type: 'integer', value: 0 }]);
  });

  it('stores done true as the integer 1', () => {
    db.insert(document).values(documentRow('document-1')).run();
    db.insert(reminder)
      .values({ ...reminderRow('reminder-1'), done: true })
      .run();

    expect(db.select({ done: reminder.done }).from(reminder).all()).toEqual([{ done: true }]);
    expect(stored('reminder', 'done')).toEqual([{ type: 'integer', value: 1 }]);
  });

  // REAL affinity: a whole number is stored as a real, so ADR-0012 R6 can expect `real`.
  it('stores a whole-number quantity as REAL', () => {
    db.insert(material)
      .values({ ...materialRow('material-1'), quantity: 12 })
      .run();

    expect(stored('material', 'quantity')).toEqual([{ type: 'real', value: 12 }]);
    expect(db.select({ quantity: material.quantity }).from(material).all()).toEqual([
      { quantity: 12 },
    ]);
  });

  // Calendar days, not timestamps: TEXT affinity keeps the string exactly as written.
  it('stores every calendar day as TEXT, exactly as given', () => {
    insertFullRows();

    expect(stored('material', 'purchased_at')).toEqual([{ type: 'text', value: '2026-03-01' }]);
    expect(stored('device', 'installed_at')).toEqual([{ type: 'text', value: '2019-05-15' }]);
    expect(stored('document', 'date')).toEqual([{ type: 'text', value: '2026-11-02' }]);
    expect(stored('document', 'warranty_until')).toEqual([{ type: 'text', value: '2028-11-02' }]);
    expect(stored('reminder', 'remind_at')).toEqual([{ type: 'text', value: '2028-10-03' }]);
  });

  it('reads every row back field for field', () => {
    insertFullRows();

    expect(db.select().from(contact).all()).toEqual([FULL_ROWS.contact]);
    expect(db.select().from(device).all()).toEqual([FULL_ROWS.device]);
    expect(db.select().from(document).all()).toEqual([FULL_ROWS.document]);
    expect(db.select().from(reminder).all()).toEqual([FULL_ROWS.reminder]);
    expect(db.select().from(material).all()).toEqual([FULL_ROWS.material]);
    expect(db.all(sql`PRAGMA foreign_key_check`)).toEqual([]);
  });

  it('fills every optional column of a minimal row with NULL or its default', () => {
    db.insert(contact).values(contactRow('contact-1')).run();
    db.insert(device).values(deviceRow('device-1')).run();
    db.insert(document).values(documentRow('document-1')).run();
    db.insert(reminder).values(reminderRow('reminder-1')).run();
    db.insert(material).values(materialRow('material-1')).run();

    expect(db.select().from(contact).all()).toEqual([
      {
        ...contactRow('contact-1'),
        company: null,
        phone: null,
        email: null,
        website: null,
        note: null,
      },
    ]);
    expect(db.select().from(device).all()).toEqual([
      {
        ...deviceRow('device-1'),
        roomId: null,
        contactId: null,
        manufacturer: null,
        model: null,
        serialNumber: null,
        installedAt: null,
        note: null,
      },
    ]);
    expect(db.select().from(document).all()).toEqual([
      {
        ...documentRow('document-1'),
        roomId: null,
        deviceId: null,
        contactId: null,
        vendor: null,
        date: null,
        amountCents: null,
        currency: 'EUR',
        warrantyUntil: null,
        // The SQL default of migration 0007 (ADR-0059 §1).
        kind: 'other',
      },
    ]);
    expect(db.select().from(reminder).all()).toEqual([
      { ...reminderRow('reminder-1'), done: false },
    ]);
    expect(db.select().from(material).all()).toEqual([
      {
        ...materialRow('material-1'),
        wallId: null,
        manufacturer: null,
        product: null,
        colorCode: null,
        batch: null,
        quantity: null,
        unit: null,
        shop: null,
        purchasedAt: null,
        labelPhotoId: null,
      },
    ]);
  });
});

/**
 * The SQLite storage type (`typeof`) of every column of every row of `table`, in rowid order. A
 * value can compare equal after reading while its storage type changed (`1` vs `1.0`); ADR-0012
 * R6 checks storage types, so the upgrade must keep them.
 */
function storageTypes(table: (typeof VERSION_1_TABLES)[number]): unknown[] {
  const client = db.$client;
  const columns = client
    .prepare('SELECT name FROM pragma_table_info(?) ORDER BY cid')
    .all(table)
    .map((row) => (row as { name: string }).name);
  const selectList = columns.map((column) => `typeof("${column}") AS "${column}"`).join(', ');
  return client.prepare(`SELECT ${selectList} FROM ${table} ORDER BY rowid`).all();
}

/**
 * Every row of every version-1 table with the storage type of each value, the history rows of
 * versions 0 and 1, and the schema objects of version 1, for comparison.
 */
function versionOneContents() {
  const client = db.$client;
  const rows = Object.fromEntries(
    VERSION_1_TABLES.map((table) => [
      table,
      client.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all(),
    ]),
  );
  const types = Object.fromEntries(VERSION_1_TABLES.map((table) => [table, storageTypes(table)]));
  const placeholders = VERSION_1_TABLES.map(() => '?').join(', ');
  return {
    rows,
    types,
    history: client
      .prepare('SELECT * FROM schema_migration WHERE version <= 1 ORDER BY version')
      .all(),
    sequence: client.prepare('SELECT * FROM sqlite_sequence ORDER BY name').all(),
    schema: client
      .prepare(
        `SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE tbl_name IN (${placeholders}) ORDER BY type, name`,
      )
      .all(...VERSION_1_TABLES),
  };
}

function existingRecordTables(): string[] {
  const placeholders = RECORD_TABLES.map(() => '?').join(', ');
  return db.$client
    .prepare(
      `SELECT name FROM sqlite_schema WHERE type = 'table' AND name IN (${placeholders}) ORDER BY name`,
    )
    .all(...RECORD_TABLES)
    .map((row) => (row as { name: string }).name);
}

/** Every object of the stored schema, as ADR-0012 R4 (c) compares it. */
function schemaObjects(database: InMemoryDatabase): unknown[] {
  return database.all(sql`SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY type, name`);
}

function schemaVersion(): number | undefined {
  const row = db.$client.prepare('SELECT max(version) AS version FROM schema_migration').get() as
    { version: number | null } | undefined;
  return row?.version ?? undefined;
}

function bundledMigration(version: number): Migration {
  const migration = bundledMigrations.find((candidate) => candidate.version === version);
  if (migration === undefined) throw new Error(`migration ${version} is not bundled`);
  return migration;
}

describe('migration 0002 on a filled version-1 database', () => {
  beforeEach(() => {
    db = openInMemoryDatabase();
    runMigrations(db, { ...noCopy, targetVersion: 1 });
    fillVersionOne(db.$client);
  });

  it('adds the five empty record tables and leaves every version-1 row unchanged', () => {
    const before = versionOneContents();
    expect(existingRecordTables()).toEqual([]);
    expect(schemaVersion()).toBe(1);
    // The snapshot holds real storage types, not just the values: both measurements alike.
    const measurementTypes = {
      id: 'text',
      annotation_id: 'text',
      reference: 'text',
      distance_cm: 'real',
      is_estimated: 'integer',
      created_at: 'integer',
      updated_at: 'integer',
      deleted_at: 'null',
    };
    expect(before.types['measurement']).toEqual([measurementTypes, measurementTypes]);

    const run = runMigrations(db, { ...noCopy, targetVersion: 2 });

    expect(run).toMatchObject({ fromVersion: 1, toVersion: 2, appliedVersions: [2] });
    expect(versionOneContents()).toEqual(before);
    expect(db.all(sql`PRAGMA foreign_key_check`)).toEqual([]);
    expect(db.all(sql`PRAGMA integrity_check`)).toEqual([{ integrity_check: 'ok' }]);
    expect(existingRecordTables()).toEqual([...RECORD_TABLES].sort());
    for (const table of RECORD_TABLES) expect(rowCount(table)).toBe(0);
    expect(db.$client.prepare('SELECT * FROM schema_migration WHERE version = 2').all()).toEqual([
      {
        version: 2,
        name: 'records_schema',
        checksum: bundledMigration(2).checksum,
        applied_at: NOW,
      },
    ]);
  });

  // The colliding index makes the last statement of 0002 fail, after all five CREATE TABLE ran:
  // the whole migration rolls back.
  it('rolls back to version 1 with every row unchanged when its last statement fails', () => {
    db.run(sql`CREATE INDEX reminder_remind_at_active_idx ON photo (updated_at)`);
    const before = versionOneContents();
    const lastStatement = splitStatements(bundledMigration(2).sql).at(-1);
    expect(lastStatement?.text).toContain('`reminder_remind_at_active_idx`');

    let caught: unknown;
    try {
      runMigrations(db, { ...noCopy, targetVersion: 2 });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(DatabaseError);
    expect((caught as DatabaseError).detail).toMatchObject({
      code: 'migration-failed',
      step: 'statement',
      version: 2,
      statementIndex: lastStatement?.index,
    });
    expect(schemaVersion()).toBe(1);
    expect(existingRecordTables()).toEqual([]);
    expect(versionOneContents()).toEqual(before);
  });

  // The rollback leaves nothing behind that a second run trips over, e.g. after the user freed
  // storage and tapped "retry" in safe mode (ADR-0011, point 7).
  it('applies 0002 on a retry once the cause of the failure is gone', () => {
    db.run(sql`CREATE INDEX reminder_remind_at_active_idx ON photo (updated_at)`);
    let caught: unknown;
    try {
      runMigrations(db, { ...noCopy, targetVersion: 2 });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(DatabaseError);
    expect((caught as DatabaseError).detail).toMatchObject({
      code: 'migration-failed',
      version: 2,
    });
    expect(existingRecordTables()).toEqual([]);
    db.run(sql`DROP INDEX reminder_remind_at_active_idx`);
    const before = versionOneContents();

    const run = runMigrations(db, { ...noCopy, targetVersion: 2 });

    expect(run).toMatchObject({ fromVersion: 1, toVersion: 2, appliedVersions: [2] });
    expect(
      db.$client.prepare('SELECT version, name FROM schema_migration ORDER BY version').all(),
    ).toEqual([
      { version: 0, name: 'initial_schema' },
      { version: 1, name: 'drawing_schema' },
      { version: 2, name: 'records_schema' },
    ]);
    expect(existingRecordTables()).toEqual([...RECORD_TABLES].sort());
    expect(versionOneContents()).toEqual(before);
  });

  // ADR-0012 R4 (c) compares a staged backup's schema with one built from scratch, so an upgraded
  // database must not differ from a fresh install in any schema object.
  it('ends with the same schema as a fresh install', () => {
    runMigrations(db, { ...noCopy, targetVersion: 2 });
    const fresh = openInMemoryDatabase();
    try {
      runMigrations(fresh, { ...noCopy, targetVersion: 2 });

      expect(schemaObjects(db)).toEqual(schemaObjects(fresh));
    } finally {
      fresh.$client.close();
    }
  });
});

// Checked by `pnpm typecheck` (tsconfig.test.json), not at runtime: Vitest's expectTypeOf does
// nothing when the test runs.
describe('record row types', () => {
  it('carry the sync fields', () => {
    expectTypeOf<
      Pick<typeof material.$inferSelect, keyof SyncFields>
    >().toEqualTypeOf<SyncFields>();
    expectTypeOf<Pick<typeof contact.$inferSelect, keyof SyncFields>>().toEqualTypeOf<SyncFields>();
    expectTypeOf<Pick<typeof device.$inferSelect, keyof SyncFields>>().toEqualTypeOf<SyncFields>();
    expectTypeOf<
      Pick<typeof document.$inferSelect, keyof SyncFields>
    >().toEqualTypeOf<SyncFields>();
    expectTypeOf<
      Pick<typeof reminder.$inferSelect, keyof SyncFields>
    >().toEqualTypeOf<SyncFields>();
  });

  it('type enums, the boolean, numbers, calendar days and optional columns', () => {
    type MaterialRow = typeof material.$inferSelect;
    type ContactRow = typeof contact.$inferSelect;
    type DeviceRow = typeof device.$inferSelect;
    type DocumentRow = typeof document.$inferSelect;
    type ReminderRow = typeof reminder.$inferSelect;

    expectTypeOf<MaterialRow['category']>().toEqualTypeOf<MaterialCategory>();
    expectTypeOf<ContactRow['trade']>().toEqualTypeOf<ContactTrade>();
    expectTypeOf<DocumentRow['fileType']>().toEqualTypeOf<DocumentFileType>();
    expectTypeOf<DocumentRow['currency']>().toEqualTypeOf<Currency>();
    expectTypeOf<ReminderRow['done']>().toEqualTypeOf<boolean>();
    expectTypeOf<MaterialRow['quantity']>().toEqualTypeOf<number | null>();
    expectTypeOf<DocumentRow['amountCents']>().toEqualTypeOf<number | null>();
    expectTypeOf<MaterialRow['purchasedAt']>().toEqualTypeOf<string | null>();
    expectTypeOf<DeviceRow['installedAt']>().toEqualTypeOf<string | null>();
    expectTypeOf<DocumentRow['date']>().toEqualTypeOf<string | null>();
    expectTypeOf<DocumentRow['warrantyUntil']>().toEqualTypeOf<string | null>();
    expectTypeOf<ReminderRow['remindAt']>().toEqualTypeOf<string>();
    expectTypeOf<ContactRow['propertyId']>().toEqualTypeOf<string | null>();
    expectTypeOf<DeviceRow['contactId']>().toEqualTypeOf<string | null>();
    expectTypeOf<DocumentRow['filePath']>().toEqualTypeOf<string>();
  });

  it('make currency and done optional on insert, because they have defaults', () => {
    expectTypeOf<typeof document.$inferInsert>()
      .toHaveProperty('currency')
      .toEqualTypeOf<Currency | undefined>();
    expectTypeOf<typeof reminder.$inferInsert>()
      .toHaveProperty('done')
      .toEqualTypeOf<boolean | undefined>();
    expectTypeOf<ReturnType<typeof documentRow>>().toExtend<typeof document.$inferInsert>();
    expectTypeOf<ReturnType<typeof reminderRow>>().toExtend<typeof reminder.$inferInsert>();
  });
});
