/**
 * Who makes a photo upright (ADR-0027 §2 point 2): the image decoder from the EXIF `Orientation`,
 * or the pipeline with its own rotate and flip – never both.
 */
import type { PixelSize } from './target-size';

/** Where a photo comes from. */
export type PhotoSource = 'camera' | 'gallery';

/** The platforms the app runs on. */
export type DevicePlatform = 'ios' | 'android';

/** Degrees the pipeline rotates clockwise. */
export type ClockwiseRotation = 0 | 90 | 180 | 270;

/**
 * The pipeline's own transform: first a horizontal flip if `flipHorizontal`, then a clockwise
 * rotation. `swapsDimensions` is true for 90° and 270°, where the upright width is the decoded
 * height.
 */
export interface OrientationFix {
  readonly flipHorizontal: boolean;
  readonly rotateClockwise: ClockwiseRotation;
  readonly swapsDimensions: boolean;
}

/** No transform: the pixels are upright as decoded. */
export const NO_ORIENTATION_FIX: OrientationFix = {
  flipHorizontal: false,
  rotateClockwise: 0,
  swapsDimensions: false,
};

/**
 * The fix for each EXIF `Orientation` 1–8 (Exif 2.3, tag 0x0112). 2 is mirrored, 3 upside down,
 * 4 mirrored upside down, 5 transposed, 6 turned left (rotate 90° to fix), 7 transversed, 8 turned
 * right (rotate 270° to fix). A flip followed by a rotation covers the mirrored ones.
 */
const FIX_BY_EXIF_ORIENTATION: Readonly<Record<number, OrientationFix>> = {
  1: NO_ORIENTATION_FIX,
  2: { flipHorizontal: true, rotateClockwise: 0, swapsDimensions: false },
  3: { flipHorizontal: false, rotateClockwise: 180, swapsDimensions: false },
  4: { flipHorizontal: true, rotateClockwise: 180, swapsDimensions: false },
  5: { flipHorizontal: true, rotateClockwise: 270, swapsDimensions: true },
  6: { flipHorizontal: false, rotateClockwise: 90, swapsDimensions: true },
  7: { flipHorizontal: true, rotateClockwise: 90, swapsDimensions: true },
  8: { flipHorizontal: false, rotateClockwise: 270, swapsDimensions: true },
};

/** Per platform and source: whether the decoder already applies the EXIF `Orientation`. */
export type DecoderOrientationTable = Readonly<
  Record<DevicePlatform, Readonly<Record<PhotoSource, boolean>>>
>;

/**
 * What `expo-image-manipulator` 58.0.16 does, read from its native sources (not documented):
 * on iOS `manipulate` adds `ImageFixOrientationTransformer` right after loading, which draws the
 * pixels upright; on Android the image loader decodes through Glide's `asBitmap()`, which applies
 * the EXIF orientation while decoding. Camera shots (`skipProcessing: false`) and gallery images
 * go through the same decoder. So the pipeline adds no transform of its own. The device check
 * (ADR-0027 §8, nordbriselabs/heimro#59) proves this per platform and source; a cell that turns
 * out wrong is flipped here, and the pipeline then rotates by itself.
 */
export const DECODER_APPLIES_ORIENTATION: DecoderOrientationTable = {
  ios: { camera: true, gallery: true },
  android: { camera: true, gallery: true },
};

/** What the pipeline needs to decide who makes the photo upright. */
export interface OrientationContext {
  readonly platform: DevicePlatform;
  readonly source: PhotoSource;
  /** The EXIF `Orientation` the camera or picker reported; undefined if it reported none. */
  readonly exifOrientation: number | undefined;
}

/**
 * The pipeline's own transform for a photo: none where the decoder applies the orientation
 * (`decoderTable`), otherwise the fix for `exifOrientation`. A missing or unknown value (not 1–8)
 * counts as 1; the verify step still refuses output that says it is not upright.
 */
export function pipelineOrientationFix(
  context: OrientationContext,
  decoderTable: DecoderOrientationTable = DECODER_APPLIES_ORIENTATION,
): OrientationFix {
  if (decoderTable[context.platform][context.source]) return NO_ORIENTATION_FIX;
  if (context.exifOrientation === undefined) return NO_ORIENTATION_FIX;
  return FIX_BY_EXIF_ORIENTATION[context.exifOrientation] ?? NO_ORIENTATION_FIX;
}

/** The upright size of a decoded image after `fix`. */
export function uprightSize(decoded: PixelSize, fix: OrientationFix): PixelSize {
  return fix.swapsDimensions ? { widthPx: decoded.heightPx, heightPx: decoded.widthPx } : decoded;
}
