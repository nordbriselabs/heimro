/**
 * The pure parts of the photo full view (#140): the order it pages through, where a page step
 * leads, and the URI of a stored photo's file.
 */
import { isStoredFilePath, type EntityId, type Photo, type PhotoStage } from '@nordbrise/home-core';

import { STORED_FILES_FOLDER } from '../../services/backup/snapshot-files';
import { DATA_FOLDER, fileUriToPath, joinPath, pathToFileUri } from '../../services/database/paths';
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
 * home-core's `PHOTO_STAGES`. A `Record`, so a stage added later fails the type check here.
 */
const STAGE_RANK: Readonly<Record<PhotoStage, number>> = {
  shell: 0,
  before_plaster: 1,
  finished: 2,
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
 * The index one page step from `index` in a list of `count` photos, or null at the first or last
 * photo: the full view stops there instead of wrapping around.
 */
export function stepPhoto(index: number, count: number, direction: SwipeDirection): number | null {
  const next = direction === 'next' ? index + 1 : index - 1;
  return next < 0 || next >= count ? null : next;
}

/**
 * The `file://` URI of the stored file `filePath` (relative to `files/`, ADR-0011) below the
 * document directory `documentDirectoryUri` (`Paths.document.uri`): `<document>/data/files/…`.
 * Null if `filePath` breaks the path rule of ADR-0012 §1, so no stored value can point the view
 * outside `files/`, or if the document directory is no `file://` URI. The view then shows the
 * message for an unreadable file; nothing is written.
 */
export function storedPhotoUri(documentDirectoryUri: string, filePath: string): string | null {
  if (!isStoredFilePath(filePath)) return null;
  let documentDirectory: string;
  try {
    documentDirectory = fileUriToPath(documentDirectoryUri);
  } catch {
    return null;
  }
  const filesDirectory = joinPath(joinPath(documentDirectory, DATA_FOLDER), STORED_FILES_FOLDER);
  return pathToFileUri(joinPath(filesDirectory, filePath));
}
