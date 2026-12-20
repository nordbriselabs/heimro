/**
 * Reading the wall detail (spec "Screens and navigation", F2; #187): the Wall with its Photos,
 * grouped by stage. Pure over the repositories, so the screen only renders the result and the
 * tests need no navigator.
 */
import { DatabaseError, type Photo, type PhotoStage, type Wall } from '@nordbrise/home-core';

import { repositoryErrorKeys } from '../../services/data-access/repository-error-message';
import type { FindEntity } from '../objects/route-entity';
import { wallDetailOrder } from '../photos/photo-viewer';

/** The outcome of reading a Wall's Photos, discriminated by `kind`. */
export type WallPhotosRead =
  /** The active Photos in the order of the wall detail (`wallDetailOrder`). */
  | { readonly kind: 'read'; readonly photos: readonly Photo[] }
  /** `listByWall` threw; the screen explains it below the Wall's name, with a retry. */
  | { readonly kind: 'failed'; readonly error: unknown };

/** A Wall with its Photos, as the wall detail shows them. */
export interface WallWithPhotos {
  readonly wall: Wall;
  readonly photos: WallPhotosRead;
}

/**
 * Reads the active Wall `id` and its Photos in one lookup, so the frame (`RouteEntityScreen`)
 * reads both again when the user comes back from the full view. Null if there is no active Wall.
 * A failed Wall read reaches the frame; a failed Photo read (also a stage this version does not
 * know, ADR-0011 point 10) comes back as `failed`, so the Wall's name stays on the screen.
 */
export const findWallWithPhotos: FindEntity<WallWithPhotos> = (repositories, id) => {
  const wall = repositories.wall.findById(id);
  if (wall === null) return null;
  try {
    return {
      wall,
      photos: { kind: 'read', photos: wallDetailOrder(repositories.photo.listByWall(wall.id)) },
    };
  } catch (error: unknown) {
    return { wall, photos: { kind: 'failed', error } };
  }
};

/** The Photos of one stage, in the order of the wall detail. Never empty. */
export interface StageGroup {
  readonly stage: PhotoStage;
  readonly photos: readonly Photo[];
}

/**
 * Splits `photos`, already in the order of the wall detail (`wallDetailOrder`), into one group per
 * stage that has Photos, in that order. A stage without Photos gets no group. Each group carries
 * the stage stored with its Photos, never another one.
 */
export function groupByStage(photos: readonly Photo[]): readonly StageGroup[] {
  const groups: { stage: PhotoStage; photos: Photo[] }[] = [];
  for (const photo of photos) {
    const last = groups[groups.length - 1];
    if (last?.stage === photo.stage) last.photos.push(photo);
    else groups.push({ stage: photo.stage, photos: [photo] });
  }
  return groups;
}

/**
 * Whether the message of a failed Photo read offers "Erneut versuchen". Yes for every error whose
 * message has a button that reads again, and for a stored value this version cannot read: a read
 * changes nothing, and the issue asks for a next step on the screen (#187). No after a failed
 * ROLLBACK (only a full restart helps, `repositoryErrorKeys`) and for `manage-storage`, which no
 * read needs.
 */
export function canRetryPhotoRead(error: unknown): boolean {
  if (
    error instanceof DatabaseError &&
    (error.detail.code === 'unknown-enum-value' || error.detail.code === 'invalid-stored-value')
  ) {
    return true;
  }
  const { action } = repositoryErrorKeys(error);
  return action !== null && action.kind !== 'manage-storage';
}
