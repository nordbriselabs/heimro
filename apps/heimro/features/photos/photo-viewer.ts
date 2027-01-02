/**
 * The pure parts of the photo full view (#140): the order it pages through and where a page step
 * leads. The URI of a stored photo's file comes from `storedFileUri`.
 */
import type { EntityId, Photo, PhotoStage } from '@nordbrise/home-core';

import type { SwipeDirection } from './photo-zoom';

/**
 * Where a tap on a photo in the wall detail (#43) leads: the full view of that photo, which
 * pages through the other photos of its wall by itself.
 */
export function photoViewerHref(photoId: EntityId) {
  return { pathname: '/photo/[photoId]', params: { photoId } } as const;
}

/**
 * The position of each stage in the wall detail, in the order of building (spec F2) and of
 * home-core's `BUILDING_STAGES`. A `Record`, so a stage added later fails the type check here. No
 * list of a wall holds a label photo (ADR-0062 §4); its rank only completes the `Record`.
 */
const STAGE_RANK: Readonly<Record<PhotoStage, number>> = {
  shell: 0,
  before_plaster: 1,
  finished: 2,
  label: 3,
};

/**
 * The photos of a wall in the order of the wall detail (#43): grouped by stage (shell, before
 * plastering, finished), inside a group in the stored order of `listByWall` (oldest first).
 * Returns a new list; `photos` stays as it is.
 */
export function wallDetailOrder(photos: readonly Photo[]): readonly Photo[] {
  // `sort` is stable, so the stored order inside a stage stays.
  return [...photos].sort((left, right) => STAGE_RANK[left.stage] - STAGE_RANK[right.stage]);
}

/**
 * The photo the full view shows after the photo at `index` of `photos` went to the trash (#164):
 * the next one, else the previous one, or null if it was the only one and the view closes.
 */
export function photoAfterDelete(photos: readonly Photo[], index: number): Photo | null {
  return photos[index + 1] ?? photos[index - 1] ?? null;
}

/**
 * The index one page step from `index` in a list of `count` photos, or null at the first or last
 * photo: the full view stops there instead of wrapping around.
 */
export function stepPhoto(index: number, count: number, direction: SwipeDirection): number | null {
  const next = direction === 'next' ? index + 1 : index - 1;
  return next < 0 || next >= count ? null : next;
}
