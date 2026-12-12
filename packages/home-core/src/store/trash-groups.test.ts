/**
 * `listTrashGroups` and `dueTrashGroups` (#338; ADR-0026, points 1 and 3): groups are found by
 * their marker, never by `deleted_at`, ordered oldest first, and due only after 30 days. Groups are
 * built by hand (`src/testing/trash-seed.ts`); synthetic data only.
 */
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SYNCED_ENTITIES } from '../sync';
import { openMigratedDatabase, type MigratedTestDatabase } from '../testing/migrated-database';
import { databaseErrorOf } from '../testing/repository-test-kit';
import {
  contactRow,
  floorRow,
  insertRow,
  moveToTrash,
  photoRow,
  propertyRow,
  roomRow,
  TRASHED_AT,
} from '../testing/trash-seed';
import {
  dueTrashGroups,
  listTrashGroups,
  TRASH_RETENTION_MS,
  type TrashGroup,
} from './trash-groups';

// Synthetic IDs, lowercase UUID v7 in form.
const id = (suffix: string): string => `019a8f3c-5e2b-7d41-9c3a-${suffix.padStart(12, '0')}`;
const PROPERTY_A = id('a1');
const FLOOR_A = id('a2');
const ROOM_A = id('a3');
const PHOTO_A = id('a5');
const PHOTO_B = id('b5');
const CONTACT_A = id('c1');
const CONTACT_B = id('c2');

