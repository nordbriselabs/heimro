/**
 * Where the base and the overlay photo lie in the comparison (#253), and the arithmetic of its
 * controls. Pure: no component, no database, nothing is rounded or stored.
 *
 * The stored transform is defined in pixels of the stored files (ADR-0043 §1). The base photo is
 * fitted into the frame, which gives screen points per base pixel; the overlay photo is then as
 * large as the transform makes it and turned about its own centre, whose place on the base photo
 * `applyAlignmentTransform` gives. Turning about the centre is React Native's default, so the
 * screen needs no other transform origin.
 */
import { applyAlignmentTransform, type AlignmentTransform } from '@nordbrise/home-core';

import {
  fittedPhotoBox,
  type Box,
  type PhotoPixelSize,
  type Size,
} from '../photo-editor/marking-geometry';
import type { AlignmentRead } from './overlay-selection';

/** The box a photo is shown in, in screen points of the frame, turned about its centre. */
export interface PlacedPhoto extends Box {
  /** Degrees, positive clockwise, as React Native's `rotate`. */
  readonly rotation: number;
}

/** Both photos in the frame. */
export interface OverlayPlacement {
  readonly base: PlacedPhoto;
  readonly overlay: PlacedPhoto;
}

/** What the comparison knows of the pair's alignment: the read, checked against the photo sizes. */
export type ShownAlignment =
  | AlignmentRead
  /** A photo has no valid stored size: the alignment counts as faulty (ADR-0043 §1). */
  | { readonly kind: 'invalid-photo-size' };

/** The frame of a very tall base photo is no taller than this, so the controls stay near. */
const MIN_FRAME_ASPECT_RATIO = 0.75;
/** The frame of a very wide base photo is no flatter than this. */
const MAX_FRAME_ASPECT_RATIO = 3;
/** The frame's shape when the base photo has no valid size. */
const FALLBACK_ASPECT_RATIO = 4 / 3;

/** `read`, or `invalid-photo-size` for a stored alignment that a photo's size makes unusable. */
export function shownAlignment(
  read: AlignmentRead,
  base: PhotoPixelSize,
  overlay: PhotoPixelSize,
): ShownAlignment {
  if (read.kind !== 'stored') return read;
  return mappedCentre(read.alignment.transform, base, overlay) === null
    ? { kind: 'invalid-photo-size' }
    : read;
}

/**
 * Whether both photos have a valid stored size. Without one home-core refuses every alignment of
 * the pair (ADR-0043 §1), so the app does not offer to set it.
 */
export function haveValidSizes(base: PhotoPixelSize, overlay: PhotoPixelSize): boolean {
  // `fittedPhotoBox` is the one check of a photo's size here; it is null for an invalid one.
  return [base, overlay].every((photo) => fittedPhotoBox({ width: 1, height: 1 }, photo) !== null);
}

/**
 * Both photos in `frame`: the base photo fitted, the overlay photo where `transform` puts it.
 * Without a transform, or with one that a photo's size makes unusable, both photos are fitted into
 * the frame, unturned. Null before the first layout.
 */
export function placeOverlay(
  frame: Size,
  base: PhotoPixelSize,
  overlay: PhotoPixelSize,
  transform: AlignmentTransform | null,
): OverlayPlacement | null {
  if (!(frame.width > 0 && frame.height > 0)) return null;
  const baseBox = fitted(frame, base);
  const centre = transform === null ? null : mappedCentre(transform, base, overlay);
  if (transform === null || centre === null) {
    return { base: baseBox, overlay: fitted(frame, overlay) };
  }
  const pointsPerOverlayPixel = (baseBox.width / base.widthPx) * transform.scale;
  const width = overlay.widthPx * pointsPerOverlayPixel;
  const height = overlay.heightPx * pointsPerOverlayPixel;
  return {
    base: baseBox,
    overlay: {
      x: baseBox.x + centre.x * baseBox.width - width / 2,
      y: baseBox.y + centre.y * baseBox.height - height / 2,
      width,
      height,
      rotation: transform.rotation,
    },
  };
}

/** Width by height of the frame: the base photo's shape, within limits. */
export function frameAspectRatio(base: PhotoPixelSize): number {
  // `fittedPhotoBox` is the one check of a photo's size here; it is null for an invalid one.
  const box = fittedPhotoBox({ width: 1, height: 1 }, base);
  if (box === null) return FALLBACK_ASPECT_RATIO;
  return Math.min(MAX_FRAME_ASPECT_RATIO, Math.max(MIN_FRAME_ASPECT_RATIO, box.width / box.height));
}

/**
 * The whole percentage, 0 to 100, at `x` along a control `width` wide that starts and ends `inset`
 * inside its edges. Null while the control has no width, or if `x` is no finite number.
 */
export function percentAt(x: number, width: number, inset = 0): number | null {
  const length = width - 2 * inset;
  if (!Number.isFinite(x) || !(length > 0)) return null;
  return Math.round(Math.min(1, Math.max(0, (x - inset) / length)) * 100);
}

/** The overlay photo's centre on the base photo, normalised; null if the transform is unusable. */
function mappedCentre(
  transform: AlignmentTransform,
  base: PhotoPixelSize,
  overlay: PhotoPixelSize,
): { readonly x: number; readonly y: number } | null {
  const mapped = applyAlignmentTransform(transform, { x: 0.5, y: 0.5 }, overlay, base);
  return mapped.ok ? mapped.value : null;
}

/** The photo fitted into the frame; one without a valid size gets the whole frame. */
function fitted(frame: Size, photo: PhotoPixelSize): PlacedPhoto {
  const box = fittedPhotoBox(frame, photo) ?? { x: 0, y: 0, ...frame };
  return { ...box, rotation: 0 };
}
