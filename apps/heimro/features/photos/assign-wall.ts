/**
 * Which Wall a new photo goes to (#296): the Walls of the home by room and floor, the Wall chosen
 * from them, and creating one with a tap. Pure over the repositories; `use-wall-choice.ts` holds the
 * state. The choice never decides whether the photo may be saved: the save reads the Wall again
 * (`use-photo-save.ts`).
 */
import { DatabaseError, type EntityId, type IdGenerator, type Wall } from '@nordbrise/home-core';

import type { Repositories } from '../../services/data-access/guarded-repositories';
import { createWallInRoom } from '../walls/save-wall';

/** What the reads and `addWall` use. */
type PlaceRepositories = Pick<Repositories, 'property' | 'floor' | 'room' | 'wall'>;

/** A Room with its Walls, oldest first. */
export interface RoomPlaces {
  readonly id: EntityId;
  readonly name: string;
  readonly walls: readonly Pick<Wall, 'id' | 'name'>[];
}

/** A Floor with its Rooms, in the stored order. */
export interface FloorPlaces {
  readonly id: EntityId;
  readonly name: string;
  readonly rooms: readonly RoomPlaces[];
}

/** The outcome of reading the home. */
export type PlacesRead =
  | {
      readonly kind: 'read';
      /** Null without an active home. */
      readonly propertyId: EntityId | null;
      readonly floors: readonly FloorPlaces[];
    }
  | { readonly kind: 'failed'; readonly error: unknown };

/** The chosen Wall, with the names as last read; they stay when a later read fails. */
export interface ChosenWall {
  readonly id: EntityId;
  readonly name: string;
  readonly roomId: EntityId;
  /** Null if they could not be read. */
  readonly place: { readonly room: string; readonly floor: string } | null;
}

/** What the user sees and has chosen. */
export interface WallChoice {
  readonly read: PlacesRead;
  readonly chosen: ChosenWall | null;
  /** The Room whose Walls are offered. */
  readonly roomId: EntityId | null;
  /** The user asked for another Wall and has not chosen one yet. */
  readonly isChanging: boolean;
}

/** Reads the home `propertyId`, or the one the app shows if that is null or gone. Never throws. */
export function readPlaces(
  repositories: PlaceRepositories,
  propertyId: EntityId | null,
): PlacesRead {
  try {
    const homes = repositories.property.list();
    const home = homes.find(({ id }) => id === propertyId) ?? homes[0];
    if (home === undefined) return { kind: 'read', propertyId: null, floors: [] };
    const floors = repositories.floor.listByProperty(home.id).map(({ id, name }) => ({
      id,
      name,
      rooms: repositories.room.listByFloor(id).map((room) => ({
        id: room.id,
        name: room.name,
        walls: repositories.wall.listByRoom(room.id),
      })),
    }));
    return { kind: 'read', propertyId: home.id, floors };
  } catch (error: unknown) {
    return { kind: 'failed', error };
  }
}

/**
 * The first choice: `wall`; without one but with a room `inRoomId`, no Wall yet, and the Walls of
 * that Room are offered; without both, the last used Wall. `propertyId` is the home of that Wall or
 * Room, for later reads. Never throws; without a readable last used Wall the user chooses one.
 */
export function startWallChoice(
  repositories: PlaceRepositories,
  wall: Wall | null,
  inRoomId: EntityId | null = null,
): { readonly choice: WallChoice; readonly propertyId: EntityId | null } {
  const first = wall ?? (inRoomId === null ? orNull(() => repositories.wall.findLastUsed()) : null);
  const roomId = first?.roomId ?? inRoomId;
  const propertyId = orNull(() => {
    const room = roomId === null ? null : repositories.room.findById(roomId);
    return room === null ? null : (repositories.floor.findById(room.floorId)?.propertyId ?? null);
  });
  const read = readPlaces(repositories, propertyId);
  const chosen =
    first === null
      ? null
      : (findWall(read, first.id) ?? {
          id: first.id,
          name: first.name,
          roomId: first.roomId,
          place: null,
        });
  return {
    choice: { read, chosen, roomId, isChanging: false },
    propertyId,
  };
}

/** Whether the chosen Wall is in the trash or deleted, as last read; false if nobody knows. */
export function isChosenGone({ read, chosen }: WallChoice): boolean {
  return chosen !== null && read.kind === 'read' && findWall(read, chosen.id) === null;
}

/** Whether the user has to choose, or wants to; otherwise "Speichern" is the only step. */
export function isPickerOpen(choice: WallChoice): boolean {
  return choice.isChanging || choice.chosen === null || isChosenGone(choice);
}

/** The Room whose Walls are offered, or null if none is chosen or it is gone. */
export function openRoom({ read, roomId }: WallChoice): RoomPlaces | null {
  return roomsOf(read).find(({ id }) => id === roomId) ?? null;
}

/** Offers the Walls of `roomId`. A Wall of another Room is given up, so it is not saved to unseen. */
export function chooseRoom(choice: WallChoice, roomId: EntityId): WallChoice {
  const chosen = choice.chosen?.roomId === roomId ? choice.chosen : null;
  return { ...choice, roomId, chosen, isChanging: true };
}

