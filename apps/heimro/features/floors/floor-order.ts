/**
 * Reading and sorting the Floors of a Property (spec F1 point 2: "Create and sort floors"; screen
 * "Edit floor/room"). Pure over the Floor repository, so the screen only keeps what it shows. A
 * move stores the whole new order with `FloorRepository.reorder`, which writes every changed
 * `sort_order` with its `change_log` entry in one transaction, or nothing. The stored order is
 * absolute (index `i` gets `sort_order` `i`), so saving the same order again changes nothing and a
 * retry is always safe.
 */
import type { EntityId, Floor } from '@nordbrise/home-core';

import type { Repositories } from '../../services/data-access/guarded-repositories';

/** Which way a Floor moves: one place up (earlier) or down (later). */
export type MoveDirection = 'up' | 'down';

/** The outcome of reading the Floors, discriminated by `kind`. */
export type FloorListRead =
  /** The active Floors of the Property in their stored order. */
  | { readonly kind: 'read'; readonly floors: readonly Floor[] }
  /** The repository threw; the screen maps the error with `repositoryErrorKeys`. */
  | { readonly kind: 'failed'; readonly error: unknown };

/** The outcome of saving an order, discriminated by `kind`. */
export type FloorOrderOutcome =
  /** The Floors in their new order, as stored. */
  | { readonly kind: 'saved'; readonly floors: readonly Floor[] }
  /** The repository threw; nothing was written unless the error says it is open. */
  | { readonly kind: 'failed'; readonly error: unknown };

/** Reads the active Floors of `propertyId`. Never throws: a thrown error comes back as `failed`. */
export function readFloors(
  repositories: Pick<Repositories, 'floor'>,
  propertyId: EntityId,
): FloorListRead {
  try {
    return { kind: 'read', floors: repositories.floor.listByProperty(propertyId) };
  } catch (error: unknown) {
    return { kind: 'failed', error };
  }
}

/**
 * The IDs of `floors` with the one at `index` moved one place in `direction`; null if it cannot
 * move that way (first up, last down, or no Floor at `index`).
 */
export function movedFloorOrder(
  floors: readonly Floor[],
  index: number,
  direction: MoveDirection,
): readonly EntityId[] | null {
  const target = direction === 'up' ? index - 1 : index + 1;
  const moving = floors[index];
  const swapped = floors[target];
  if (moving === undefined || swapped === undefined) return null;
  const ids = floors.map((floor) => floor.id);
  ids[target] = moving.id;
  ids[index] = swapped.id;
  return ids;
}

/** One try of storing an order. */
export interface FloorOrderRequest {
  readonly propertyId: EntityId;
  /** Every active Floor of the Property exactly once, in the new order. */
  readonly orderedIds: readonly EntityId[];
}

/**
 * Stores the order of `request` in one transaction. Never throws: a thrown error comes back as
 * `failed` – `order-mismatch` if the list was stale (a Floor added or gone meanwhile).
 */
export function saveFloorOrder(
  repositories: Pick<Repositories, 'floor'>,
  request: FloorOrderRequest,
): FloorOrderOutcome {
  try {
    return {
      kind: 'saved',
      floors: repositories.floor.reorder(request.propertyId, request.orderedIds),
    };
  } catch (error: unknown) {
    return { kind: 'failed', error };
  }
}
