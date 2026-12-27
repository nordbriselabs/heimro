/**
 * Contact, Device and Document as roots of the soft-delete cascade (#470; spec → "Edge cases";
 * ADR-0026, points 1, 2 and 6): their repositories count, trash and restore through the one engine
 * of #1 (`trash-cascade.ts`, `trash-restore.ts`), and `purgeGroup` takes their groups as they are.
 * Rows are seeded by raw SQL (`src/testing/trash-seed.ts`); synthetic data only.
 */
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { findFilePathColumns, readReferencedFilePaths } from '../backup/file-paths';
import { selectPurgedFilesToDelete } from '../backup/purged-files';
import { purgeGroup } from '../store/purge-group';
import type { WriteContext } from '../store/transaction';
import { SYNCED_ENTITIES, type SyncedEntity } from '../sync';
import { openMigratedDatabase, type MigratedTestDatabase } from '../testing/migrated-database';
import {
  databaseErrorOf,
  failChangeLogInserts,
  NON_STRING_IDS,
  rejectionOf,
  steppingClock,
  trashRow,
  type SteppingClock,
} from '../testing/repository-test-kit';
import { openNodeScratchDatabase } from '../testing/scratch-database';
import {
  contactRow,
  deviceRow,
  documentRow,
  eventRow,
  floorRow,
  insertRow,
  loggedChanges,
  propertyRow,
  roomRow,
  setColumn,
  storedRow,
  storedState,
} from '../testing/trash-seed';
import { createContactRepository, type ContactRepository } from './contact-repository';
import { createDeviceRepository, type DeviceRepository } from './device-repository';
import { createDocumentRepository, type DocumentRepository } from './document-repository';
import {
  createTrashRepository,
  type CascadeCounts,
  type CascadeRoot,
  type TrashRepository,
} from './trash-repository';

// Synthetic IDs, lowercase UUID v7 in form.
const id = (suffix: string): string => `019a8f3c-5e2b-7d41-9c3a-${suffix.padStart(12, '0')}`;
const PROPERTY = id('a1');
const OTHER_PROPERTY = id('a12');
const FLOOR = id('a2');
const ROOM = id('a3');
const ROOM_2 = id('a32');
const CONTACT = id('c1');
const DEVICE = id('d1');
/** A Document of DEVICE in ROOM, linked to CONTACT, with a reminder and an event link. */
const DOCUMENT = id('e1');
/** A Document of DEVICE in ROOM without links of its own. */
const SECOND_DOCUMENT = id('e2');
const REMINDER = id('f1');
const SECOND_REMINDER = id('f2');
const EVENT = id('b1');
const EVENT_DOCUMENT = id('b2');
const SECOND_EVENT_DOCUMENT = id('b3');

const ACTIVE = { deleted_at: null, trash_group_id: null };
const VENDOR = 'Synthetic vendor';
const pathOf = (documentId: string): string => `document/${documentId}.pdf`;

