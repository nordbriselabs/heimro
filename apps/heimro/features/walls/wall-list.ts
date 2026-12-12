/**
 * Reading the Walls of a Room (spec F1 point 4; screen "Room detail"). Pure over the repositories,
 * so a screen only renders the result and the tests need no navigator.
 */
import type { EntityId, Room, Wall } from '@nordbrise/home-core';

import type { Repositories } from '../../services/data-access/guarded-repositories';
import type { FindEntity } from '../objects/route-entity';

/** The outcome of reading the Walls, discriminated by `kind`. */
export type WallListRead =
  /** The active Walls of the Room, oldest first, as `home-core` returns them. */
  | { readonly kind: 'read'; readonly walls: readonly Wall[] }
  /** The repository threw; the caller decides what the failed read costs. */
  | { readonly kind: 'failed'; readonly error: unknown };

/** Reads the active Walls of `roomId`. Never throws: a thrown error comes back as `failed`. */
export function readWalls(
  repositories: Pick<Repositories, 'wall'>,
  roomId: EntityId,
): WallListRead {
  try {
    return { kind: 'read', walls: repositories.wall.listByRoom(roomId) };
  } catch (error: unknown) {
    return { kind: 'failed', error };
  }
}

/** A Room with its active Walls, as the room detail shows them. */
export interface RoomWithWalls {
  readonly room: Room;
  readonly walls: readonly Wall[];
}

/**
 * Reads the active Room `id` and its Walls in one lookup, so the room detail's frame
 * (`RouteEntityScreen`) reads both again when the user comes back – after "Wand anlegen" the new
 * Wall shows without a restart. Null if there is no active Room; a thrown error of either read
 * reaches the frame, which explains it with a retry.
 */
export const findRoomWithWalls: FindEntity<RoomWithWalls> = (repositories, id) => {
  const room = repositories.room.findById(id);
  if (room === null) return null;
  return { room, walls: repositories.wall.listByRoom(room.id) };
};
