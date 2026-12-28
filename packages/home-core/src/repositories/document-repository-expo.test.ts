/**
 * The Document repository, and the Device's room change that moves its documents along, on
 * `openExpoLikeDatabase`, which keeps statements active as expo-sqlite does (#127): every read and
 * write works there, commits and leaves no statement active. Synthetic data only.
 */
import { randomFillSync } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setUpConnection } from '../database/connection';
import type { DocumentInput } from '../entities/document';
import { runMigrations } from '../migrations/runner';
import { ensureDeviceId } from '../store/device-id';
import { openExpoLikeDatabase, type ExpoLikeDatabase } from '../testing/expo-like-database';
import { expoSqliteDriverError, failingWhen } from '../testing/failing-database';
import { databaseErrorOf, steppingClock, valueOf } from '../testing/repository-test-kit';
import {
  contactRow,
  deviceRow,
  floorRow,
  insertRow,
  loggedChanges,
  propertyRow,
  roomRow,
  storedRow,
} from '../testing/trash-seed';
import { createUuidV7Generator } from '../uuid';
import type { RepositoryContext } from './context';
import { createDeviceRepository } from './device-repository';
import { createDocumentRepository, type DocumentRepository } from './document-repository';

const PROPERTY = '019a8f3c-5e2b-7d41-9c3a-000000000001';
const OTHER_PROPERTY = '019a8f3c-5e2b-7d41-9c3a-000000000002';
const FLOOR = '019a8f3c-5e2b-7d41-9c3a-000000000011';
const ROOM = '019a8f3c-5e2b-7d41-9c3a-000000000031';
const SECOND_ROOM = '019a8f3c-5e2b-7d41-9c3a-000000000032';
const FOREIGN_CONTACT = '019a8f3c-5e2b-7d41-9c3a-0000000000c1';
const DEVICE = '019a8f3c-5e2b-7d41-9c3a-0000000000d1';
const DOC_A = '019a8f3c-5e2b-7d41-9c3a-0000000000e1';
const DOC_B = '019a8f3c-5e2b-7d41-9c3a-0000000000e2';

/** An invoice for DEVICE in ROOM. */
const INVOICE: DocumentInput = {
  propertyId: PROPERTY,
  roomId: ROOM,
  deviceId: DEVICE,
  title: 'Rechnung',
  kind: 'invoice',
  date: '2024-03-01',
  amountCents: 129_900,
  filePath: 'document/a.pdf',
  fileType: 'pdf',
};

