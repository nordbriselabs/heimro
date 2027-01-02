/**
 * The trash of one in-memory store for Jest (#763): rows leave the active ones as deleting them on
 * another screen would, and can come back or be deleted for good. A call on a row that is not active
 * fails as in `home-core`: `entity-deleted` in the trash, `entity-not-found` otherwise. Outside
 * `__tests__/`, because Jest runs every file there as a test file. Import it from tests only.
 */
import { DatabaseError, type EntityId } from '@nordbrise/home-core';

/** The trash of a store's rows; see `fakeTrashedRows`. */
export interface FakeTrashedRows {
  readonly has: (id: EntityId) => boolean;
  /** What a call on the row `id`, which is not active, throws. */
  readonly goneError: (id: EntityId) => DatabaseError;
  /** Throws for a row that is not active, as the preview of a delete does; counts nothing. */
  readonly countCascade: (id: EntityId) => Readonly<Record<string, never>>;
  /** Moves the active row to the trash; does nothing if there is none. */
  readonly remove: (id: EntityId) => void;
  /** Takes the row out of the trash again. */
  readonly restore: (id: EntityId) => void;
  /** Deletes the row in the trash for good. */
  readonly purge: (id: EntityId) => void;
}

/** The trash of `active`, the rows of `entity` of a store, which it changes in place. */
export function fakeTrashedRows<Row extends { readonly id: EntityId }>(
  entity: 'room' | 'floor' | 'wall',
  active: Row[],
): FakeTrashedRows {
  const trashed = new Map<EntityId, Row>();
  const takeOut = (id: EntityId): Row => {
    const row = trashed.get(id);
    if (row === undefined) throw new Error(`test: the ${entity} is not in the trash`);
    trashed.delete(id);
    return row;
  };
  const goneError = (id: EntityId) =>
    new DatabaseError({
      code: trashed.has(id) ? 'entity-deleted' : 'entity-not-found',
      entity,
      id,
    });
  return {
    has: (id) => trashed.has(id),
    goneError,
    countCascade: (id) => {
      if (!active.some((row) => row.id === id)) throw goneError(id);
      return {};
    },
    remove: (id) => {
      const index = active.findIndex((row) => row.id === id);
      const [row] = index < 0 ? [] : active.splice(index, 1);
      if (row !== undefined) trashed.set(id, row);
    },
    restore: (id) => {
      active.push(takeOut(id));
    },
    purge: (id) => {
      takeOut(id);
    },
  };
}
