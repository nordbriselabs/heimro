/**
 * An Annotation as the root of a trash cascade (#216; spec A-F4-3; ADR-0026, points 1, 3 and 6):
 * deleting it moves it and its active Measurements to the trash as one group, restoring brings
 * back exactly that group, and "Endgültig löschen" removes its rows leaves first, while the Photo
 * and every other Annotation stay. Rows are seeded by raw SQL (`src/testing/trash-seed.ts`);
 * synthetic data only.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { purgeTrashGroup } from '../store/trash-purge';
import type { SyncedEntity } from '../sync';
import { openMigratedDatabase, type MigratedTestDatabase } from '../testing/migrated-database';
import {
  databaseErrorOf,
  failChangeLogInserts,
  steppingClock,
  type SteppingClock,
} from '../testing/repository-test-kit';
import {
  annotationRow,
  floorRow,
  insertRow,
  loggedChanges,
  measurementRow,
  moveToTrash as seedTrash,
  photoRow,
  propertyRow,
  roomRow,
  storedRow,
  storedState,
  TRASHED_AT,
} from '../testing/trash-seed';
import { createTrashRepository, type CascadeRoot, type TrashRepository } from './trash-repository';

// Synthetic IDs, lowercase UUID v7 in form.
const id = (suffix: string): string => `019a8f3c-5e2b-7d41-9c3a-${suffix.padStart(12, '0')}`;
const PROPERTY = id('a1');
const FLOOR = id('a2');
const ROOM = id('a3');
const PHOTO = id('a5');
const ANNOTATION = id('a6');
const OTHER_ANNOTATION = id('a7');
/** An Annotation copied from `ANNOTATION` (`source_annotation_id`, a `link`). */
const COPY = id('a8');
const MEASUREMENTS = [id('a91'), id('a92')];
/** A Measurement of `ANNOTATION` the user deleted on its own before. */
const EARLIER_MEASUREMENT = id('a93');
const OTHER_MEASUREMENT = id('a94');

const ROOT: CascadeRoot = { entity: 'annotation', id: ANNOTATION };

