/**
 * The Contact repository on `openExpoLikeDatabase`, which keeps statements active as expo-sqlite
 * does (#127): every read and write works there, commits and leaves no statement active.
 * Synthetic data only.
 */
import { randomFillSync } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setUpConnection } from '../database/connection';
import { runMigrations } from '../migrations/runner';
import { ensureDeviceId } from '../store/device-id';
import { openExpoLikeDatabase, type ExpoLikeDatabase } from '../testing/expo-like-database';
import { databaseErrorOf, steppingClock, valueOf } from '../testing/repository-test-kit';
import {
  contactRow,
  insertRow,
  loggedChanges,
  moveToTrash,
  propertyRow,
  storedRow,
} from '../testing/trash-seed';
import { createUuidV7Generator } from '../uuid';
import { createContactRepository, type ContactRepository } from './contact-repository';

const PROPERTY = '019a8f3c-5e2b-7d41-9c3a-000000000001';
const OTHER_PROPERTY = '019a8f3c-5e2b-7d41-9c3a-000000000002';
const TRASHED_PROPERTY = '019a8f3c-5e2b-7d41-9c3a-000000000003';
const CONTACT_A = '019a8f3c-5e2b-7d41-9c3a-0000000000c1';
const CONTACT_B = '019a8f3c-5e2b-7d41-9c3a-0000000000c2';
const FOREIGN_CONTACT = '019a8f3c-5e2b-7d41-9c3a-0000000000c3';
const TRASHED_CONTACT = '019a8f3c-5e2b-7d41-9c3a-0000000000c4';
const UNKNOWN_TRADE_CONTACT = '019a8f3c-5e2b-7d41-9c3a-0000000000c5';

