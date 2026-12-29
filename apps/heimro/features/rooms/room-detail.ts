/**
 * Reading the page of a room: the Room with its Walls (`wall-list.ts`), its Documents and its
 * Devices (#479). Pure over the repositories, so the screen only renders the result.
 */
import type { Device, Document, EntityId } from '@nordbrise/home-core';

import { compareNames } from '../../i18n/compare-names';
import { readPart, type PartRead } from '../objects/part-read';
import type { FindEntity } from '../objects/route-entity';
import { findRoomWithWalls, type RoomWithWalls } from '../walls/wall-list';

/** A Room with everything its page shows. */
export interface RoomDetail extends RoomWithWalls {
  /** The home of the Room, which a new Document or Device from here belongs to. */
  readonly propertyId: EntityId;
  /**
   * Those of the Devices in the Room included. Newest first by date, those without a date last, as
   * the repository orders them.
   */
  readonly documents: PartRead<readonly Document[]>;
  /** By name. */
  readonly devices: PartRead<readonly Device[]>;
}

/**
 * Reads the active Room `id` with everything in it. Null if there is no active one. Documents or
 * Devices that cannot be read come back as `failed`, so the Walls stay within reach.
 */
export const findRoomDetail: FindEntity<RoomDetail> = (repositories, id) => {
  const found = findRoomWithWalls(repositories, id);
  if (found === null) return null;
  const floor = repositories.floor.findById(found.room.floorId);
  // Never on its own: a Floor takes its Rooms along to the trash.
  if (floor === null) return null;
  return {
    ...found,
    propertyId: floor.propertyId,
    documents: readPart(() => repositories.document.listByRoom(id)),
    devices: readPart(() =>
      [...repositories.device.listByRoom(id)].sort((a, b) => compareNames(a.name, b.name)),
    ),
  };
};