/** Chooses the Wall `wallId`; without effect if it is not among the ones read. */
export function chooseWall(choice: WallChoice, wallId: EntityId): WallChoice {
  const chosen = findWall(choice.read, wallId);
  return chosen === null ? choice : { ...choice, chosen, roomId: chosen.roomId, isChanging: false };
}

/**
 * The choice after the home was read again, such as after "Raum anlegen" on the screen above. While
 * the user is choosing, the one Room or Wall that is new gets chosen: it was made for this photo.
 */
export function withPlaces(choice: WallChoice, read: PlacesRead): WallChoice {
  const next = { ...choice, read };
  if (choice.read.kind === 'failed' || !isPickerOpen(choice)) return next;
  // Such as a Wall that was restored from the trash.
  if (!isPickerOpen(next)) return next;
  const newRoom = onlyNew(roomsOf(choice.read), roomsOf(read));
  if (newRoom !== null) return chooseRoom(next, newRoom.id);
  const newWall = onlyNew(openRoom(choice)?.walls ?? [], openRoom(next)?.walls ?? []);
  return newWall === null ? next : chooseWall(next, newWall.id);
}

/** A Wall to create. */
export interface NewWall {
  readonly roomId: EntityId;
  readonly name: string;
}

/** The outcome of `addWall`. */
export type AddWallOutcome =
  | { readonly kind: 'added'; readonly wallId: EntityId }
  /** The repository threw; mapped by `repositoryErrorKeys`. */
  | { readonly kind: 'failed'; readonly error: unknown };

/** The ID each new Wall was tried with, by Room and name; one per screen. */
export type NewWallIds = Map<string, EntityId>;

/** The key of `wall` in `NewWallIds`. */
export function newWallKey({ roomId, name }: NewWall): string {
  return `${roomId} ${name}`;
}

/**
 * Creates `wall`. A second try uses the same ID, so a double tap, or a try that landed although it
 * reported an error, makes no second Wall. Never throws.
 */
export function addWall(
  repositories: Pick<Repositories, 'wall'>,
  newId: IdGenerator,
  ids: NewWallIds,
  wall: NewWall,
): AddWallOutcome {
  const key = newWallKey(wall);
  try {
    const wallId = ids.get(key) ?? newId();
    ids.set(key, wallId);
    const result = createWallInRoom(repositories, { wallId, ...wall });
    if (result.kind === 'saved') return { kind: 'added', wallId };
    if (result.kind === 'invalid-name') return { kind: 'failed', error: result.issue };
    if (!isEntityExists(result.error)) return result;
    if (repositories.wall.findById(wallId) !== null) return { kind: 'added', wallId };
    // Stored by an earlier tap and in the trash since: this tap asks for a new one.
    ids.delete(key);
    return addWall(repositories, newId, ids, wall);
  } catch (error: unknown) {
    return { kind: 'failed', error };
  }
}

/** The choice of the Wall `wallId` just created, also if the home cannot be read again now. */
export function withAddedWall(
  choice: WallChoice,
  read: PlacesRead,
  wallId: EntityId,
  { roomId, name }: NewWall,
): WallChoice {
  const place = findRoom(choice.read, roomId);
  return {
    read,
    chosen: findWall(read, wallId) ?? {
      id: wallId,
      name,
      roomId,
      place: place === null ? null : { room: place.room.name, floor: place.floor.name },
    },
    roomId,
    isChanging: false,
  };
}

function roomsOf(read: PlacesRead): readonly RoomPlaces[] {
  return read.kind === 'read' ? read.floors.flatMap(({ rooms }) => rooms) : [];
}

function findRoom(
  read: PlacesRead,
  roomId: EntityId,
): { readonly floor: FloorPlaces; readonly room: RoomPlaces } | null {
  if (read.kind === 'failed') return null;
  for (const floor of read.floors) {
    const room = floor.rooms.find(({ id }) => id === roomId);
    if (room !== undefined) return { floor, room };
  }
  return null;
}

function findWall(read: PlacesRead, wallId: EntityId): ChosenWall | null {
  const home = roomsOf(read).find(({ walls }) => walls.some(({ id }) => id === wallId));
  const found = home === undefined ? null : findRoom(read, home.id);
  const wall = found?.room.walls.find(({ id }) => id === wallId);
  if (found === null || wall === undefined) return null;
  return {
    id: wall.id,
    name: wall.name,
    roomId: found.room.id,
    place: { room: found.room.name, floor: found.floor.name },
  };
}

/** The entry of `after` that `before` does not have, if there is exactly one. */
function onlyNew<Entry extends { readonly id: EntityId }>(
  before: readonly Entry[],
  after: readonly Entry[],
): Entry | null {
  const known = new Set(before.map(({ id }) => id));
  const added = after.filter(({ id }) => !known.has(id));
  return added.length === 1 ? (added[0] ?? null) : null;
}

function orNull<Value>(read: () => Value | null): Value | null {
  try {
    return read();
  } catch {
    return null;
  }
}

function isEntityExists(error: unknown): boolean {
  return error instanceof DatabaseError && error.detail.code === 'entity-exists';
}