describe('DocumentRepository on the expo-sqlite stand-in', () => {
  let opened: ExpoLikeDatabase;
  let context: RepositoryContext;
  let documents: DocumentRepository;

  /** The result of `run`, after checking that it left no statement active. */
  const settled = <T>(run: () => T): T => {
    const result = run();
    expect(opened.activeStatements()).toBe(0);
    return result;
  };

  beforeEach(() => {
    opened = openExpoLikeDatabase(':memory:');
    setUpConnection(opened.db);
    const clock = steppingClock();
    const db = runMigrations(opened.db, { clock, copyBeforeMigrating: { kind: 'none' } }).database;
    if (db === null) throw new Error('the bundled migrations did not run to the end');
    const deviceId = ensureDeviceId(
      db,
      createUuidV7Generator({ clock, randomValues: (bytes) => randomFillSync(bytes) }),
    );
    context = { db, clock, deviceId };
    documents = createDocumentRepository(context);
    insertRow(db, 'property', propertyRow(PROPERTY));
    insertRow(db, 'property', propertyRow(OTHER_PROPERTY));
    insertRow(db, 'floor', floorRow(FLOOR, PROPERTY));
    insertRow(db, 'room', roomRow(ROOM, FLOOR));
    insertRow(db, 'room', roomRow(SECOND_ROOM, FLOOR));
    insertRow(db, 'contact', contactRow(FOREIGN_CONTACT, OTHER_PROPERTY));
    insertRow(db, 'device', deviceRow(DEVICE, { propertyId: PROPERTY, roomId: ROOM }));
  });

  afterEach(() => {
    opened.close();
  });

  it('creates, reads, sums and changes documents and leaves no statement active', () => {
    const dated = settled(() => valueOf(documents.create(DOC_A, INVOICE)));
    const undated = settled(() => valueOf(documents.create(DOC_B, { ...INVOICE, date: null })));

    expect(settled(() => documents.findById(DOC_A))).toEqual(dated);
    expect(settled(() => documents.listByProperty(PROPERTY))).toEqual([dated, undated]);
    expect(settled(() => documents.listByRoom(ROOM))).toEqual([dated, undated]);
    expect(settled(() => documents.listByDevice(DEVICE))).toEqual([dated, undated]);

    settled(() => valueOf(documents.update(DOC_A, { title: 'Quittung' })));
    settled(() => documents.setContact(DOC_A, FOREIGN_CONTACT));
    settled(() => documents.setAssignment(DOC_A, { roomId: SECOND_ROOM, deviceId: null }));
    // A day refused against the stored one ends its transaction too.
    expect(settled(() => documents.update(DOC_A, { warrantyUntil: '2024-02-29' })).ok).toBe(false);

    expect(storedRow(opened.db, 'document', DOC_A)).toMatchObject({
      title: 'Quittung',
      vendor: 'Synthetic contact',
      contact_id: FOREIGN_CONTACT,
      room_id: SECOND_ROOM,
      device_id: null,
      warranty_until: null,
    });
    expect(storedRow(opened.db, 'contact', FOREIGN_CONTACT)).toMatchObject({ property_id: null });
    expect(settled(() => documents.listByContact(FOREIGN_CONTACT))).toHaveLength(1);
    expect(settled(() => documents.sumInvoicesByContact(FOREIGN_CONTACT))).toEqual({
      totalCents: 129_900,
      withoutAmount: 0,
    });
  });

  it('changes fields, assignment and contact in one committed transaction', () => {
    valueOf(documents.create(DOC_A, INVOICE));

    settled(() =>
      valueOf(
        documents.change(DOC_A, {
          title: 'Quittung',
          roomId: SECOND_ROOM,
          deviceId: null,
          contactId: FOREIGN_CONTACT,
        }),
      ),
    );
    expect(
      settled(() => databaseErrorOf(() => documents.change(DOC_A, { deviceId: DEVICE }))).detail,
    ).toMatchObject({ code: 'assignment-mismatch', column: 'room_id' });

    expect(storedRow(opened.db, 'document', DOC_A)).toMatchObject({
      title: 'Quittung',
      vendor: 'Synthetic contact',
      contact_id: FOREIGN_CONTACT,
      room_id: SECOND_ROOM,
      device_id: null,
    });
  });

  it('moves the documents of a device along with its room, in one commit', () => {
    valueOf(documents.create(DOC_A, INVOICE));
    valueOf(documents.create(DOC_B, INVOICE));
    const entriesBefore = loggedChanges(opened.db).length;

    settled(() => createDeviceRepository(context).setRoom(DEVICE, SECOND_ROOM));

    expect(documents.listByRoom(SECOND_ROOM).map(({ id }) => id)).toEqual([DOC_B, DOC_A]);
    const changedAt = loggedChanges(opened.db).at(-1)?.changed_at;
    const entry = { op: 'update', changed_fields: '["room_id"]', changed_at: changedAt };
    expect(loggedChanges(opened.db).slice(entriesBefore)).toEqual([
      { ...entry, entity: 'device', entity_id: DEVICE },
      { ...entry, entity: 'document', entity_id: DOC_A },
      { ...entry, entity: 'document', entity_id: DOC_B },
    ]);
  });

  // ADR-0058 and ADR-0060 §1: what the app tells apart after a failed create.
  it('reports each kind of a failed create so that the app can tell them apart', () => {
    const failing = (matches: (text: string) => boolean, afterRunning = false) =>
      createDocumentRepository({
        ...context,
        // SQLite's result code 10 is SQLITE_IOERR.
        db: failingWhen(context.db, { matches, error: expoSqliteDriverError(10), afterRunning }),
      });
    const detailOf = (repository: DocumentRepository, input = INVOICE) =>
      settled(() => databaseErrorOf(() => repository.create(DOC_A, input))).detail;
    const isCommit = (text: string): boolean => text === 'COMMIT';

    // Certainly nothing stored.
    expect(settled(() => documents.create(DOC_A, { ...INVOICE, title: '' }))).toMatchObject({
      ok: false,
      error: { kind: 'validation' },
    });
    expect(detailOf(documents, { ...INVOICE, roomId: SECOND_ROOM })).toEqual({
      code: 'assignment-mismatch',
      entity: 'document',
      column: 'room_id',
    });
    expect(detailOf(failing((text) => text === 'BEGIN IMMEDIATE'))).toMatchObject({
      code: 'write-failed',
      step: 'begin',
    });
    opened.db.run(
      sql`CREATE TEMP TRIGGER fail_document BEFORE INSERT ON document
          BEGIN SELECT RAISE(ABORT, 'synthetic document failure'); END`,
    );
    expect(detailOf(documents)).toMatchObject({ code: 'write-failed', step: 'statement' });
    opened.db.run(sql`DROP TRIGGER fail_document`);
    expect(storedRow(opened.db, 'document', DOC_A)).toBeUndefined();

    // The row may be stored; here the first one is not, and the second one is.
    expect(detailOf(failing(isCommit))).toMatchObject({ code: 'write-failed', step: 'commit' });
    expect(storedRow(opened.db, 'document', DOC_A)).toBeUndefined();
    expect(detailOf(failing(isCommit, true))).toMatchObject({
      code: 'write-failed',
      step: 'commit',
    });
    expect(storedRow(opened.db, 'document', DOC_A)).toBeDefined();
    expect(detailOf(documents)).toEqual({ code: 'entity-exists', entity: 'document', id: DOC_A });
    const isEnd = (text: string): boolean => isCommit(text) || text === 'ROLLBACK';
    expect(databaseErrorOf(() => failing(isEnd).create(DOC_B, INVOICE)).detail).toEqual({
      code: 'rollback-failed',
    });
  });
});
