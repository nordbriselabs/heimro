import { asc, eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it } from 'vitest';
import type { EventKind } from '../entities/event';
import type { Currency } from '../entities/money';
import { runMigrations } from '../migrations/runner';
import { insertEntity, type NewRow } from '../store/entity-writes';
import { writeTransaction, type WriteContext } from '../store/transaction';
import type { Clock, SyncFields } from '../sync';
import { openInMemoryDatabase, type InMemoryDatabase } from '../testing/in-memory-database';
import { openMigratedDatabase, type MigratedTestDatabase } from '../testing/migrated-database';
import { rejectionOf, steppingClock } from '../testing/repository-test-kit';
import { quoted } from '../testing/upgrade-fixtures';
import { changeLog } from './change-log';
import {
  contact,
  document,
  event,
  eventDocument,
  eventMaterial,
  eventPhoto,
  floor,
  material,
  photo,
  property,
  room,
  wall,
} from './index';

// The timeline tables of migration 0003 (`event_setting_schema`) are permanent once merged
// (ADR-0011). These tests pin how they behave on a fully migrated database. The upgrade from
// version 2 is tested in `upgrade-0003.test.ts`, the setting table in `setting.test.ts`.
// Synthetic data only.

const NOW = Date.parse('2026-11-25T10:00:00.000Z');
const LATER = NOW + 60_000;
const clock: Clock = { now: () => new Date(NOW) };
const noCopy = { clock, copyBeforeMigrating: { kind: 'none' } } as const;

/** The link tables, each with its column to the linked row and two rows it can link to. */
const LINK_TABLES = [
  { table: 'event_photo', column: 'photo_id', targets: ['photo-1', 'photo-2'] },
  { table: 'event_material', column: 'material_id', targets: ['material-1', 'material-2'] },
  { table: 'event_document', column: 'document_id', targets: ['document-1', 'document-2'] },
] as const;

type LinkTable = (typeof LINK_TABLES)[number];

/** The sync fields of an active row, with its trash group marker (ADR-0026): NULL while active. */
const syncFields = (id: string) => ({
  id,
  createdAt: NOW,
  updatedAt: NOW,
  deletedAt: null,
  trashGroupId: null,
});

let db: InMemoryDatabase;

beforeEach(() => {
  db = openInMemoryDatabase();
  runMigrations(db, noCopy);
  insertParents();
});

afterEach(() => {
  db.$client.close();
});

/**
 * Inserts property → floor → room → wall, two photos, two materials and two documents of that
 * wall's property, and a contact. Nothing references a photo, material or document yet.
 */
function insertParents(): void {
  db.insert(property)
    .values({ ...syncFields('property-1'), name: 'Haus' })
    .run();
  db.insert(floor)
    .values({ ...syncFields('floor-1'), propertyId: 'property-1', name: 'EG', sortOrder: 0 })
    .run();
  db.insert(room)
    .values({ ...syncFields('room-1'), floorId: 'floor-1', name: 'Bad', sortOrder: 0 })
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
        filePath: `photo/${id}.jpg`,
        widthPx: 4000,
        heightPx: 3000,
        stage: 'finished',
        takenAt: NOW,
      })
      .run();
  }
  for (const id of ['material-1', 'material-2']) {
    db.insert(material)
      .values({ ...syncFields(id), roomId: 'room-1', category: 'tile' })
      .run();
  }
  for (const id of ['document-1', 'document-2']) {
    db.insert(document)
      .values({
        ...syncFields(id),
        propertyId: 'property-1',
        title: 'Rechnung Fliesenleger',
        filePath: `document/${id}.pdf`,
        fileType: 'pdf',
      })
      .run();
  }
  db.insert(contact)
    .values({ ...syncFields('contact-1'), name: 'Fliesen Beispiel', trade: 'tiling' })
    .run();
}

/** A minimal event at property level. */
function eventRow(id: string, propertyId = 'property-1') {
  return {
    ...syncFields(id),
    propertyId,
    title: 'Bad saniert',
    kind: 'renovation' as const,
    startedOn: '2027-03-01',
  };
}

