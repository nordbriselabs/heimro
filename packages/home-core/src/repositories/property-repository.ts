import { asc, eq } from 'drizzle-orm';
import {
  checkPropertyInput,
  checkPropertyPatch,
  type Property,
  type PropertyInput,
  type PropertyPatch,
} from '../entities/property';
import {
  checkPropertyWithFloorsInput,
  type PropertyWithFloors,
  type PropertyWithFloorsInput,
  type PropertyWithFloorsValidationError,
} from '../entities/property-with-floors';
import type { Result, ValidationError } from '../entities/validation';
import { property } from '../schema/tables';
import {
  EntityWriteRejectedError,
  insertEntity,
  refuseNonStringId,
  updateEntity,
} from '../store/entity-writes';
import { writeTransaction } from '../store/transaction';
import type { EntityId, SyncedEntity } from '../sync';
import { isLowercaseUuidV7 } from '../uuid';
import { requireActiveProperty } from './chain';
import type { RepositoryContext } from './context';
import { entityColumns, readRows, whereActive } from './reads';

/**
 * Stores and reads Properties, the root of property → floor → room → wall (spec F1). Every read
 * sees active rows only; a Property in the trash counts as not there. Deleting and restoring come
 * with the soft-delete cascade (#55), the cover photo with `PhotoRepository.setCoverPhoto`.
 */
export interface PropertyRepository {
  /**
   * Checks `input` with the rules of `createProperty` and stores the Property under `id`, with its
   * `change_log` entry, in one transaction.
   *
   * `id` is a lowercase UUID v7 (ADR-0007) from the caller's `IdGenerator`, created before the
   * first try; a retry after a failed write passes the same one. Any other `id` is a programmer
   * error: inside the transaction, `insertEntity` refuses it (`invalidId`) before its own
   * statements; the transaction rolls back and nothing is written.
   *
   * @returns The stored Property, or every invalid field; then nothing is written.
   * @throws {DatabaseError} `entity-exists` if `id` is stored already, active or in the trash:
   *   after a retry, the first try landed. `write-failed` or `rollback-failed` from the write
   *   transaction.
   */
  create(
    id: EntityId,
    input: PropertyInput,
  ): Result<Property, ValidationError<keyof PropertyInput>>;

  /**
   * Creates a Property with its Floors, e.g. those of a template (spec → "Core flows" →
   * Onboarding, A-F1-1): all of them, each with its `change_log` entry, or none. Checks
   * `input.property` with the rules of `createProperty` and each Floor's name with those of
   * `createFloor`, then in one transaction stores the Property under `id` and, per Floor in list
   * order, checks the Property (`requireActiveProperty`) and stores the Floor under its own ID
   * with its index as `sortOrder`.
   *
   * `id` and every Floor's `id` are lowercase UUIDs v7 (ADR-0007) from the caller's
   * `IdGenerator`, all created before the first try; a retry after a failed write passes the same
   * ones. Since everything lands in one transaction, a retry whose first try landed fails at the
   * Property with `entity-exists`: the Property and every Floor are saved already.
   *
   * @returns The stored Property and its Floors in input order, or every invalid field of the
   *   Property and of each Floor by index; then nothing is written and the clock is not read.
   * @throws {EntityWriteRejectedError} `invalidId` naming `property` or `floor`, before the
   *   transaction, if an ID is no lowercase UUID v7 (a programmer error); nothing is written.
   * @throws {DuplicateNewIdError} before the transaction if two of the IDs are equal (a programmer
   *   error: the second insert would look like "already saved"); nothing is written.
   * @throws {DatabaseError} `entity-exists` if the Property's or a Floor's ID is stored already:
   *   for the Property's after a retry, the first try landed. `write-failed` or `rollback-failed`
   *   from the write transaction. In each case nothing of the call is written.
   */
  createWithFloors(
    id: EntityId,
    input: PropertyWithFloorsInput,
  ): Result<PropertyWithFloors, PropertyWithFloorsValidationError>;

  /**
   * The active Property `id`; null if there is none or it is in the trash.
   *
   * @throws {DatabaseError} `read-failed` if the driver throws.
   * @throws {EntityWriteRejectedError} `invalidId` naming the compared column, before any SQL,
   *   for an ID that is no string (a programmer error). Any string passes: older IDs stay readable.
   */
  findById(id: EntityId): Property | null;

