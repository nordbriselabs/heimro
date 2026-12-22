/**
 * The pure parts of opening the before/after overlay (spec F7, #252): when the wall detail offers
 * it, which two photos of the wall it starts with, choosing and swapping them, and reading the
 * stored alignment of the chosen pair (ADR-0043). The base photo is the one the overlay is laid
 * on, usually the finished wall; the overlay photo is laid on top, usually the shell. Base and
 * overlay are never the same photo. Nothing here writes.
 */
import {
  DatabaseError,
  type EntityId,
  type Photo,
  type PhotoAlignment,
} from '@nordbrise/home-core';

import type { Repositories } from '../../services/data-access/guarded-repositories';
import type { WallPhotosRead } from '../walls/wall-detail';

/** The route of the overlay; static, so Expo Router matches it before `wall/[wallId]`. */
const OVERLAY_ROUTE = '/wall/overlay';

/** The route of aligning two photos (#254); static, as `OVERLAY_ROUTE`. */
const ALIGN_ROUTE = '/wall/align';

/** The route of adjusting an alignment by hand (#255); static, as `OVERLAY_ROUTE`. */
const FINE_TUNE_ROUTE = '/wall/fine-tune';

/** The fewest photos an overlay needs: a base and a different overlay photo. */
const MIN_PHOTOS = 2;

/** Where "Überlagerung" in the wall detail leads: the overlay of the Wall `wallId`. */
export function overlayHref(wallId: EntityId) {
  return { pathname: OVERLAY_ROUTE, params: { wallId } } as const;
}

/** Whether the wall detail offers the overlay: only with at least two Photos read. */
export function canOpenOverlay(photos: WallPhotosRead): boolean {
  return photos.kind === 'read' && photos.photos.length >= MIN_PHOTOS;
}

/** The two Photos of an overlay, always two different ones. */
export interface OverlayPair {
  readonly baseId: EntityId;
  readonly overlayId: EntityId;
}

/** Where "Fotos ausrichten" and "Neu ausrichten" lead: setting the control points of `pair`. */
export function alignHref(wallId: EntityId, { baseId, overlayId }: OverlayPair) {
  return { pathname: ALIGN_ROUTE, params: { wallId, baseId, overlayId } } as const;
}

/** Where "Von Hand feinjustieren" leads: adjusting the stored alignment of `pair` (#255). */
export function fineTuneHref(wallId: EntityId, { baseId, overlayId }: OverlayPair) {
  return { pathname: FINE_TUNE_ROUTE, params: { wallId, baseId, overlayId } } as const;
}

/** Which of the two Photos a choice sets. */
export type OverlayRole = 'base' | 'overlay';

/**
 * The pair the overlay starts with, from the Photos in the order of the wall detail
 * (`wallDetailOrder`: shell, before plastering, finished; oldest first inside a stage): the newest
 * finished Photo as base, else the last Photo; the first other Photo as overlay, usually the
 * oldest shell photo. Null with fewer than two Photos.
 */
export function defaultPair(photos: readonly Photo[]): OverlayPair | null {
  const finished = photos.filter((photo) => photo.stage === 'finished');
  const base = finished[finished.length - 1] ?? photos[photos.length - 1];
  return base === undefined ? null : pairWithBase(photos, base.id);
}

/**
 * The pair the screen shows: `chosen` while both its Photos are still among `photos` and differ;
 * a Photo that is gone (deleted on another screen) is replaced as `defaultPair` would choose it,
 * never by the other Photo of the pair. Null with fewer than two Photos.
 */
export function resolvePair(
  photos: readonly Photo[],
  chosen: OverlayPair | null,
): OverlayPair | null {
  const fallback = defaultPair(photos);
  if (fallback === null || chosen === null) return fallback;
  const present = (id: EntityId) => photos.some((photo) => photo.id === id);
  const baseId = present(chosen.baseId) ? chosen.baseId : fallback.baseId;
  if (present(chosen.overlayId) && chosen.overlayId !== baseId) {
    return { baseId, overlayId: chosen.overlayId };
  }
  return pairWithBase(photos, baseId);
}

/**
 * `pair` with the Photo `id` in `role`. The Photo the other role already has is not choosable:
 * `pair` comes back as it is, so base and overlay never are the same Photo.
 */
export function choosePhoto(pair: OverlayPair, role: OverlayRole, id: EntityId): OverlayPair {
  if (role === 'base') return id === pair.overlayId ? pair : { ...pair, baseId: id };
  return id === pair.baseId ? pair : { ...pair, overlayId: id };
}

/** `pair` with base and overlay swapped; with two Photos the only way to change the roles. */
export function swapPair(pair: OverlayPair): OverlayPair {
  return { baseId: pair.overlayId, overlayId: pair.baseId };
}

/** The outcome of reading the stored alignment of a pair, discriminated by `kind`. */
export type AlignmentRead =
  /** The active alignment of the ordered pair, as stored. */
  | { readonly kind: 'stored'; readonly alignment: PhotoAlignment }
  /** The pair has no alignment yet. */
  | { readonly kind: 'none' }
  /**
   * A stored value breaks its format (ADR-0043 §6): the alignment is not used and stays as it is
   * until the user sets it again, which replaces it.
   */
  | { readonly kind: 'invalid' }
  /** The read threw another error; the screen explains it with `repositoryErrorKeys`. */
  | { readonly kind: 'failed'; readonly error: unknown };

/**
 * Reads the stored alignment of the overlay `pair.overlayId` on the base `pair.baseId`. The pair
 * the other way round is another alignment (`getByPair`).
 */
export function readAlignment(
  repository: Pick<Repositories['photoAlignment'], 'getByPair'>,
  pair: OverlayPair,
): AlignmentRead {
  try {
    const alignment = repository.getByPair(pair.baseId, pair.overlayId);
    return alignment === null ? { kind: 'none' } : { kind: 'stored', alignment };
  } catch (error: unknown) {
    if (error instanceof DatabaseError && error.detail.code === 'invalid-stored-value') {
      return { kind: 'invalid' };
    }
    return { kind: 'failed', error };
  }
}

/** `baseId` with the first other Photo of `photos` as overlay; null if there is no other. */
function pairWithBase(photos: readonly Photo[], baseId: EntityId): OverlayPair | null {
  const overlay = photos.find((photo) => photo.id !== baseId);
  return overlay === undefined ? null : { baseId, overlayId: overlay.id };
}