describe('ContactRepository on the expo-sqlite stand-in', () => {
  let opened: ExpoLikeDatabase;
  let contacts: ContactRepository;

  /** How many rows `contact` holds, active or in the trash. */
  const storedContacts = (): number =>
    opened.db.all<{ n: number }>(sql`SELECT count(*) AS n FROM contact`)[0]?.n ?? -1;

  beforeEach(() => {
    opened = openExpoLikeDatabase(':memory:');
    setUpConnection(opened.db);
    const clock = steppingClock();
    const database = runMigrations(opened.db, {
      clock,
      copyBeforeMigrating: { kind: 'none' },
    }).database;
    if (database === null) throw new Error('the bundled migrations did not run to the end');
    const deviceId = ensureDeviceId(
      database,
      createUuidV7Generator({ clock, randomValues: (bytes) => randomFillSync(bytes) }),
    );
    contacts = createContactRepository({ db: database, clock, deviceId });
    insertRow(database, 'property', propertyRow(PROPERTY));
    insertRow(database, 'property', propertyRow(OTHER_PROPERTY));
    insertRow(database, 'property', propertyRow(TRASHED_PROPERTY));
    moveToTrash(database, 'property', TRASHED_PROPERTY, { marker: TRASHED_PROPERTY });
  });

  afterEach(() => {
    opened.close();
  });

  it('creates, finds, lists and updates contacts and leaves no statement active', () => {
    const own = valueOf(
      contacts.create(CONTACT_A, {
        propertyId: PROPERTY,
        name: 'Erika Beispiel',
        trade: 'electrical',
        phone: '030 0000000',
      }),
    );
    expect(opened.activeStatements()).toBe(0);
    const forAll = valueOf(
      contacts.create(CONTACT_B, { name: 'Zimmerei Beispiel', trade: 'carpentry' }),
    );
    expect(opened.activeStatements()).toBe(0);
    insertRow(opened.db, 'contact', contactRow(FOREIGN_CONTACT, OTHER_PROPERTY));
    insertRow(opened.db, 'contact', contactRow(TRASHED_CONTACT, PROPERTY));
    moveToTrash(opened.db, 'contact', TRASHED_CONTACT, { marker: TRASHED_CONTACT });

    expect(contacts.findById(CONTACT_A)).toEqual(own);
    expect(contacts.findById(TRASHED_CONTACT)).toBeNull();
    expect(opened.activeStatements()).toBe(0);

    expect(contacts.listByProperty(PROPERTY)).toEqual([own, forAll]);
    expect(opened.activeStatements()).toBe(0);

    const updated = valueOf(contacts.update(CONTACT_A, { phone: null, trade: 'heating' }));
    expect(opened.activeStatements()).toBe(0);
    expect(updated).toMatchObject({ propertyId: PROPERTY, phone: null, trade: 'heating' });
    expect(storedRow(opened.db, 'contact', CONTACT_A)).toMatchObject({
      property_id: PROPERTY,
      phone: null,
      trade: 'heating',
      deleted_at: null,
    });

    // An update without a new value commits too, and writes nothing.
    const entriesBefore = loggedChanges(opened.db).length;
    expect(valueOf(contacts.update(CONTACT_A, { trade: 'heating' }))).toEqual(updated);
    expect(opened.activeStatements()).toBe(0);
    expect(loggedChanges(opened.db)).toHaveLength(entriesBefore);
  });

  it('logs one entry per write, in the transaction of the row', () => {
    const entriesBefore = loggedChanges(opened.db).length;

    valueOf(contacts.create(CONTACT_A, { name: 'Erika Beispiel', trade: 'other' }));
    valueOf(contacts.update(CONTACT_A, { note: 'Neu' }));

    expect(loggedChanges(opened.db).slice(entriesBefore)).toEqual([
      expect.objectContaining({ entity: 'contact', entity_id: CONTACT_A, op: 'insert' }),
      expect.objectContaining({ entity: 'contact', entity_id: CONTACT_A, op: 'update' }),
    ]);
    expect(opened.activeStatements()).toBe(0);
  });

  it('rolls back a refused create and a refused retry, and stays usable', () => {
    const inTrash = databaseErrorOf(() =>
      contacts.create(CONTACT_A, {
        propertyId: TRASHED_PROPERTY,
        name: 'Erika Beispiel',
        trade: 'other',
      }),
    );
    expect(inTrash.detail).toEqual({
      code: 'entity-deleted',
      entity: 'property',
      id: TRASHED_PROPERTY,
    });
    expect(opened.activeStatements()).toBe(0);
    expect(storedContacts()).toBe(0);

    valueOf(contacts.create(CONTACT_A, { name: 'Erika Beispiel', trade: 'other' }));
    const retry = databaseErrorOf(() =>
      contacts.create(CONTACT_A, { name: 'Erika Beispiel', trade: 'other' }),
    );
    expect(retry.detail).toEqual({ code: 'entity-exists', entity: 'contact', id: CONTACT_A });
    expect(opened.activeStatements()).toBe(0);
    expect(storedContacts()).toBe(1);
  });

  it('fails every path with unknown-enum-value for a stored trade it does not know', () => {
    // Past the write helpers, as a newer app version could have stored it.
    insertRow(opened.db, 'contact', {
      ...contactRow(UNKNOWN_TRADE_CONTACT, PROPERTY),
      trade: 'gardening',
    });
    const expected = {
      code: 'unknown-enum-value',
      table: 'contact',
      id: UNKNOWN_TRADE_CONTACT,
      column: 'trade',
    };

    expect(databaseErrorOf(() => contacts.findById(UNKNOWN_TRADE_CONTACT)).detail).toEqual(
      expected,
    );
    expect(databaseErrorOf(() => contacts.listByProperty(PROPERTY)).detail).toEqual(expected);
    expect(
      databaseErrorOf(() => contacts.update(UNKNOWN_TRADE_CONTACT, { trade: 'other' })).detail,
    ).toEqual(expected);
    expect(opened.activeStatements()).toBe(0);
    expect(storedRow(opened.db, 'contact', UNKNOWN_TRADE_CONTACT)).toMatchObject({
      trade: 'gardening',
    });
  });
});