describe('Annotation as a cascade root', () => {
  let opened: MigratedTestDatabase;
  let clock: SteppingClock;
  let trash: TrashRepository;

  /** The time of the latest write transaction. */
  const lastTime = (): number => {
    const time = clock.readings.at(-1);
    if (time === undefined) throw new Error('no transaction has read the clock');
    return time;
  };

  const sync = (table: SyncedEntity, rowId: string): Record<string, unknown> => {
    const row = storedRow(opened.database, table, rowId);
    if (row === undefined) throw new Error(`no ${table} row ${rowId}`);
    return { deleted_at: row['deleted_at'], trash_group_id: row['trash_group_id'] };
  };

  const active = { deleted_at: null, trash_group_id: null };

  /**
   * A Photo with three Annotations: `ANNOTATION` (two active Measurements, one trashed on its own
   * before), `OTHER_ANNOTATION` (one Measurement) and `COPY`, which names `ANNOTATION` as its
   * source.
   */
  beforeEach(() => {
    opened = openMigratedDatabase();
    clock = steppingClock();
    trash = createTrashRepository({ db: opened.database, clock, deviceId: opened.deviceId });
    const { database: db } = opened;
    insertRow(db, 'property', propertyRow(PROPERTY));
    insertRow(db, 'floor', floorRow(FLOOR, PROPERTY));
    insertRow(db, 'room', roomRow(ROOM, FLOOR));
    insertRow(db, 'photo', photoRow(PHOTO, { propertyId: PROPERTY, roomId: ROOM }));
    insertRow(db, 'annotation', annotationRow(ANNOTATION, PHOTO));
    insertRow(db, 'annotation', annotationRow(OTHER_ANNOTATION, PHOTO));
    insertRow(db, 'annotation', annotationRow(COPY, PHOTO, ANNOTATION));
    for (const measurementId of [...MEASUREMENTS, EARLIER_MEASUREMENT]) {
      insertRow(db, 'measurement', measurementRow(measurementId, ANNOTATION));
    }
    insertRow(db, 'measurement', measurementRow(OTHER_MEASUREMENT, OTHER_ANNOTATION));
  });

  afterEach(() => {
    opened.client.close();
  });

  /** Trashes `EARLIER_MEASUREMENT` on its own before the test, as the root of its own group. */
  function trashEarlierMeasurement(): number {
    seedTrash(opened.database, 'measurement', EARLIER_MEASUREMENT, { marker: EARLIER_MEASUREMENT });
    return TRASHED_AT;
  }

  it('trashes the Annotation and its active Measurements as one group, nothing else', () => {
    const earlierAt = trashEarlierMeasurement();
    const changesBefore = loggedChanges(opened.database).length;

    expect(trash.countCascade(ROOT)).toEqual({ measurement: 2 });
    expect(trash.moveToTrash(ROOT)).toEqual({ measurement: 2 });

    const now = lastTime();
    const trashed = { deleted_at: now, trash_group_id: ANNOTATION };
    expect(sync('annotation', ANNOTATION)).toEqual(trashed);
    for (const measurementId of MEASUREMENTS) {
      expect(sync('measurement', measurementId)).toEqual(trashed);
    }
    expect(sync('measurement', EARLIER_MEASUREMENT)).toEqual({
      deleted_at: earlierAt,
      trash_group_id: EARLIER_MEASUREMENT,
    });
    expect(sync('photo', PHOTO)).toEqual(active);
    expect(sync('annotation', OTHER_ANNOTATION)).toEqual(active);
    expect(sync('annotation', COPY)).toEqual(active);
    expect(storedRow(opened.database, 'annotation', COPY)?.['source_annotation_id']).toBe(
      ANNOTATION,
    );
    expect(sync('measurement', OTHER_MEASUREMENT)).toEqual(active);
    expect(loggedChanges(opened.database).slice(changesBefore)).toEqual(
      [
        ['annotation', ANNOTATION],
        ...MEASUREMENTS.map((measurementId) => ['measurement', measurementId]),
      ].map(([entity, entityId]) => ({
        entity,
        entity_id: entityId,
        op: 'delete',
        changed_fields: null,
        changed_at: now,
      })),
    );
  });

  it('refuses an Annotation that is already in the trash and writes nothing', () => {
    trash.moveToTrash(ROOT);
    const before = storedState(opened.database);

    for (const run of [() => trash.countCascade(ROOT), () => trash.moveToTrash(ROOT)]) {
      expect(databaseErrorOf(run).detail).toEqual({
        code: 'entity-deleted',
        entity: 'annotation',
        id: ANNOTATION,
      });
    }
    expect(storedState(opened.database)).toEqual(before);
  });

  it('rolls the whole cascade back when a change_log entry fails', () => {
    const before = storedState(opened.database);
    failChangeLogInserts(opened.client);

    expect(databaseErrorOf(() => trash.moveToTrash(ROOT)).detail).toMatchObject({
      code: 'write-failed',
    });
    expect(storedState(opened.database)).toEqual(before);
  });

  it('restores exactly the group; a Measurement trashed before stays in the trash', () => {
    const earlierAt = trashEarlierMeasurement();
    trash.moveToTrash(ROOT);
    trash.moveToTrash({ entity: 'annotation', id: OTHER_ANNOTATION });
    const otherTrashedAt = lastTime();

    expect(trash.restore(ROOT)).toEqual({
      restoredRows: 3,
      movedLinkRows: 0,
      clearedAssignments: [],
    });

    expect(sync('annotation', ANNOTATION)).toEqual(active);
    for (const measurementId of MEASUREMENTS)
      expect(sync('measurement', measurementId)).toEqual(active);
    expect(sync('measurement', EARLIER_MEASUREMENT)).toEqual({
      deleted_at: earlierAt,
      trash_group_id: EARLIER_MEASUREMENT,
    });
    const otherGroup = { deleted_at: otherTrashedAt, trash_group_id: OTHER_ANNOTATION };
    expect(sync('annotation', OTHER_ANNOTATION)).toEqual(otherGroup);
    expect(sync('measurement', OTHER_MEASUREMENT)).toEqual(otherGroup);
  });

  it('lists the group without a name label', () => {
    trash.moveToTrash(ROOT);

    const [item] = trash.listGroups();
    expect(item).toMatchObject({
      root: ROOT,
      deletedAt: lastTime(),
      counts: { annotation: 1, measurement: 3 },
      label: { kind: 'none' },
    });
  });

  it('purges the group leaves first; the Photo and the other Annotations stay', () => {
    trash.moveToTrash(ROOT);
    const changesBefore = loggedChanges(opened.database).length;

    const outcome = purgeTrashGroup(
      { db: opened.database, clock, deviceId: opened.deviceId },
      ROOT,
      trash.describeGroup(ROOT),
    );

    const groupMeasurements = [...MEASUREMENTS, EARLIER_MEASUREMENT];
    expect(outcome).toMatchObject({ filePaths: [], purgedRows: 4, clearedRows: 1 });
    expect(storedRow(opened.database, 'annotation', ANNOTATION)).toBeUndefined();
    for (const measurementId of groupMeasurements) {
      expect(storedRow(opened.database, 'measurement', measurementId)).toBeUndefined();
    }
    expect(sync('photo', PHOTO)).toEqual(active);
    expect(sync('annotation', OTHER_ANNOTATION)).toEqual(active);
    expect(sync('measurement', OTHER_MEASUREMENT)).toEqual(active);
    // The copy keeps its drawing; only its link to the purged source is cleared.
    expect(sync('annotation', COPY)).toEqual(active);
    expect(storedRow(opened.database, 'annotation', COPY)?.['source_annotation_id']).toBeNull();
    const purged = loggedChanges(opened.database)
      .slice(changesBefore)
      .filter((change) => change.op === 'purge')
      .map((change) => [change.entity, change.entity_id]);
    expect(purged).toEqual([
      ...groupMeasurements.map((measurementId) => ['measurement', measurementId]),
      ['annotation', ANNOTATION],
    ]);
  });

  it('refuses to purge while a Measurement trashed on its own still names the Annotation', () => {
    trashEarlierMeasurement();
    trash.moveToTrash(ROOT);
    const before = storedState(opened.database);
    const context = { db: opened.database, clock, deviceId: opened.deviceId };

    expect(databaseErrorOf(() => purgeTrashGroup(context, ROOT)).detail).toEqual({
      code: 'purge-blocked',
      entity: 'annotation',
      id: ANNOTATION,
      reference: { entity: 'measurement', column: 'annotation_id' },
      blockedBy: { state: 'trashed', entity: 'measurement', id: EARLIER_MEASUREMENT },
    });
    expect(storedState(opened.database)).toEqual(before);
  });
});