describe('listTrashGroups', () => {
  let opened: MigratedTestDatabase;

  beforeEach(() => {
    opened = openMigratedDatabase();
    const { database: db } = opened;
    insertRow(db, 'property', propertyRow(PROPERTY_A));
    insertRow(db, 'floor', floorRow(FLOOR_A, PROPERTY_A));
    insertRow(db, 'room', roomRow(ROOM_A, FLOOR_A));
    insertRow(db, 'photo', photoRow(PHOTO_A, { propertyId: PROPERTY_A, roomId: ROOM_A }));
    insertRow(db, 'photo', photoRow(PHOTO_B, { propertyId: PROPERTY_A }));
    insertRow(db, 'contact', contactRow(CONTACT_A));
    insertRow(db, 'contact', contactRow(CONTACT_B));
  });

  afterEach(() => {
    opened.client.close();
  });

  it('lists nothing for an empty trash', () => {
    expect(listTrashGroups(opened.database)).toEqual([]);
  });

  it('lists the root of a group, never its members', () => {
    const { database: db } = opened;
    moveToTrash(db, 'room', ROOM_A, { marker: ROOM_A });
    moveToTrash(db, 'photo', PHOTO_A, { marker: ROOM_A });

    expect(listTrashGroups(db)).toEqual([{ entity: 'room', id: ROOM_A, deletedAt: TRASHED_AT }]);
  });

  it('lists a row without a marker, or whose marker names no root, as a group of its own', () => {
    const { database: db } = opened;
    moveToTrash(db, 'photo', PHOTO_A, { marker: null, deletedAt: TRASHED_AT });
    // The marker names an active row: no root.
    moveToTrash(db, 'photo', PHOTO_B, { marker: ROOM_A, deletedAt: TRASHED_AT + 1 });
    // The marker names a trashed row that carries another marker: no root either.
    moveToTrash(db, 'contact', CONTACT_A, { marker: CONTACT_B, deletedAt: TRASHED_AT + 2 });
    moveToTrash(db, 'contact', CONTACT_B, { marker: null, deletedAt: TRASHED_AT + 3 });

    expect(listTrashGroups(db)).toEqual([
      { entity: 'photo', id: PHOTO_A, deletedAt: TRASHED_AT },
      { entity: 'photo', id: PHOTO_B, deletedAt: TRASHED_AT + 1 },
      { entity: 'contact', id: CONTACT_A, deletedAt: TRASHED_AT + 2 },
      { entity: 'contact', id: CONTACT_B, deletedAt: TRASHED_AT + 3 },
    ]);
  });

  it('splits a group whose root ID is stored in two tables into groups of their own', () => {
    const { database: db } = opened;
    // Damaged data: a contact with the photo's ID.
    insertRow(db, 'contact', contactRow(PHOTO_A));
    moveToTrash(db, 'photo', PHOTO_A, { marker: PHOTO_A });
    moveToTrash(db, 'photo', PHOTO_B, { marker: PHOTO_A });

    expect(listTrashGroups(db)).toEqual([
      { entity: 'photo', id: PHOTO_A, deletedAt: TRASHED_AT },
      { entity: 'photo', id: PHOTO_B, deletedAt: TRASHED_AT },
    ]);
  });

  it('orders oldest first: deleted_at, then id, then table; a damaged deleted_at last', () => {
    const { database: db } = opened;
    insertRow(db, 'contact', contactRow(PHOTO_B)); // damaged: one ID in two tables
    moveToTrash(db, 'contact', PHOTO_B, { marker: null, deletedAt: TRASHED_AT });
    moveToTrash(db, 'photo', PHOTO_B, { marker: null, deletedAt: TRASHED_AT });
    moveToTrash(db, 'photo', PHOTO_A, { marker: null, deletedAt: TRASHED_AT });
    moveToTrash(db, 'contact', CONTACT_A, { marker: null, deletedAt: TRASHED_AT - 1 });
    moveToTrash(db, 'contact', CONTACT_B, { marker: null });
    db.run(sql`UPDATE contact SET deleted_at = 'damaged' WHERE id = ${CONTACT_B}`);
    moveToTrash(db, 'room', ROOM_A, { marker: null });
    db.run(sql`UPDATE room SET deleted_at = 1.5 WHERE id = ${ROOM_A}`);

    expect(listTrashGroups(db)).toEqual([
      { entity: 'contact', id: CONTACT_A, deletedAt: TRASHED_AT - 1 },
      { entity: 'photo', id: PHOTO_A, deletedAt: TRASHED_AT },
      { entity: 'contact', id: PHOTO_B, deletedAt: TRASHED_AT },
      { entity: 'photo', id: PHOTO_B, deletedAt: TRASHED_AT },
      { entity: 'room', id: ROOM_A, deletedAt: null },
      { entity: 'contact', id: CONTACT_B, deletedAt: null },
    ]);
  });

  it('checks the roots of a large trash in several statements', () => {
    const { database: db } = opened;
    const ids = Array.from({ length: 501 }, (_, index) => id(`d${index.toString(16)}`));
    for (const contactId of ids) {
      insertRow(db, 'contact', contactRow(contactId));
      moveToTrash(db, 'contact', contactId, { marker: contactId });
    }

    const groups = listTrashGroups(db);

    expect(groups.map((group) => group.id)).toEqual([...ids].sort());
  });

  it('turns a failed read into read-failed naming the table', () => {
    opened.client.close();

    expect(databaseErrorOf(() => listTrashGroups(opened.database)).detail).toEqual({
      code: 'read-failed',
      entity: SYNCED_ENTITIES[0],
    });
  });
});

describe('dueTrashGroups', () => {
  const NOW = TRASHED_AT + TRASH_RETENTION_MS;
  const group = (suffix: string, deletedAt: number | null): TrashGroup => ({
    entity: 'photo',
    id: id(suffix),
    deletedAt,
  });

  it('keeps groups exactly 30 days old or older, in their order', () => {
    const groups = [group('1', TRASHED_AT - 5), group('2', TRASHED_AT), group('3', TRASHED_AT + 1)];

    expect(dueTrashGroups(groups, NOW)).toEqual([groups[0], groups[1]]);
  });

  it('never keeps a deleted_at in the future or a damaged one', () => {
    expect(dueTrashGroups([group('1', NOW + 1), group('2', null)], NOW)).toEqual([]);
  });

  it('keeps nothing within the first 30 days after 1970', () => {
    expect(dueTrashGroups([group('1', 0)], TRASH_RETENTION_MS - 1)).toEqual([]);
  });
});