  /**
   * Every active Property, oldest first (`created_at`, then `id`, so equal times keep one order).
   *
   * @throws {DatabaseError} `read-failed` if the driver throws.
   */
  list(): readonly Property[];

  /**
   * Checks the given fields of `patch` with the rules of `createProperty` and changes them in one
   * transaction, with an `update` entry naming the changed columns. A patch that changes no value
   * writes nothing.
   *
   * @returns The stored Property, or every invalid field; then nothing is written.
   * @throws {DatabaseError} `entity-not-found` or `entity-deleted` if `id` is missing or in the
   *   trash; nothing is written. `write-failed` or `rollback-failed` from the write transaction.
   */
  update(
    id: EntityId,
    patch: PropertyPatch,
  ): Result<Property, ValidationError<keyof PropertyPatch>>;
}

/** Facade: the Property repository over the write path of #47 and the central reads. */
export function createPropertyRepository(context: RepositoryContext): PropertyRepository {
  return {
    create(id, input) {
      const checked = checkPropertyInput(input);
      if (!checked.ok) return checked;
      const stored = writeTransaction(context, (writer) =>
        insertEntity(writer, 'property', { id, ...checked.value }),
      );
      return { ok: true, value: stored };
    },

    createWithFloors(id, input) {
      const checked = checkPropertyWithFloorsInput(id, input);
      if (!checked.ok) return checked;
      const { floors } = checked.value;
      refuseUnusableNewIds([
        { entity: 'property', id },
        ...floors.map((floor) => ({ entity: 'floor' as const, id: floor.id })),
      ]);
      const stored = writeTransaction(context, (writer) => {
        // The helpers directly, not `create` of each repository: those open a transaction each,
        // and transactions do not nest (ADR-0016, point 1).
        const storedProperty = insertEntity(writer, 'property', { id, ...checked.value.property });
        const storedFloors = floors.map((floor) => {
          requireActiveProperty(writer, floor.propertyId);
          return insertEntity(writer, 'floor', floor);
        });
        return { property: storedProperty, floors: storedFloors };
      });
      return { ok: true, value: stored };
    },

    findById(id) {
      refuseNonStringId('property', property.id.name, id);
      const [row] = readRows('property', () =>
        context.db
          .select(entityColumns(property))
          .from(property)
          .where(whereActive(property, eq(property.id, id)))
          .all(),
      );
      return row ?? null;
    },

    list() {
      return readRows('property', () =>
        context.db
          .select(entityColumns(property))
          .from(property)
          .where(whereActive(property))
          .orderBy(asc(property.createdAt), asc(property.id))
          .all(),
      );
    },

    update(id, patch) {
      const checked = checkPropertyPatch(patch);
      if (!checked.ok) return checked;
      const { row } = writeTransaction(context, (writer) =>
        updateEntity(writer, 'property', id, checked.value),
      );
      return { ok: true, value: row };
    },
  };
}

/** An ID a batch create is about to store, with the table it is for. */
interface NewId {
  readonly entity: SyncedEntity;
  readonly id: EntityId;
}

/**
 * Two IDs of one batch create are equal: a programmer error, since each comes from the ID
 * generator. Inside the transaction the second insert would fail with `entity-exists`, which the
 * caller reads as "already saved" although nothing was. Kept out of the public API; names the
 * table, never an ID.
 */
export class DuplicateNewIdError extends Error {
  override readonly name = 'DuplicateNewIdError';
  readonly code = 'duplicateNewId';
  /** The table of the second row with the ID. */
  readonly entity: SyncedEntity;

  constructor(entity: SyncedEntity) {
    super(`a batch create was given the same ID twice, the second time for ${entity}`);
    this.entity = entity;
  }
}

/**
 * Refuses, before the transaction, every ID `insertEntity` would refuse (`invalidId`, the same
 * error) and every ID given twice, so a batch create writes nothing and reads no clock for them.
 */
function refuseUnusableNewIds(newIds: readonly NewId[]): void {
  const seen = new Set<EntityId>();
  for (const { entity, id } of newIds) {
    if (!isLowercaseUuidV7(id)) throw new EntityWriteRejectedError('invalidId', entity, 'id');
    if (seen.has(id)) throw new DuplicateNewIdError(entity);
    seen.add(id);
  }
}
