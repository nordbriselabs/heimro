/**
 * Looks up the entity a route names by its ID (`room/[roomId]`, `wall/[wallId]`). Pure over the
 * data access, so a screen only renders the result and the tests need no navigator. A link from
 * outside (a deep link, an old notification) can name any ID, so every outcome that is not a
 * found entity is a state the screen explains, never a crash.
 */
import type { EntityId } from '@nordbrise/home-core';

import type { DataAccess, ReadyDataAccess } from '../../services/data-access/data-access';
import type { Repositories } from '../../services/data-access/guarded-repositories';

/** A route parameter as Expo Router hands it over: missing, one value, or repeated. */
export type RouteParam = string | readonly string[] | undefined;

/** Reads one entity from the repositories; null if there is no active one with that ID. */
export type FindEntity<Entity> = (repositories: Repositories, id: EntityId) => Entity | null;

/** The outcome of a lookup, discriminated by `kind`. */
export type RouteEntityLookup<Entity> =
  /** `access` is the data access the entity was read from, for a screen that writes below it. */
  | { readonly kind: 'found'; readonly entity: Entity; readonly access: ReadyDataAccess }
  /** No ID, an empty or repeated one, or no active entity with it (missing or in the trash). */
  | { readonly kind: 'not-found' }
  /** The database did not start (safe mode): there are no repositories to ask. */
  | { readonly kind: 'data-unavailable' }
  /** The repository threw; the screen maps the error with `repositoryErrorKeys`. */
  | { readonly kind: 'failed'; readonly error: unknown };

/**
 * The single ID in `param`, or null if there is none. A repeated parameter (`?roomId=a&roomId=b`)
 * names no single entity, so it counts as none rather than picking one of them.
 */
export function routeIdOf(param: RouteParam): EntityId | null {
  if (typeof param !== 'string' || param === '') return null;
  return param;
}

/** Looks up the entity that `param` names with `find`, in the data access of the start. */
export function lookUpRouteEntity<Entity>(
  access: DataAccess,
  param: RouteParam,
  find: FindEntity<Entity>,
): RouteEntityLookup<Entity> {
  if (access.kind === 'unavailable') return { kind: 'data-unavailable' };
  const id = routeIdOf(param);
  if (id === null) return { kind: 'not-found' };
  try {
    const entity = find(access.repositories, id);
    return entity === null ? { kind: 'not-found' } : { kind: 'found', entity, access };
  } catch (error: unknown) {
    return { kind: 'failed', error };
  }
}
