/**
 * `PropertyRepository.createWithFloors` (#306) on `openExpoLikeDatabase`, which keeps statements
 * active as expo-sqlite does (#127): a Property and its Floors land together or not at all, and a
 * landed or failed call leaves no statement active.
 */
import { randomFillSync } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setUpConnection } from '../database/connection';
import type { PropertyWithFloorsInput } from '../entities/property-with-floors';
import { runMigrations } from '../migrations/runner';
import { ensureDeviceId, type DeviceId } from '../store/device-id';
import type { EntityId } from '../sync';
import { openExpoLikeDatabase, type ExpoLikeDatabase } from '../testing/expo-like-database';
import {
  CHANGE_LOG_FAILURE_MESSAGE,
  databaseErrorOf,
  errorOf,
  rejectionOf,
  steppingClock,
  valueOf,
  type SteppingClock,
} from '../testing/repository-test-kit';
import { createUuidV7Generator } from '../uuid';
import type { RepositoryContext } from './context';
import { createFloorRepository } from './floor-repository';
import {
  createPropertyRepository,
  DuplicateNewIdError,
  type PropertyRepository,
} from './property-repository';

// Synthetic data only.
const PROPERTY_ID = '019a8f3c-5e2b-7d41-9c3a-000000000001';
const OTHER_PROPERTY_ID = '019a8f3c-5e2b-7d41-9c3a-000000000002';
const FLOOR_IDS = [
  '019a8f3c-5e2b-7d41-9c3a-000000000011',
  '019a8f3c-5e2b-7d41-9c3a-000000000012',
  '019a8f3c-5e2b-7d41-9c3a-000000000013',
  '019a8f3c-5e2b-7d41-9c3a-000000000014',
] as const;
const THIRD_FLOOR_ID = FLOOR_IDS[2];

/** The "detached house" template's Floors, bottom up (spec → "Core flows" → Onboarding). */
const DETACHED_HOUSE: PropertyWithFloorsInput = {
  property: { name: 'Haus am See', address: 'Seeweg 1' },
  floors: [
    { id: FLOOR_IDS[0], name: 'Keller' },
    { id: FLOOR_IDS[1], name: 'Erdgeschoss' },
    { id: FLOOR_IDS[2], name: 'Obergeschoss' },
    { id: FLOOR_IDS[3], name: 'Dachgeschoss' },
  ],
};

/** `DETACHED_HOUSE` with its Floors replaced by `floors`. */
const withFloors = (floors: PropertyWithFloorsInput['floors']): PropertyWithFloorsInput => ({
  ...DETACHED_HOUSE,
  floors,
});

/**
 * Triggers that fail every write of the third Floor's row (`floor`) or entry (`change_log`). SQL
 * as a string, as tests may; temporary, so gone with the connection.
 */
const FAIL_THIRD_FLOOR = {
  floor: `CREATE TEMP TRIGGER fail_third_floor BEFORE INSERT ON floor
    WHEN NEW.id = '${THIRD_FLOOR_ID}'
    BEGIN SELECT RAISE(ABORT, 'synthetic floor failure'); END`,
  change_log: `CREATE TEMP TRIGGER fail_third_floor BEFORE INSERT ON change_log
    WHEN NEW.entity_id = '${THIRD_FLOOR_ID}'
    BEGIN SELECT RAISE(ABORT, '${CHANGE_LOG_FAILURE_MESSAGE}'); END`,
} as const;

