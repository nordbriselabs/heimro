/**
 * Strip by allow-list, then verify (ADR-0027 §3): the only way to get a `VerifiedJpeg`, the type
 * the photo write of the file service accepts (§2 point 6). Pure TypeScript on the finished JPEG
 * bytes, so it does not depend on what the image library documents or does with metadata.
 */
import { EXIF_IDENTIFIER, readExifOrientation } from './exif-orientation';
import {
  ADOBE_IDENTIFIER,
  hasAsciiAt,
  isApplicationMarker,
  Marker,
  readAdobeTransform,
  readFrameHeader,
  readJpegSegments,
  startsWithAscii,
  type FrameHeader,
  type JpegSegment,
} from './jpeg-structure';
import type { PixelSize } from './target-size';

declare const verifiedJpegBrand: unique symbol;

/**
 * JPEG bytes that passed the strip-and-verify step: a baseline or progressive JPEG with 8-bit
 * samples and 1 or 3 components, whose only metadata segments are JFIF, ICC profile and Adobe
 * (transform 1), and whose SOF size is `widthPx` × `heightPx`. Only `stripAndVerifyJpeg` creates
 * one (the brand), so no code path can hand unchecked bytes to the photo write. Never change
 * `bytes` after it was created.
 */
export interface VerifiedJpeg {
  readonly bytes: Uint8Array;
  /** Width from the SOF of `bytes`: the value stored as `width_px`. */
  readonly widthPx: number;
  /** Height from the SOF of `bytes`: the value stored as `height_px`. */
  readonly heightPx: number;
  readonly [verifiedJpegBrand]: true;
}

/** Why the step refused the bytes (ADR-0027 §3, §5). Nothing is stored in either case. */
export type JpegCheckFailureKind =
  /** The structure is not one the stored-photo rule allows. */
  | 'refused-structure'
  /** An Exif `Orientation` other than 1, or an unreadable IFD0: the pixels may not be upright. */
  | 'orientation-not-applied'
  /** The stripped bytes failed the second, independent pass. */
  | 'verification-failed';

/** The outcome of `stripAndVerifyJpeg`. */
export type JpegCheckResult =
  | { readonly ok: true; readonly jpeg: VerifiedJpeg }
  | { readonly ok: false; readonly kind: JpegCheckFailureKind };

/** The identifiers of the kept APP0 and APP2 segments. */
const JFIF_IDENTIFIER = 'JFIF\0';
const ICC_IDENTIFIER = 'ICC_PROFILE\0';
/** The only sample precision a stored photo may have. */
const SAMPLE_PRECISION_BITS = 8;
/** Greyscale and YCbCr: the only component counts a stored photo may have. */
const GREYSCALE_COMPONENTS = 1;
const COLOUR_COMPONENTS = 3;
/** The APP14 Adobe transform flag for YCbCr. */
const ADOBE_TRANSFORM_YCBCR = 1;
/** Table and restart segments, kept unchanged. */
const KEPT_TABLE_MARKERS: ReadonlySet<number> = new Set([Marker.DQT, Marker.DHT, Marker.DRI]);
/** The frame types a stored photo may have: baseline and progressive. */
const ALLOWED_FRAME_MARKERS: ReadonlySet<number> = new Set([Marker.SOF0, Marker.SOF2]);
/** Every marker other than APPn and COM that a stored photo may contain. */
const KEPT_STRUCTURE_MARKERS: ReadonlySet<number> = new Set([
  Marker.SOI,
  Marker.EOI,
  Marker.SOS,
  ...KEPT_TABLE_MARKERS,
  ...ALLOWED_FRAME_MARKERS,
]);
/** The range of SOFn markers, and the two non-frame markers inside it besides DHT. */
const FIRST_FRAME_MARKER = 0xc0;
const LAST_FRAME_MARKER = 0xcf;
const JPG_MARKER = 0xc8;
const DAC_MARKER = 0xcc;

/**
 * Strips every metadata segment of `bytes` except JFIF, ICC profile and Adobe, drops everything
 * after the first EOI, and verifies the result in a second pass against `target`, the size of
 * ADR-0027 §2 point 3. Returns the `VerifiedJpeg` or the kind of refusal.
 */
