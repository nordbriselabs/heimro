/** The room a new document or device starts with when it is created from a room (#479). */
import type { EntityId } from '@nordbrise/home-core';

import type { Repositories } from '../../services/data-access/guarded-repositories';
import { readRoom } from '../documents/documents-tab';
import { routeIdOf, type RouteParam } from '../objects/route-entity';

/**
 * The room the route parameter `param` names. Null without one, and for a room that is not in the
 * home `propertyId`, such as one in the trash. While the rooms cannot be read, the named one stays,
 * so it is never dropped unseen: saving checks it again.
 */
export function startRoomOf(
  repositories: Repositories,
  propertyId: EntityId,
  param: RouteParam,
): EntityId | null {
  const id = routeIdOf(param);
  if (id === null) return null;
  try {
    return readRoom(repositories, propertyId, id)?.id ?? null;
  } catch {
    return id;
  }
}
