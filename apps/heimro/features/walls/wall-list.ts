/**
 * Reading the Walls of a Room (spec F1 point 4; screen "Room detail"). Pure over the repositories,
 * so a screen only renders the result and the tests need no navigator.
 */
import type { EntityId, Room, Wall, WallPhotoSummary } from '@nordbrise/home-core';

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

/** A Room with its active Walls and their photos at a glance, as the room detail shows them. */
export interface RoomWithWalls {
  readonly room: Room;
  readonly walls: readonly Wall[];
  /**
   * Per Wall ID the number of its active Photos and the newest (#141). A Wall without Photos has
   * no entry.
   */
  readonly wallPhotos: ReadonlyMap<EntityId, WallPhotoSummary>;
}

/**
 * Reads the active Room `id`, its Walls and their photo summaries in one lookup, so the room
 * detail's frame (`RouteEntityScreen`) reads them again when the user comes back – after "Wand
 * anlegen" the new Wall shows without a restart. The summaries come from one query for the whole
 * Room (`listWallSummariesByRoom`), not one per Wall. Null if there is no active Room; a thrown
 * error of any read reaches the frame, which explains it with a retry.
 */
export const findRoomWithWalls: FindEntity<RoomWithWalls> = (repositories, id) => {
  const room = repositories.room.findById(id);
  if (room === null) return null;
  const walls = repositories.wall.listByRoom(room.id);
  const summaries = repositories.photo.listWallSummariesByRoom(room.id);
  return {
    room,
    walls,
    wallPhotos: new Map(summaries.map((summary) => [summary.wallId, summary])),
  };
};