export function stripAndVerifyJpeg(bytes: Uint8Array, target: PixelSize): JpegCheckResult {
  const structure = readJpegSegments(bytes);
  if (structure === null) return refused('refused-structure');
  const { segments } = structure;
  const frame = singleAllowedFrame(segments);
  if (frame === null) return refused('refused-structure');
  if (!segments.some((segment) => segment.marker === Marker.SOS)) {
    return refused('refused-structure');
  }
  const kept: JpegSegment[] = [];
  for (const segment of segments) {
    const decision = decide(segment, frame);
    if (decision === 'refuse') return refused('refused-structure');
    if (decision === 'keep') kept.push(segment);
  }
  if (!orientationIsApplied(segments)) return refused('orientation-not-applied');
  return verifyStrippedJpeg(concatenate(kept), target);
}

/**
 * The second, independent pass over stripped bytes (ADR-0027 §3, "Verify"): SOI first, EOI last,
 * a scan, no marker outside the kept structure, only allow-listed APPn, no COM, no `Exif\0\0`
 * anywhere before the first SOS, one SOF0 or SOF2 with 8-bit samples and 1 or 3 components, an
 * Adobe segment only with transform 1 and 3 components, and the SOF size equal to `target`.
 * Exported for its own tests; the app calls `stripAndVerifyJpeg`.
 */
export function verifyStrippedJpeg(bytes: Uint8Array, target: PixelSize): JpegCheckResult {
  const frame = strippedFrame(bytes);
  if (frame?.widthPx !== target.widthPx || frame.heightPx !== target.heightPx) {
    return refused('verification-failed');
  }
  const jpeg = { bytes, widthPx: frame.widthPx, heightPx: frame.heightPx } as VerifiedJpeg;
  return { ok: true, jpeg };
}

/**
 * Whether `bytes` pass the checks of `verifyStrippedJpeg` at any size: for a stored photo whose size
 * is not known, before a copy of it leaves the app (ADR-0060 §6). Gives no `VerifiedJpeg`.
 */
export function isStrippedJpeg(bytes: Uint8Array): boolean {
  return strippedFrame(bytes) !== null;
}

/** The frame header of `bytes` if they pass every check of the verify pass but the size, else null. */
function strippedFrame(bytes: Uint8Array): FrameHeader | null {
  const structure = readJpegSegments(bytes);
  if (structure === null) return null;
  const { segments } = structure;
  const endsWithEoi = structure.endOfImage === bytes.length;
  const firstScan = segments.find((segment) => segment.marker === Marker.SOS);
  const frame = singleAllowedFrame(segments);
  const valid =
    endsWithEoi &&
    frame !== null &&
    firstScan !== undefined &&
    segments.every((segment) => passesVerification(segment, frame)) &&
    !containsAscii(bytesBefore(bytes, firstScan), EXIF_IDENTIFIER);
  return valid ? frame : null;
}

/** What the strip pass does with one segment. */
type SegmentDecision = 'keep' | 'drop' | 'refuse';

/** The allow-list of the strip pass (ADR-0027 §3, "Keep", "Drop", "Refuse"). */
function decide(segment: JpegSegment, frame: FrameHeader): SegmentDecision {
  const { marker, payload } = segment;
  if (KEPT_STRUCTURE_MARKERS.has(marker)) return 'keep';
  if (marker === Marker.COM) return 'drop';
  if (!isApplicationMarker(marker)) return 'refuse';
  if (marker === Marker.APP0 && startsWithAscii(payload, JFIF_IDENTIFIER)) return 'keep';
  if (marker === Marker.APP2 && startsWithAscii(payload, ICC_IDENTIFIER)) return 'keep';
  if (marker === Marker.APP14 && startsWithAscii(payload, ADOBE_IDENTIFIER)) {
    // With one component the transform flag means nothing, so the segment is simply dropped.
    if (frame.components === GREYSCALE_COMPONENTS) return 'drop';
    return readAdobeTransform(payload) === ADOBE_TRANSFORM_YCBCR ? 'keep' : 'refuse';
  }
  return 'drop';
}