describe('PropertyRepository.createWithFloors on expo-sqlite (#306)', () => {
  let directory: string;
  let opened: ExpoLikeDatabase;
  let clock: SteppingClock;
  let deviceId: DeviceId;
  let properties: PropertyRepository;
  let context: RepositoryContext;

  /** `query` on a second connection to the file, which sees only what was committed. */
  const committed = (query: string): unknown[] => {
    const other = new DatabaseSync(join(directory, 'home.db'), { readOnly: true });
    try {
      return other.prepare(query).all();
    } finally {
      other.close();
    }
  };

  /** Every committed Property, Floor and `change_log` entry. */
  const committedContents = () => ({
    properties: committed('SELECT id, name FROM property ORDER BY id'),
    floors: committed('SELECT id, property_id, name, sort_order FROM floor ORDER BY id'),
    changeLog: committed('SELECT entity, entity_id, op FROM change_log ORDER BY id'),
  });

  const NOTHING_COMMITTED = { properties: [], floors: [], changeLog: [] };

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'home-core-create-with-floors-'));
    opened = openExpoLikeDatabase(join(directory, 'home.db'));
    setUpConnection(opened.db);
    const setupClock = steppingClock();
    const { database } = runMigrations(opened.db, {
      clock: setupClock,
      copyBeforeMigrating: { kind: 'none' },
    });
    if (database === null) throw new Error('the bundled migrations did not run to the end');
    deviceId = ensureDeviceId(
      database,
      createUuidV7Generator({ clock: setupClock, randomValues: (bytes) => randomFillSync(bytes) }),
    );
    clock = steppingClock();
    context = { db: database, clock, deviceId };
    properties = createPropertyRepository(context);
  });

  afterEach(() => {
    opened.close();
    rmSync(directory, { recursive: true, force: true });
  });

  it('stores the Property and 4 Floors basement → attic in one transaction (A-F1-1)', () => {
    const stored = valueOf(properties.createWithFloors(PROPERTY_ID, DETACHED_HOUSE));

    // One clock reading, the transaction's: its time is on every row and every entry.
    expect(clock.readings).toHaveLength(1);
    const writtenAt = clock.readings[0];
    const syncFields = (id: EntityId) => ({
      id,
      createdAt: writtenAt,
      updatedAt: writtenAt,
      deletedAt: null,
    });
    expect(stored).toEqual({
      property: {
        ...syncFields(PROPERTY_ID),
        name: 'Haus am See',
        address: 'Seeweg 1',
        coverPhotoId: null,
      },
      floors: DETACHED_HOUSE.floors.map(({ id, name }, index) => ({
        ...syncFields(id),
        propertyId: PROPERTY_ID,
        name,
        sortOrder: index,
      })),
    });
    expect(properties.findById(PROPERTY_ID)).toEqual(stored.property);
    expect(createFloorRepository(context).listByProperty(PROPERTY_ID)).toEqual(stored.floors);
    expect(opened.activeStatements()).toBe(0);
  });

  it('writes one change_log entry per row, in write order, all at the same time', () => {
    valueOf(properties.createWithFloors(PROPERTY_ID, DETACHED_HOUSE));

    expect(
      committed(
        'SELECT entity, entity_id, op, changed_fields, changed_at, device_id, synced_at FROM change_log ORDER BY id',
      ),
    ).toEqual(
      [
        { entity: 'property', id: PROPERTY_ID },
        ...FLOOR_IDS.map((id) => ({ entity: 'floor', id })),
      ].map(({ entity, id }) => ({
        entity,
        entity_id: id,
        op: 'insert',
        changed_fields: null,
        changed_at: clock.readings[0],
        device_id: deviceId,
        synced_at: null,
      })),
    );
  });

  it('stores the cleaned names', () => {
    const stored = valueOf(
      properties.createWithFloors(PROPERTY_ID, {
        property: { name: ' Haus am\r\nSee ' },
        floors: [{ id: FLOOR_IDS[0], name: ' Erd\tgeschoss ' }],
      }),
    );

    expect(stored.property).toMatchObject({ name: 'Haus am See', address: null });
    expect(stored.floors.map(({ name }) => name)).toEqual(['Erd geschoss']);
  });

  it('stores a Property without Floors, as the "empty" template has it', () => {
    const stored = valueOf(properties.createWithFloors(PROPERTY_ID, withFloors([])));

    expect(stored.floors).toEqual([]);
    expect(committedContents()).toEqual({
      properties: [{ id: PROPERTY_ID, name: 'Haus am See' }],
      floors: [],
      changeLog: [{ entity: 'property', entity_id: PROPERTY_ID, op: 'insert' }],
    });
  });

  describe('a failure at the third Floor leaves nothing of the call', () => {
    it.each([
      ['its row', 'floor', 'floor'],
      ['its change_log entry', 'change_log', 'change_log'],
    ] as const)('when writing %s fails', (_case, trigger, failingEntity) => {
      opened.db.run(FAIL_THIRD_FLOOR[trigger]);

      const error = databaseErrorOf(() => properties.createWithFloors(PROPERTY_ID, DETACHED_HOUSE));

      expect(error.detail).toEqual({
        code: 'write-failed',
        step: 'statement',
        reason: 'error',
        entity: failingEntity,
      });
      expect(committedContents()).toEqual(NOTHING_COMMITTED);
      expect(properties.list()).toEqual([]);
      expect(opened.activeStatements()).toBe(0);
    });

    it('when the third Floor ID is stored already, below another Property', () => {
      valueOf(
        properties.createWithFloors(OTHER_PROPERTY_ID, {
          property: { name: 'Wohnung' },
          floors: [{ id: THIRD_FLOOR_ID, name: 'Erdgeschoss' }],
        }),
      );
      const before = committedContents();

      const error = databaseErrorOf(() => properties.createWithFloors(PROPERTY_ID, DETACHED_HOUSE));

      expect(error.detail).toEqual({ code: 'entity-exists', entity: 'floor', id: THIRD_FLOOR_ID });
      expect(committedContents()).toEqual(before);
      expect(opened.activeStatements()).toBe(0);
    });

    it('so a retry with the same IDs stores everything once', () => {
      opened.db.run(FAIL_THIRD_FLOOR.floor);
      databaseErrorOf(() => properties.createWithFloors(PROPERTY_ID, DETACHED_HOUSE));
      opened.db.run('DROP TRIGGER temp.fail_third_floor');

      const stored = valueOf(properties.createWithFloors(PROPERTY_ID, DETACHED_HOUSE));

      expect(stored.floors.map(({ id }) => id)).toEqual(FLOOR_IDS);
      expect(committedContents().changeLog).toHaveLength(1 + FLOOR_IDS.length);
    });
  });

  it('turns a retry after a landed try into entity-exists for the Property: all is saved', () => {
    valueOf(properties.createWithFloors(PROPERTY_ID, DETACHED_HOUSE));
    const before = committedContents();

    const error = databaseErrorOf(() => properties.createWithFloors(PROPERTY_ID, DETACHED_HOUSE));

    expect(error.detail).toEqual({ code: 'entity-exists', entity: 'property', id: PROPERTY_ID });
    expect(committedContents()).toEqual(before);
    expect(opened.activeStatements()).toBe(0);
  });

  describe('checks every input before BEGIN', () => {
    it('reports every invalid field of the Property and of each Floor by index', () => {
      const result = properties.createWithFloors(PROPERTY_ID, {
        property: { name: '\n', address: 'a'.repeat(201) },
        floors: [
          { id: FLOOR_IDS[0], name: 'Keller' },
          { id: FLOOR_IDS[1], name: ' ' },
          { id: FLOOR_IDS[2], name: 'Obergeschoss' },
          { id: FLOOR_IDS[3], name: 'x'.repeat(121) },
        ],
      });

      expect(result).toEqual({
        ok: false,
        error: {
          kind: 'validation',
          property: [
            { field: 'name', code: 'required' },
            { field: 'address', code: 'tooLong', max: 200, actual: 201 },
          ],
          floors: [
            { index: 1, issues: [{ field: 'name', code: 'required' }] },
            { index: 3, issues: [{ field: 'name', code: 'tooLong', max: 120, actual: 121 }] },
          ],
        },
      });
      expect(clock.readings).toEqual([]);
      expect(committedContents()).toEqual(NOTHING_COMMITTED);
    });

    it('reports an invalid Floor alone when the Property is valid', () => {
      const result = properties.createWithFloors(
        PROPERTY_ID,
        withFloors([{ id: FLOOR_IDS[0], name: 'Keller‮' }]),
      );

      expect(result).toEqual({
        ok: false,
        error: {
          kind: 'validation',
          property: [],
          floors: [
            {
              index: 0,
              issues: [{ field: 'name', code: 'invalidCharacters', codePoints: [0x202e] }],
            },
          ],
        },
      });
      expect(clock.readings).toEqual([]);
    });

    it.each([
      ['the Property', 'property', PROPERTY_ID.toUpperCase(), FLOOR_IDS[0]],
      ['a Floor', 'floor', PROPERTY_ID, '0b7f2c1e-4d3a-4f6b-9c2d-8e1f0a3b5c7d'],
      ['a Floor (empty)', 'floor', PROPERTY_ID, ''],
    ])('refuses an invalid ID of %s as invalidId', (_case, entity, propertyId, floorId) => {
      const error = rejectionOf(() =>
        properties.createWithFloors(propertyId, withFloors([{ id: floorId, name: 'Keller' }])),
      );

      expect(error).toMatchObject({ code: 'invalidId', entity, column: 'id' });
      expect(clock.readings).toEqual([]);
      expect(committedContents()).toEqual(NOTHING_COMMITTED);
    });

    it.each([
      ['two Floors', FLOOR_IDS[0]],
      ['a Floor and the Property', PROPERTY_ID],
    ])('refuses the same ID for %s', (_case, secondId) => {
      const error = errorOf(
        () =>
          properties.createWithFloors(
            PROPERTY_ID,
            withFloors([
              { id: FLOOR_IDS[0], name: 'Keller' },
              { id: secondId, name: 'Erdgeschoss' },
            ]),
          ),
        DuplicateNewIdError,
      );

      expect(error).toMatchObject({ code: 'duplicateNewId', entity: 'floor' });
      expect(error.message).not.toContain(secondId);
      expect(clock.readings).toEqual([]);
      expect(committedContents()).toEqual(NOTHING_COMMITTED);
    });
  });
});
