/**
 * The read check of stored enum values (ADR-0011, point 10, D1). There is no CHECK constraint,
 * so a value home-core does not know can only be caught when it is read.
 */

import { DatabaseError, type StoredValueLocation } from '../database/errors';

/** A stored enum value, where it sits, and the list it must be one of. */
export interface StoredEnumValue<V extends string> extends StoredValueLocation {
  /** The value as stored. Never put into an error: it may be anything. */
  readonly value: string;
  /** The permanent value list, e.g. `CHANGE_OPERATIONS`. */
  readonly values: readonly V[];
}

/**
 * Returns the stored value as one of `values`. Throws `DatabaseError` `unknown-enum-value` with
 * table, id and column, never the value, when it is not in the list: the read fails instead of
 * mapping the value to another one, so a later save cannot overwrite its meaning.
 */
export function readEnumValue<V extends string>(stored: StoredEnumValue<V>): V {
  const known = stored.values.find((candidate) => candidate === stored.value);
  if (known !== undefined) return known;

  const { table, id, column } = stored;
  throw new DatabaseError({ code: 'unknown-enum-value', table, id, column });
}