/** One check of the verify pass for one segment. */
function passesVerification(segment: JpegSegment, frame: FrameHeader): boolean {
  const { marker, payload } = segment;
  if (!isApplicationMarker(marker)) return KEPT_STRUCTURE_MARKERS.has(marker);
  if (marker === Marker.APP0) return startsWithAscii(payload, JFIF_IDENTIFIER);
  if (marker === Marker.APP2) return startsWithAscii(payload, ICC_IDENTIFIER);
  if (marker === Marker.APP14) {
    return (
      startsWithAscii(payload, ADOBE_IDENTIFIER) &&
      frame.components === COLOUR_COMPONENTS &&
      readAdobeTransform(payload) === ADOBE_TRANSFORM_YCBCR
    );
  }
  return false;
}

/**
 * The frame header if `segments` hold exactly one SOFn and it is an allowed one (SOF0 or SOF2,
 * 8-bit, 1 or 3 components, width and height above 0); otherwise null. Other SOF types count as
 * frames here, so a file with SOF0 and SOF1 is refused as well.
 */
function singleAllowedFrame(segments: readonly JpegSegment[]): FrameHeader | null {
  const [frame, ...otherFrames] = segments.filter((segment) => isFrameMarker(segment.marker));
  if (frame === undefined || otherFrames.length > 0 || !ALLOWED_FRAME_MARKERS.has(frame.marker)) {
    return null;
  }
  const header = readFrameHeader(frame.payload);
  if (header === null) return null;
  const allowed =
    header.precision === SAMPLE_PRECISION_BITS &&
    (header.components === GREYSCALE_COMPONENTS || header.components === COLOUR_COMPONENTS) &&
    header.widthPx > 0 &&
    header.heightPx > 0;
  return allowed ? header : null;
}

/** SOF0–SOF15 without DHT (`C4`), JPG (`C8`) and DAC (`CC`), which share the range. */
function isFrameMarker(marker: number): boolean {
  return (
    marker >= FIRST_FRAME_MARKER &&
    marker <= LAST_FRAME_MARKER &&
    marker !== Marker.DHT &&
    marker !== JPG_MARKER &&
    marker !== DAC_MARKER
  );
}

/**
 * Whether every APP1 Exif segment says the pixels are upright: no `Orientation` tag, or the
 * value 1. An unreadable IFD0 counts as not upright, so a library that stops rotating can never
 * store a sideways photo unnoticed.
 */
function orientationIsApplied(segments: readonly JpegSegment[]): boolean {
  return segments
    .filter(
      (segment) =>
        segment.marker === Marker.APP1 && startsWithAscii(segment.payload, EXIF_IDENTIFIER),
    )
    .every((segment) => {
      const orientation = readExifOrientation(segment.payload);
      return orientation === 'absent' || orientation === 1;
    });
}

/** The bytes from the start of `bytes` up to `firstScan`, a segment of `bytes`. */
function bytesBefore(bytes: Uint8Array, firstScan: JpegSegment): Uint8Array {
  return bytes.subarray(0, firstScan.bytes.byteOffset - bytes.byteOffset);
}

/**
 * Whether the ASCII `text` occurs anywhere in `bytes`. It compares in place: `bytes` can be almost a
 * whole crafted photo, so a view per position would be millions of objects (#576).
 */
function containsAscii(bytes: Uint8Array, text: string): boolean {
  for (let start = 0; start + text.length <= bytes.length; start += 1) {
    if (hasAsciiAt(bytes, start, text)) return true;
  }
  return false;
}

/** The segments' bytes, one after the other, in a new array. */
function concatenate(segments: readonly JpegSegment[]): Uint8Array {
  const total = segments.reduce((sum, segment) => sum + segment.bytes.length, 0);
  const result = new Uint8Array(total);
  let offset = 0;
  for (const segment of segments) {
    result.set(segment.bytes, offset);
    offset += segment.bytes.length;
  }
  return result;
}

/** A failed `JpegCheckResult` of `kind`. */
function refused(kind: JpegCheckFailureKind): JpegCheckResult {
  return { ok: false, kind };
}