/** Inserts a link of `link` between `eventId` and `targetId`; `deletedAt` puts it in the trash. */
function insertLink(
  link: LinkTable,
  ids: { id: string; eventId: string; targetId: string },
  deletedAt: number | null = null,
): void {
  db.$client
    .prepare(
      `INSERT INTO ${quoted(link.table)}
         (id, event_id, ${quoted(link.column)}, created_at, updated_at, deleted_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(ids.id, ids.eventId, ids.targetId, NOW, deletedAt ?? NOW, deletedAt);
}

/** The ids and `deleted_at` of every row of `link`, by id. */
function storedLinks(link: LinkTable): unknown[] {
  return db.$client
    .prepare(
      `SELECT id, event_id, ${quoted(link.column)}, deleted_at FROM ${quoted(link.table)} ORDER BY id`,
    )
    .raw()
    .all();
}

/** The ids of `table` whose `column` equals `value`; names come from the tests. */
function idsWhere(table: string, column: string, value: string): string[] {
  return db.$client
    .prepare(`SELECT id FROM ${quoted(table)} WHERE ${quoted(column)} = ? ORDER BY id`)
    .pluck()
    .all(value) as string[];
}

function rowCount(table: string): number {
  return db.$client
    .prepare(`SELECT count(*) FROM ${quoted(table)}`)
    .pluck()
    .get() as number;
}

/** The storage type and value of `column` in every event, in rowid order. */
function storedEventColumn(column: string): { type: string; value: unknown }[] {
  return db.$client
    .prepare(
      `SELECT typeof(${quoted(column)}) AS type, ${quoted(column)} AS value FROM event ORDER BY rowid`,
    )
    .all() as { type: string; value: unknown }[];
}

describe('migration 0003: event and its links', () => {
  it('T1: rejects an event or a link whose parent does not exist, and stores nothing', () => {
    const missing = 'missing-parent';
    const orphanEvents = [
      () => db.insert(event).values(eventRow('event-w', missing)).run(),
      () =>
        db
          .insert(event)
          .values({ ...eventRow('event-x'), roomId: missing })
          .run(),
      () =>
        db
          .insert(event)
          .values({ ...eventRow('event-y'), wallId: missing })
          .run(),
      () =>
        db
          .insert(event)
          .values({ ...eventRow('event-z'), contactId: missing })
          .run(),
    ];
    for (const insertOrphan of orphanEvents) {
      expect(insertOrphan).toThrow(/FOREIGN KEY constraint failed/);
    }
    expect(rowCount('event')).toBe(0);

    db.insert(event).values(eventRow('event-1')).run();
    for (const link of LINK_TABLES) {
      const [target] = link.targets;
      expect(() => insertLink(link, { id: 'link-x', eventId: missing, targetId: target })).toThrow(
        /FOREIGN KEY constraint failed/,
      );
      expect(() =>
        insertLink(link, { id: 'link-y', eventId: 'event-1', targetId: missing }),
      ).toThrow(/FOREIGN KEY constraint failed/);
      expect(rowCount(link.table), link.table).toBe(0);
    }
  });

  it('T2: stores an event at property level and one at wall level', () => {
    db.insert(event).values(eventRow('event-property')).run();
    db.insert(event)
      .values({ ...eventRow('event-wall'), roomId: 'room-1', wallId: 'wall-1' })
      .run();

    expect(
      db
        .select({ id: event.id, roomId: event.roomId, wallId: event.wallId })
        .from(event)
        .orderBy(asc(event.id))
        .all(),
    ).toEqual([
      { id: 'event-property', roomId: null, wallId: null },
      { id: 'event-wall', roomId: 'room-1', wallId: 'wall-1' },
    ]);
    expect(db.all(sql`PRAGMA foreign_key_check`)).toEqual([]);
  });

  // NO ACTION: the database never deletes or nulls a row by itself. Each parent below is
  // referenced by exactly one row, so the named foreign key is the one that refuses.
  describe('T3: refuses a hard delete of a referenced row', () => {
    beforeEach(() => {
      db.insert(property)
        .values({ ...syncFields('property-2'), name: 'Ferienhaus' })
        .run();
      db.insert(room)
        .values({ ...syncFields('room-2'), floorId: 'floor-1', name: 'Flur', sortOrder: 1 })
        .run();
      db.insert(wall)
        .values({ ...syncFields('wall-2'), roomId: 'room-1', name: 'Südwand' })
        .run();
      db.insert(event).values(eventRow('event-elsewhere', 'property-2')).run();
      db.insert(event)
        .values({ ...eventRow('event-room'), roomId: 'room-2' })
        .run();
      db.insert(event)
        .values({ ...eventRow('event-wall'), roomId: 'room-1', wallId: 'wall-2' })
        .run();
      db.insert(event)
        .values({ ...eventRow('event-contact'), contactId: 'contact-1' })
        .run();
      for (const link of LINK_TABLES) {
        const eventId = `event-${link.table}`;
        db.insert(event).values(eventRow(eventId)).run();
        insertLink(link, { id: `${link.table}-1`, eventId, targetId: link.targets[0] });
      }
    });

    it.each([
      { parent: 'event', id: 'event-event_photo', child: 'event_photo', column: 'event_id' },
      { parent: 'event', id: 'event-event_material', child: 'event_material', column: 'event_id' },
      { parent: 'event', id: 'event-event_document', child: 'event_document', column: 'event_id' },
      { parent: 'photo', id: 'photo-1', child: 'event_photo', column: 'photo_id' },
      { parent: 'material', id: 'material-1', child: 'event_material', column: 'material_id' },
      { parent: 'document', id: 'document-1', child: 'event_document', column: 'document_id' },
      { parent: 'property', id: 'property-2', child: 'event', column: 'property_id' },
      { parent: 'room', id: 'room-2', child: 'event', column: 'room_id' },
      { parent: 'wall', id: 'wall-2', child: 'event', column: 'wall_id' },
      { parent: 'contact', id: 'contact-1', child: 'event', column: 'contact_id' },
    ] as const)(
      'refuses $parent $id while a $child points at it through $column, and keeps both rows',
      ({ parent, id, child, column }) => {
        const children = idsWhere(child, column, id);
        expect(children).toHaveLength(1);

        expect(() =>
          db.$client.prepare(`DELETE FROM ${quoted(parent)} WHERE id = ?`).run(id),
        ).toThrow(/FOREIGN KEY constraint failed/);
        expect(idsWhere(parent, 'id', id)).toEqual([id]);
        expect(idsWhere(child, column, id)).toEqual(children);
      },
    );
  });

  describe.each(LINK_TABLES)('$table', (link) => {
    const [first, second] = link.targets;

    beforeEach(() => {
      db.insert(event).values(eventRow('event-1')).run();
      db.insert(event).values(eventRow('event-2')).run();
    });

    it('T4: allows one active link per pair, and a new one once the old one is trashed', () => {
      insertLink(link, { id: 'link-1', eventId: 'event-1', targetId: first });

      expect(() => insertLink(link, { id: 'link-2', eventId: 'event-1', targetId: first })).toThrow(
        /UNIQUE constraint failed/,
      );

      db.$client
        .prepare(`UPDATE ${quoted(link.table)} SET deleted_at = ?, updated_at = ? WHERE id = ?`)
        .run(LATER, LATER, 'link-1');
      insertLink(link, { id: 'link-2', eventId: 'event-1', targetId: first });

      expect(storedLinks(link)).toEqual([
        ['link-1', 'event-1', first, LATER],
        ['link-2', 'event-1', first, null],
      ]);
    });

    it('T4: links one row to two events, and two rows to one event', () => {
      insertLink(link, { id: 'link-1', eventId: 'event-1', targetId: first });
      insertLink(link, { id: 'link-2', eventId: 'event-2', targetId: first });
      insertLink(link, { id: 'link-3', eventId: 'event-1', targetId: second });

      expect(storedLinks(link)).toEqual([
        ['link-1', 'event-1', first, null],
        ['link-2', 'event-2', first, null],
        ['link-3', 'event-1', second, null],
      ]);
    });

    // A restore from the trash clears `deleted_at`. The repository checks for an active link
    // first (packages/home-core/CLAUDE.md); the index refuses if it does not.
    it('T5: refuses to restore a trashed link while the pair has an active one', () => {
      insertLink(link, { id: 'link-1', eventId: 'event-1', targetId: first }, LATER);
      insertLink(link, { id: 'link-2', eventId: 'event-1', targetId: first });

      expect(() =>
        db.$client
          .prepare(
            `UPDATE ${quoted(link.table)} SET deleted_at = NULL, updated_at = ? WHERE id = ?`,
          )
          .run(LATER, 'link-1'),
      ).toThrow(/UNIQUE constraint failed/);
      expect(storedLinks(link)).toEqual([
        ['link-1', 'event-1', first, LATER],
        ['link-2', 'event-1', first, null],
      ]);
    });
  });

  it('T6: stores an omitted currency as the text EUR, and the cost as an exact INTEGER', () => {
    db.insert(event)
      .values({ ...eventRow('event-1'), costCents: 0 })
      .run();
    db.insert(event)
      .values({ ...eventRow('event-2'), costCents: 40_000 })
      .run();
    db.insert(event)
      .values({ ...eventRow('event-3'), costCents: Number.MAX_SAFE_INTEGER })
      .run();
    db.insert(event).values(eventRow('event-4')).run();

    expect(storedEventColumn('currency')).toEqual([
      { type: 'text', value: 'EUR' },
      { type: 'text', value: 'EUR' },
      { type: 'text', value: 'EUR' },
      { type: 'text', value: 'EUR' },
    ]);
    expect(storedEventColumn('cost_cents')).toEqual([
      { type: 'integer', value: 0 },
      { type: 'integer', value: 40_000 },
      { type: 'integer', value: Number.MAX_SAFE_INTEGER },
      { type: 'null', value: null },
    ]);
    expect(
      db.select({ costCents: event.costCents }).from(event).orderBy(asc(event.id)).all(),
    ).toEqual([
      { costCents: 0 },
      { costCents: 40_000 },
      { costCents: Number.MAX_SAFE_INTEGER },
      { costCents: null },
    ]);
  });

  // Calendar days, not timestamps: TEXT affinity keeps the string exactly as written.
  it('T7: stores started_on and ended_on as TEXT, exactly as given', () => {
    db.insert(event)
      .values({ ...eventRow('event-1'), startedOn: '2027-03-01', endedOn: '2027-03-19' })
      .run();

    expect(storedEventColumn('started_on')).toEqual([{ type: 'text', value: '2027-03-01' }]);
    expect(storedEventColumn('ended_on')).toEqual([{ type: 'text', value: '2027-03-19' }]);
  });

  it('T8: reads every row back field for field', () => {
    const fullEvent = {
      ...eventRow('event-1'),
      roomId: 'room-1',
      wallId: 'wall-1',
      title: 'Fliesen erneuert',
      kind: 'repair' as const,
      startedOn: '2027-03-01',
      endedOn: '2027-03-19',
      costCents: 1_250_000,
      currency: 'EUR' as const,
      contactId: 'contact-1',
      note: 'Inklusive Abdichtung',
    };
    const links = {
      photo: { ...syncFields('event-photo-1'), eventId: 'event-1', photoId: 'photo-1' },
      material: { ...syncFields('event-material-1'), eventId: 'event-1', materialId: 'material-1' },
      document: { ...syncFields('event-document-1'), eventId: 'event-1', documentId: 'document-1' },
    };
    db.insert(event).values(fullEvent).run();
    db.insert(eventPhoto).values(links.photo).run();
    db.insert(eventMaterial).values(links.material).run();
    db.insert(eventDocument).values(links.document).run();

    expect(db.select().from(event).all()).toEqual([fullEvent]);
    expect(db.select().from(eventPhoto).all()).toEqual([links.photo]);
    expect(db.select().from(eventMaterial).all()).toEqual([links.material]);
    expect(db.select().from(eventDocument).all()).toEqual([links.document]);
    expect(db.all(sql`PRAGMA foreign_key_check`)).toEqual([]);
  });

  it('T8: fills every optional column of a minimal event with NULL or its default', () => {
    db.insert(event).values(eventRow('event-1')).run();

    expect(db.select().from(event).where(eq(event.id, 'event-1')).all()).toEqual([
      {
        ...eventRow('event-1'),
        roomId: null,
        wallId: null,
        endedOn: null,
        costCents: null,
        currency: 'EUR',
        contactId: null,
        note: null,
      },
    ]);
  });
});

// Synthetic lowercase UUID v7 IDs: the write helpers refuse any other.
const IDS = {
  property: '019a8f3c-5e2b-7d41-9c3a-000000000001',
  floor: '019a8f3c-5e2b-7d41-9c3a-000000000002',
  room: '019a8f3c-5e2b-7d41-9c3a-000000000003',
  photo: '019a8f3c-5e2b-7d41-9c3a-000000000004',
  material: '019a8f3c-5e2b-7d41-9c3a-000000000005',
  document: '019a8f3c-5e2b-7d41-9c3a-000000000006',
  event: '019a8f3c-5e2b-7d41-9c3a-000000000e01',
  otherEvent: '019a8f3c-5e2b-7d41-9c3a-000000000e02',
  eventPhoto: '019a8f3c-5e2b-7d41-9c3a-000000000f01',
  eventMaterial: '019a8f3c-5e2b-7d41-9c3a-000000000f02',
  eventDocument: '019a8f3c-5e2b-7d41-9c3a-000000000f03',
} as const;

const newEvent = (id: string): NewRow<'event'> => ({
  id,
  propertyId: IDS.property,
  roomId: IDS.room,
  wallId: null,
  title: 'Bad saniert',
  kind: 'renovation',
  startedOn: '2027-03-01',
  endedOn: null,
  costCents: 40_000,
  currency: 'EUR',
  contactId: null,
  note: null,
});

describe('T9: the write helpers on the timeline tables', () => {
  let opened: MigratedTestDatabase;
  let context: WriteContext;

  beforeEach(() => {
    opened = openMigratedDatabase();
    context = { db: opened.database, clock: steppingClock(), deviceId: opened.deviceId };
    writeTransaction(context, (writer) => {
      insertEntity(writer, 'property', {
        id: IDS.property,
        name: 'Haus',
        address: null,
        coverPhotoId: null,
      });
      insertEntity(writer, 'floor', {
        id: IDS.floor,
        propertyId: IDS.property,
        name: 'EG',
        sortOrder: 0,
      });
      insertEntity(writer, 'room', {
        id: IDS.room,
        floorId: IDS.floor,
        name: 'Bad',
        notes: null,
        sortOrder: 0,
      });
      insertEntity(writer, 'photo', {
        id: IDS.photo,
        propertyId: IDS.property,
        roomId: IDS.room,
        wallId: null,
        filePath: `photo/${IDS.photo}.jpg`,
        widthPx: 4000,
        heightPx: 3000,
        stage: 'finished',
        takenAt: NOW,
        note: null,
      });
      insertEntity(writer, 'material', {
        id: IDS.material,
        roomId: IDS.room,
        wallId: null,
        category: 'tile',
        manufacturer: null,
        product: null,
        colorCode: null,
        batch: null,
        quantity: null,
        unit: null,
        shop: null,
        purchasedAt: null,
        labelPhotoId: null,
      });
      insertEntity(writer, 'document', {
        id: IDS.document,
        propertyId: IDS.property,
        roomId: null,
        deviceId: null,
        contactId: null,
        title: 'Rechnung Fliesenleger',
        vendor: null,
        date: null,
        amountCents: null,
        currency: 'EUR',
        warrantyUntil: null,
        filePath: `document/${IDS.document}.pdf`,
        fileType: 'pdf',
        kind: 'invoice',
      });
    });
  });

  afterEach(() => {
    opened.client.close();
  });

  const entries = () =>
    opened.database
      .select({ entity: changeLog.entity, entityId: changeLog.entityId, op: changeLog.op })
      .from(changeLog)
      .orderBy(asc(changeLog.id))
      .all();

  it('writes an event and one link of each kind, each with its insert entry', () => {
    const before = entries();

    writeTransaction(context, (writer) => {
      insertEntity(writer, 'event', newEvent(IDS.event));
      insertEntity(writer, 'event_photo', {
        id: IDS.eventPhoto,
        eventId: IDS.event,
        photoId: IDS.photo,
      });
      insertEntity(writer, 'event_material', {
        id: IDS.eventMaterial,
        eventId: IDS.event,
        materialId: IDS.material,
      });
      insertEntity(writer, 'event_document', {
        id: IDS.eventDocument,
        eventId: IDS.event,
        documentId: IDS.document,
      });
    });

    expect(entries().slice(before.length)).toEqual([
      { entity: 'event', entityId: IDS.event, op: 'insert' },
      { entity: 'event_photo', entityId: IDS.eventPhoto, op: 'insert' },
      { entity: 'event_material', entityId: IDS.eventMaterial, op: 'insert' },
      { entity: 'event_document', entityId: IDS.eventDocument, op: 'insert' },
    ]);
    expect(opened.database.select({ id: event.id }).from(event).all()).toEqual([{ id: IDS.event }]);
    for (const table of [eventPhoto, eventMaterial, eventDocument]) {
      expect(opened.database.select().from(table).all()).toHaveLength(1);
    }
  });

  it.each([
    ['a kind outside EVENT_KINDS', { kind: 'party' }, 'kind'],
    ['a currency outside CURRENCIES', { currency: 'CHF' }, 'currency'],
  ])('refuses %s as unknownEnumValue and writes nothing', (_case, change, column) => {
    const before = entries();
    const row = { ...newEvent(IDS.otherEvent), ...change } as unknown as NewRow<'event'>;

    const rejection = rejectionOf(() =>
      writeTransaction(context, (writer) => insertEntity(writer, 'event', row)),
    );

    expect(rejection).toMatchObject({ code: 'unknownEnumValue', entity: 'event', column });
    expect(opened.database.select().from(event).all()).toEqual([]);
    expect(entries()).toEqual(before);
  });

  it('refuses a cost in cents that is no integer as unsafeInteger and writes nothing', () => {
    const before = entries();
    const row = { ...newEvent(IDS.otherEvent), costCents: 1.5 };

    const rejection = rejectionOf(() =>
      writeTransaction(context, (writer) => insertEntity(writer, 'event', row)),
    );

    expect(rejection).toMatchObject({
      code: 'unsafeInteger',
      entity: 'event',
      column: 'cost_cents',
    });
    expect(opened.database.select().from(event).all()).toEqual([]);
    expect(entries()).toEqual(before);
  });
});

// Checked by `pnpm typecheck` (tsconfig.test.json), not at runtime: Vitest's expectTypeOf does
// nothing when the test runs.
describe('timeline row types', () => {
  it('carry the sync fields', () => {
    expectTypeOf<Pick<typeof event.$inferSelect, keyof SyncFields>>().toEqualTypeOf<SyncFields>();
    expectTypeOf<
      Pick<typeof eventPhoto.$inferSelect, keyof SyncFields>
    >().toEqualTypeOf<SyncFields>();
    expectTypeOf<
      Pick<typeof eventMaterial.$inferSelect, keyof SyncFields>
    >().toEqualTypeOf<SyncFields>();
    expectTypeOf<
      Pick<typeof eventDocument.$inferSelect, keyof SyncFields>
    >().toEqualTypeOf<SyncFields>();
  });

  it('type the enums, the cost, the calendar days and the optional references', () => {
    type EventRow = typeof event.$inferSelect;

    expectTypeOf<EventRow['kind']>().toEqualTypeOf<EventKind>();
    expectTypeOf<EventRow['currency']>().toEqualTypeOf<Currency>();
    expectTypeOf<EventRow['costCents']>().toEqualTypeOf<number | null>();
    expectTypeOf<EventRow['startedOn']>().toEqualTypeOf<string>();
    expectTypeOf<EventRow['endedOn']>().toEqualTypeOf<string | null>();
    expectTypeOf<EventRow['propertyId']>().toEqualTypeOf<string>();
    expectTypeOf<EventRow['roomId']>().toEqualTypeOf<string | null>();
    expectTypeOf<EventRow['wallId']>().toEqualTypeOf<string | null>();
    expectTypeOf<EventRow['contactId']>().toEqualTypeOf<string | null>();
    expectTypeOf<(typeof eventPhoto.$inferSelect)['photoId']>().toEqualTypeOf<string>();
    expectTypeOf<(typeof eventMaterial.$inferSelect)['materialId']>().toEqualTypeOf<string>();
    expectTypeOf<(typeof eventDocument.$inferSelect)['documentId']>().toEqualTypeOf<string>();
  });

  it('make currency optional on insert, because it has a default', () => {
    expectTypeOf<typeof event.$inferInsert>()
      .toHaveProperty('currency')
      .toEqualTypeOf<Currency | undefined>();
    expectTypeOf<ReturnType<typeof eventRow>>().toExtend<typeof event.$inferInsert>();
  });
});