describe('Contact, Device and Document as cascade roots', () => {
  let opened: MigratedTestDatabase;
  let clock: SteppingClock;
  let context: WriteContext;
  let contacts: ContactRepository;
  let devices: DeviceRepository;
  let documents: DocumentRepository;
  let trash: TrashRepository;

  const lastTime = (): number => {
    const time = clock.readings.at(-1);
    if (time === undefined) throw new Error('no transaction has read the clock');
    return time;
  };

  const row = (table: SyncedEntity, rowId: string): Record<string, unknown> => {
    const stored = storedRow(opened.database, table, rowId);
    if (stored === undefined) throw new Error(`no ${table} row ${rowId}`);
    return stored;
  };

  const sync = (table: SyncedEntity, rowId: string): Record<string, unknown> => {
    const stored = row(table, rowId);
    return { deleted_at: stored['deleted_at'], trash_group_id: stored['trash_group_id'] };
  };

  /** The rows stored with the marker `rootId`, per table, the root itself not counted. */
  const movedRows = (rootId: string): CascadeCounts => {
    const counts: Partial<Record<SyncedEntity, number>> = {};
    for (const table of SYNCED_ENTITIES) {
      const [found] = opened.database.all<{ n: number }>(
        sql`SELECT count(*) AS n FROM ${sql.identifier(table)} WHERE trash_group_id = ${rootId} AND id <> ${rootId}`,
      );
      if (found !== undefined && found.n > 0) counts[table] = found.n;
    }
    return counts;
  };

  /** The stored rows without `updated_at`, which every write changes, and without the log. */
  const storedValues = (): Record<string, readonly unknown[]> =>
    Object.fromEntries(
      Object.entries(storedState(opened.database))
        .filter(([table]) => table !== 'change_log')
        .map(([table, rows]) => [
          table,
          rows.map((stored) => ({ ...(stored as object), updated_at: 0 })),
        ]),
    );

  beforeEach(() => {
    opened = openMigratedDatabase();
    clock = steppingClock();
    context = { db: opened.database, clock, deviceId: opened.deviceId };
    contacts = createContactRepository(context);
    devices = createDeviceRepository(context);
    documents = createDocumentRepository(context);
    trash = createTrashRepository(context);
    const { database: db } = opened;
    const inRoom = { propertyId: PROPERTY, roomId: ROOM };
    insertRow(db, 'property', propertyRow(PROPERTY));
    insertRow(db, 'property', propertyRow(OTHER_PROPERTY));
    insertRow(db, 'floor', floorRow(FLOOR, PROPERTY));
    insertRow(db, 'room', roomRow(ROOM, FLOOR));
    insertRow(db, 'room', roomRow(ROOM_2, FLOOR));
    insertRow(db, 'contact', contactRow(CONTACT, PROPERTY));
    insertRow(db, 'device', deviceRow(DEVICE, inRoom, CONTACT));
    insertRow(db, 'document', {
      ...documentRow(DOCUMENT, inRoom, CONTACT),
      device_id: DEVICE,
      vendor: VENDOR,
    });
    insertRow(db, 'document', { ...documentRow(SECOND_DOCUMENT, inRoom), device_id: DEVICE });
    for (const [reminderId, documentId] of [
      [REMINDER, DOCUMENT],
      [SECOND_REMINDER, SECOND_DOCUMENT],
    ] as const) {
      insertRow(db, 'reminder', {
        id: reminderId,
        document_id: documentId,
        remind_at: '2027-01-01',
      });
    }
    insertRow(db, 'event', { ...eventRow(EVENT, PROPERTY), contact_id: CONTACT, room_id: ROOM });
    for (const [linkId, documentId] of [
      [EVENT_DOCUMENT, DOCUMENT],
      [SECOND_EVENT_DOCUMENT, SECOND_DOCUMENT],
    ] as const) {
      insertRow(db, 'event_document', { id: linkId, event_id: EVENT, document_id: documentId });
    }
  });

  afterEach(() => {
    opened.client.close();
  });

  /** The three kinds, each with its repository, its root row and what goes along with it. */
  const KINDS = [
    { entity: 'contact', rootId: CONTACT, expected: {} },
    { entity: 'device', rootId: DEVICE, expected: {} },
    { entity: 'document', rootId: DOCUMENT, expected: { reminder: 1, event_document: 1 } },
  ] as const;
  const repositoryOf = (entity: (typeof KINDS)[number]['entity']) =>
    ({ contact: contacts, device: devices, document: documents })[entity];

  describe.each(KINDS)('$entity', ({ entity, rootId, expected }) => {
    it('previews what it moves, trashes one group and restores exactly it', () => {
      const repository = repositoryOf(entity);
      const before = storedValues();
      const rows = 1 + Object.keys(expected).length;

      const preview = repository.countCascade(rootId);
      expect(preview).toEqual(expected);
      expect(repository.moveToTrash(rootId)).toEqual(preview);
      expect(movedRows(rootId)).toEqual(preview);

      expect(sync(entity, rootId)).toEqual({ deleted_at: lastTime(), trash_group_id: rootId });
      expect(repository.findById(rootId)).toBeNull();
      const deletes = loggedChanges(opened.database);
      expect(deletes).toHaveLength(rows);
      expect(deletes.every((e) => e.op === 'delete' && e.changed_at === lastTime())).toBe(true);
      expect(deletes[0]).toMatchObject({ entity, entity_id: rootId });

      expect(repository.restore(rootId)).toEqual({
        restoredRows: rows,
        movedLinkRows: 0,
        clearedAssignments: [],
      });
      expect(storedValues()).toEqual(before);
    });

    it('is a root for the TrashRepository too', () => {
      const root: CascadeRoot = { entity, id: rootId };
      expect(trash.countCascade(root)).toEqual(expected);
      expect(trash.moveToTrash(root)).toEqual(expected);
      expect(trash.listGroups().map((group) => group.root)).toEqual([root]);
      expect(trash.restore(root).clearedAssignments).toEqual([]);
    });

    it('rolls a failed delete and a failed restore back as a whole', () => {
      const repository = repositoryOf(entity);
      const attempts = [() => repository.moveToTrash(rootId), () => repository.restore(rootId)];
      for (const run of attempts) {
        const before = storedState(opened.database);
        // The row's own statement has run when its change_log entry fails.
        failChangeLogInserts(opened.client);
        expect(databaseErrorOf(run).detail).toMatchObject({ code: 'write-failed' });
        expect(storedState(opened.database)).toEqual(before);
        opened.client.exec('DROP TRIGGER fail_change_log');
        run();
      }
      expect(sync(entity, rootId)).toEqual(ACTIVE);
    });

    it('refuses a missing or trashed row, and an ID that is no string before any SQL', () => {
      const repository = repositoryOf(entity);
      const missing = id('ff');
      for (const run of [
        () => repository.countCascade(missing),
        () => repository.moveToTrash(missing),
        () => repository.restore(missing),
        // Active, so no trash group.
        () => repository.restore(rootId),
      ]) {
        expect(databaseErrorOf(run).detail).toMatchObject({ code: 'entity-not-found', entity });
      }
      repository.moveToTrash(rootId);
      for (const run of [
        () => repository.countCascade(rootId),
        () => repository.moveToTrash(rootId),
      ]) {
        expect(databaseErrorOf(run).detail).toEqual({ code: 'entity-deleted', entity, id: rootId });
      }
      const readings = clock.readings.length;
      for (const [, bad] of NON_STRING_IDS) {
        for (const run of [
          () => repository.countCascade(bad as string),
          () => repository.moveToTrash(bad as string),
          () => repository.restore(bad as string),
        ]) {
          expect(rejectionOf(run)).toMatchObject({ code: 'invalidId', entity, column: 'id' });
        }
      }
      expect(clock.readings).toHaveLength(readings);
    });
  });

  describe('a Contact', () => {
    it('leaves its Devices, Documents and Events with their link and the vendor text', () => {
      const linked = () => ({
        device: row('device', DEVICE),
        document: row('document', DOCUMENT),
        event: row('event', EVENT),
      });
      const before = linked();

      contacts.moveToTrash(CONTACT);
      expect(linked()).toEqual(before);
      expect(before.document).toMatchObject({ contact_id: CONTACT, vendor: VENDOR, ...ACTIVE });

      contacts.restore(CONTACT);
      expect(linked()).toEqual(before);
      expect(documents.listByContact(CONTACT).map((item) => item.id)).toEqual([DOCUMENT]);
      expect(devices.listByContact(CONTACT).map((item) => item.id)).toEqual([DEVICE]);
    });

    it('comes back for all when its Property lies in another trash group, and says so', () => {
      contacts.moveToTrash(CONTACT);
      trash.moveToTrash({ entity: 'property', id: PROPERTY });

      expect(contacts.restore(CONTACT)).toEqual({
        restoredRows: 1,
        movedLinkRows: 0,
        clearedAssignments: [
          {
            entity: 'contact',
            id: CONTACT,
            column: 'property_id',
            trashedIn: { entity: 'property', id: PROPERTY },
          },
        ],
      });
      expect(contacts.findById(CONTACT)).toMatchObject({ propertyId: null });
      expect(contacts.listByProperty(OTHER_PROPERTY).map((item) => item.id)).toEqual([CONTACT]);
      expect(sync('property', PROPERTY)).toMatchObject({ trash_group_id: PROPERTY });
    });

    it('deleted for good, clears the links and leaves the vendor text on the Document', () => {
      contacts.moveToTrash(CONTACT);

      expect(purgeGroup(context, { entity: 'contact', id: CONTACT })).toEqual({
        filePaths: [],
        purgedRows: 1,
        clearedRows: 3,
      });
      expect(storedRow(opened.database, 'contact', CONTACT)).toBeUndefined();
      expect(row('device', DEVICE)).toMatchObject({ contact_id: null, ...ACTIVE });
      expect(row('event', EVENT)).toMatchObject({ contact_id: null, ...ACTIVE });
      expect(documents.findById(DOCUMENT)).toMatchObject({ contactId: null, vendor: VENDOR });
    });
  });

  describe('a Device', () => {
    it('leaves its Documents in their Room with the link, and has them again after the restore', () => {
      const before = [row('document', DOCUMENT), row('document', SECOND_DOCUMENT)];

      devices.moveToTrash(DEVICE);
      expect([row('document', DOCUMENT), row('document', SECOND_DOCUMENT)]).toEqual(before);
      expect(documents.listByRoom(ROOM)).toHaveLength(2);
      expect(documents.findById(DOCUMENT)).toMatchObject({ deviceId: DEVICE, roomId: ROOM });

      devices.restore(DEVICE);
      expect(devices.findById(DEVICE)).toMatchObject({ roomId: ROOM, contactId: CONTACT });
      expect(documents.listByDevice(DEVICE)).toHaveLength(2);
    });

    it('comes back without its Room when that lies in another trash group, and says so', () => {
      devices.moveToTrash(DEVICE);
      trash.moveToTrash({ entity: 'room', id: ROOM });

      expect(devices.restore(DEVICE).clearedAssignments).toEqual([
        {
          entity: 'device',
          id: DEVICE,
          column: 'room_id',
          trashedIn: { entity: 'room', id: ROOM },
        },
      ]);
      expect(devices.findById(DEVICE)).toMatchObject({ propertyId: PROPERTY, roomId: null });
    });

    // The Room took its Documents along, so they are not active when the Device loses its Room.
    // Moving them would lose the Room they come back to.
    it('restored without its Room, fits its Documents again once it is put back into it', () => {
      devices.moveToTrash(DEVICE);
      trash.moveToTrash({ entity: 'room', id: ROOM });
      devices.restore(DEVICE);
      expect(documents.listByDevice(DEVICE)).toEqual([]);

      trash.restore({ entity: 'room', id: ROOM });
      expect(devices.findById(DEVICE)).toMatchObject({ roomId: null });
      const restored = documents.listByDevice(DEVICE);
      expect(restored.map((item) => item.roomId)).toEqual([ROOM, ROOM]);

      devices.setRoom(DEVICE, ROOM);
      expect(devices.findById(DEVICE)).toMatchObject({ roomId: ROOM });
      expect(documents.listByDevice(DEVICE)).toEqual(restored);
    });

    // An active Document of it can only be in another, active Room by then: one restored after the
    // Device had moved. The restore writes the Device's group only.
    it('restored without its Room, leaves its active Documents in the Room they are in', () => {
      documents.moveToTrash(DOCUMENT);
      devices.setRoom(DEVICE, ROOM_2);
      documents.restore(DOCUMENT);
      devices.moveToTrash(DEVICE);
      trash.moveToTrash({ entity: 'room', id: ROOM_2 });
      const before = row('document', DOCUMENT);
      expect(before).toMatchObject({ room_id: ROOM, device_id: DEVICE, ...ACTIVE });
      const entries = loggedChanges(opened.database).length;

      expect(devices.restore(DEVICE)).toMatchObject({ restoredRows: 1 });

      expect(devices.findById(DEVICE)).toMatchObject({ roomId: null });
      expect(row('document', DOCUMENT)).toEqual(before);
      expect(loggedChanges(opened.database).slice(entries)).toEqual([
        {
          entity: 'device',
          entity_id: DEVICE,
          op: 'update',
          changed_fields: '["deleted_at","room_id","trash_group_id"]',
          changed_at: lastTime(),
        },
      ]);
      // Assigning the Device a Room takes the Document along again.
      devices.setRoom(DEVICE, ROOM);
      expect(documents.findById(DOCUMENT)).toMatchObject({ roomId: ROOM, deviceId: DEVICE });
    });

    it('deleted for good, clears the link of its Documents and names none of their files', () => {
      devices.moveToTrash(DEVICE);

      expect(purgeGroup(context, { entity: 'device', id: DEVICE })).toEqual({
        filePaths: [],
        purgedRows: 1,
        clearedRows: 2,
      });
      for (const documentId of [DOCUMENT, SECOND_DOCUMENT]) {
        expect(row('document', documentId)).toMatchObject({
          device_id: null,
          room_id: ROOM,
          file_path: pathOf(documentId),
          ...ACTIVE,
        });
      }
    });
  });

  describe('a Document', () => {
    /** The stored paths any row still names, as the purge's file step reads them. */
    const referencedPaths = (): readonly string[] =>
      readReferencedFilePaths(opened.database, findFilePathColumns(opened.database)).paths;

    it('takes its reminder and event link along, and leaves the Event, Device and Contact', () => {
      documents.moveToTrash(DOCUMENT);

      const trashed = { deleted_at: lastTime(), trash_group_id: DOCUMENT };
      expect(sync('reminder', REMINDER)).toEqual(trashed);
      expect(sync('event_document', EVENT_DOCUMENT)).toEqual(trashed);
      for (const [table, rowId] of [
        ['event', EVENT],
        ['device', DEVICE],
        ['contact', CONTACT],
        ['document', SECOND_DOCUMENT],
        ['reminder', SECOND_REMINDER],
        ['event_document', SECOND_EVENT_DOCUMENT],
      ] as const) {
        expect(sync(table, rowId)).toEqual(ACTIVE);
      }
      // The file stays needed: its path is stored and still counts as referenced.
      expect(row('document', DOCUMENT)).toMatchObject({ file_path: pathOf(DOCUMENT) });
      expect(referencedPaths()).toContain(pathOf(DOCUMENT));
    });

    it('does not count a reminder that is in the trash already, and does not bring it back', () => {
      trashRow(context, 'reminder', REMINDER);
      const ownTrash = sync('reminder', REMINDER);

      expect(documents.countCascade(DOCUMENT)).toEqual({ event_document: 1 });
      expect(documents.moveToTrash(DOCUMENT)).toEqual({ event_document: 1 });
      expect(movedRows(DOCUMENT)).toEqual({ event_document: 1 });
      expect(documents.restore(DOCUMENT)).toMatchObject({ restoredRows: 2 });
      expect(sync('reminder', REMINDER)).toEqual(ownTrash);
    });

    it('comes back without its Room when that lies in another trash group, and says so', () => {
      documents.moveToTrash(DOCUMENT);
      trash.moveToTrash({ entity: 'room', id: ROOM });
      // The Event of the Room is in the trash now, so the link waits there for it.
      expect(documents.restore(DOCUMENT)).toEqual({
        restoredRows: 2,
        movedLinkRows: 1,
        clearedAssignments: [
          {
            entity: 'document',
            id: DOCUMENT,
            column: 'room_id',
            trashedIn: { entity: 'room', id: ROOM },
          },
        ],
      });
      // The Device went with the Room; the link stays and works again after its restore.
      expect(documents.findById(DOCUMENT)).toMatchObject({ roomId: null, deviceId: DEVICE });
      expect(sync('event_document', EVENT_DOCUMENT)).toMatchObject({ trash_group_id: ROOM });
      trash.restore({ entity: 'room', id: ROOM });
      expect(sync('event_document', EVENT_DOCUMENT)).toEqual(ACTIVE);
    });

    it('rolls the whole cascade back when a write fails in the middle', () => {
      const before = storedState(opened.database);
      opened.client.exec(
        `CREATE TEMP TRIGGER fail_mid_cascade BEFORE UPDATE ON event_document
         BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END`,
      );

      expect(databaseErrorOf(() => documents.moveToTrash(DOCUMENT)).detail).toMatchObject({
        code: 'write-failed',
      });
      expect(storedState(opened.database)).toEqual(before);
    });

    it('trashes and restores one whose stored kind this version does not know, unchanged', () => {
      setColumn(opened.database, 'document', DOCUMENT, 'kind', 'synthetic_kind');

      documents.moveToTrash(DOCUMENT);
      documents.restore(DOCUMENT);

      expect(row('document', DOCUMENT)).toMatchObject({ kind: 'synthetic_kind', ...ACTIVE });
    });

    it('deleted for good, frees its own file only', () => {
      documents.moveToTrash(DOCUMENT);
      // Another Document in the trash keeps its file too.
      documents.moveToTrash(SECOND_DOCUMENT);

      const outcome = purgeGroup(context, { entity: 'document', id: DOCUMENT });

      expect(outcome).toEqual({ filePaths: [pathOf(DOCUMENT)], purgedRows: 3, clearedRows: 0 });
      expect(
        selectPurgedFilesToDelete(
          opened.database,
          [...outcome.filePaths, pathOf(SECOND_DOCUMENT)],
          { openScratchDatabase: openNodeScratchDatabase },
        ),
      ).toEqual({ deletable: [pathOf(DOCUMENT)], kept: 1, heldBy: null });
      for (const [table, rowId] of [
        ['reminder', REMINDER],
        ['event_document', EVENT_DOCUMENT],
      ] as const) {
        expect(storedRow(opened.database, table, rowId)).toBeUndefined();
      }
      expect(sync('event', EVENT)).toEqual(ACTIVE);
    });
  });
});
