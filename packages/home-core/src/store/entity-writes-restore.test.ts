/**
 * The write helpers of the trash (#1; ADR-0026, point 6): `softDeleteEntity` with a group marker,
 * `restoreRow` and `moveToTrashGroup`. Their happy paths run through `TrashRepository`
 * (`src/repositories/trash-repository-*.test.ts`); here the refusals and safeguards. Synthetic
 * data only.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openMigratedDatabase, type MigratedTestDatabase } from '../testing/migrated-database';
import { databaseErrorOf, rejectionOf, steppingClock } from '../testing/repository-test-kit';
import {
  floorRow,
  insertRow,
  moveToTrash,
  propertyRow,
  storedRow,
  storedState,
} from '../testing/trash-seed';
import { moveToTrashGroup, restoreRow, softDeleteEntity } from './entity-writes';
import { writeTransaction, type WriteContext } from './transaction';

const PROPERTY = '019a8f3c-5e2b-7d41-9c3a-0000000000a1';
const FLOOR = '019a8f3c-5e2b-7d41-9c3a-0000000000a2';
const OTHER_ROOT = '019a8f3c-5e2b-7d41-9c3a-0000000000b1';

describe('the trash write helpers', () => {
  let opened: MigratedTestDatabase;
  let context: WriteContext;

  beforeEach(() => {
    opened = openMigratedDatabase();
    context = { db: opened.database, clock: steppingClock(), deviceId: opened.deviceId };
    insertRow(opened.database, 'property', propertyRow(PROPERTY));
    insertRow(opened.database, 'floor', floorRow(FLOOR, PROPERTY));
  });

  afterEach(() => {
    opened.client.close();
  });

  it('softDeleteEntity stores the given group marker', () => {
    writeTransaction(context, (writer) => softDeleteEntity(writer, 'floor', FLOOR, OTHER_ROOT));

    expect(storedRow(opened.database, 'floor', FLOOR)).toMatchObject({
      trash_group_id: OTHER_ROOT,
    });
  });

  it('softDeleteEntity refuses a marker that is no string before any SQL', () => {
    const before = storedState(opened.database);
    const rejection = rejectionOf(() =>
      writeTransaction(context, (writer) =>
        softDeleteEntity(writer, 'floor', FLOOR, 7 as unknown as string),
      ),
    );

    expect(rejection).toMatchObject({ code: 'invalidId', column: 'trash_group_id' });
    expect(storedState(opened.database)).toEqual(before);
  });

  it('restoreRow writes nothing for an active row or another marker', () => {
    const before = storedState(opened.database);
    expect(
      databaseErrorOf(() =>
        writeTransaction(context, (writer) => restoreRow(writer, 'floor', FLOOR, null, [])),
      ).detail,
    ).toMatchObject({ code: 'write-failed' });
    expect(storedState(opened.database)).toEqual(before);

    moveToTrash(opened.database, 'floor', FLOOR, { marker: FLOOR });
    const trashed = storedState(opened.database);
    expect(
      databaseErrorOf(() =>
        writeTransaction(context, (writer) => restoreRow(writer, 'floor', FLOOR, OTHER_ROOT, [])),
      ).detail,
    ).toMatchObject({ code: 'write-failed' });
    expect(storedState(opened.database)).toEqual(trashed);
  });

  it('restoreRow refuses a column to clear that is NOT NULL or named twice', () => {
    moveToTrash(opened.database, 'floor', FLOOR, { marker: FLOOR });
    const before = storedState(opened.database);
    for (const columns of [['property_id'], ['name', 'name'], ['no_such_column']]) {
      expect(() =>
        writeTransaction(context, (writer) => restoreRow(writer, 'floor', FLOOR, FLOOR, columns)),
      ).toThrow(Error);
    }
    expect(storedState(opened.database)).toEqual(before);
  });

  it('moveToTrashGroup writes nothing unless the row is in the old group', () => {
    moveToTrash(opened.database, 'floor', FLOOR, { marker: FLOOR });
    const before = storedState(opened.database);

    expect(
      databaseErrorOf(() =>
        writeTransaction(context, (writer) =>
          moveToTrashGroup(writer, 'floor', FLOOR, OTHER_ROOT, PROPERTY),
        ),
      ).detail,
    ).toMatchObject({ code: 'write-failed' });
    expect(
      rejectionOf(() =>
        writeTransaction(context, (writer) =>
          moveToTrashGroup(writer, 'floor', FLOOR, FLOOR, null as unknown as string),
        ),
      ),
    ).toMatchObject({ code: 'invalidId', column: 'trash_group_id' });
    expect(storedState(opened.database)).toEqual(before);
  });
});
