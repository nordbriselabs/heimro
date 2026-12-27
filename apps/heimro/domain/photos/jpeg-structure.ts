/**
 * The marker structure of a JPEG file (ITU-T T.81, annex B), read without decoding any pixels.
 * The strip-and-verify step of ADR-0027 §3 builds on it; it has no Expo import, so it runs in
 * unit tests on synthetic bytes exactly as on the device.
 */

/** JPEG marker codes this step names (the byte after `FF`). */
export const Marker = {
  /** Start of image. */
  SOI: 0xd8,
  /** End of image. */
  EOI: 0xd9,
  /** Start of scan: a header, then the entropy-coded data. */
  SOS: 0xda,
  /** Baseline DCT frame. */
  SOF0: 0xc0,
  /** Progressive DCT frame. */
  SOF2: 0xc2,
  /** Huffman tables. */
  DHT: 0xc4,
  /** Quantisation tables. */
  DQT: 0xdb,
  /** Restart interval. */
  DRI: 0xdd,
  /** Comment. */
  COM: 0xfe,
  /** JFIF header. */
  APP0: 0xe0,
  /** Exif or XMP. */
  APP1: 0xe1,
  /** ICC profile, MPF or FlashPix. */
  APP2: 0xe2,
  /** Adobe colour transform. */
  APP14: 0xee,
} as const;

/** The byte that starts every marker. */
const MARKER_PREFIX = 0xff;
/** `FF00` inside entropy-coded data: a stuffed `FF` data byte, not a marker. */
const STUFFED_ZERO = 0x00;
/** `TEM`, a marker for arithmetic-coding tests that stands alone. */
const TEM = 0x01;
/** Restart markers `RST0`–`RST7`: they belong to the entropy-coded data of a scan. */
const FIRST_RESTART = 0xd0;
const LAST_RESTART = 0xd7;
/** What `byteAt` returns past the end: no byte value, so it never equals a marker byte. */
const NO_BYTE = -1;

/** The byte at `index`, or `NO_BYTE` past either end. */
function byteAt(bytes: Uint8Array, index: number): number {
  return bytes[index] ?? NO_BYTE;
}

/** The big-endian 16-bit value at `index` (JPEG lengths and sizes); call it within bounds. */
function uint16At(bytes: Uint8Array, index: number): number {
  return (byteAt(bytes, index) << 8) | byteAt(bytes, index + 1);
}

/** Bytes of the marker itself (`FF xx`) and of the length field after it. */
const MARKER_BYTES = 2;
const LENGTH_BYTES = 2;

/**
 * One segment of a JPEG, as a view into the source bytes: the marker `FF xx` (without fill bytes
 * before it) and everything that belongs to it – the length field and payload, and for SOS also
 * the entropy-coded data up to the next marker.
 */
export interface JpegSegment {
  /** The marker code, the byte after `FF`. */
  readonly marker: number;
  /** The whole segment, starting with `FF xx`. */
  readonly bytes: Uint8Array;
  /** The payload after the length field (for SOS: the scan header only), empty for SOI and EOI. */
  readonly payload: Uint8Array;
}

/** The segments of a JPEG up to its first EOI. */
export interface JpegStructure {
  readonly segments: readonly JpegSegment[];
  /** The position right after the first EOI; less than the length if bytes follow it. */
  readonly endOfImage: number;
}

/**
 * The most segments of a JPEG that is read, SOI and EOI included. A crafted file from a restored
 * backup may consist of millions of empty 4-byte segments, and each one read costs memory (#576).
 *
 * Real photos stay far below: a usual progressive one has about 10 scans, each with a few tables.
 * Even 500 scans with 4 Huffman tables each and the 255 segments an ICC profile can have are
 * about 2,800.
 */
export const MAX_JPEG_SEGMENTS = 4096;

/**
 * Reads the segments of `bytes` from SOI up to and including the first EOI. Everything after the
 * first EOI is ignored (ADR-0027 §3: secondary images of MPF and Ultra HDR). Fill bytes `FF`
 * before a marker are skipped (T.81 B.1.1.2) and are not part of any segment.
 *
 * Returns null for anything that is not such a structure: no SOI at the start, a byte between
 * segments that is no marker, a length field that is too small or reaches past the end, a lone
 * restart, SOI or `FF00` outside a scan, or no EOI before the end. Also null for more than
 * `MAX_JPEG_SEGMENTS` segments; it stops reading there.
 */
export function readJpegSegments(bytes: Uint8Array): JpegStructure | null {
  if (
    bytes.length < MARKER_BYTES ||
    byteAt(bytes, 0) !== MARKER_PREFIX ||
    byteAt(bytes, 1) !== Marker.SOI
  ) {
    return null;
  }
  const segments: JpegSegment[] = [
    { marker: Marker.SOI, bytes: bytes.subarray(0, MARKER_BYTES), payload: new Uint8Array(0) },
  ];
  let position = MARKER_BYTES;
  while (segments.length < MAX_JPEG_SEGMENTS) {
    const segment = readSegmentAt(bytes, position);
    if (segment === null) return null;
    segments.push(segment.segment);
    if (segment.segment.marker === Marker.EOI) return { segments, endOfImage: segment.next };
    position = segment.next;
  }
  return null;
}

/** A segment and the position right after it. */
interface ReadSegment {
  readonly segment: JpegSegment;
  readonly next: number;
}

/** Reads the segment whose marker (possibly after fill bytes) starts at `position`. */
function readSegmentAt(bytes: Uint8Array, position: number): ReadSegment | null {
  if (byteAt(bytes, position) !== MARKER_PREFIX) return null;
  let markerIndex = position + 1;
  while (byteAt(bytes, markerIndex) === MARKER_PREFIX) markerIndex += 1;
  if (markerIndex >= bytes.length) return null;
  const marker = byteAt(bytes, markerIndex);
  const start = markerIndex - 1;
  if (marker === Marker.EOI) {
    const end = start + MARKER_BYTES;
    return {
      segment: { marker, bytes: bytes.subarray(start, end), payload: new Uint8Array(0) },
      next: end,
    };
  }
  if (!hasLengthField(marker)) return null;
  const lengthIndex = markerIndex + 1;
  if (lengthIndex + LENGTH_BYTES > bytes.length) return null;
  const length = uint16At(bytes, lengthIndex);
  const headerEnd = lengthIndex + length;
  if (length < LENGTH_BYTES || headerEnd > bytes.length) return null;
  const payload = bytes.subarray(lengthIndex + LENGTH_BYTES, headerEnd);
  const end = marker === Marker.SOS ? endOfScanData(bytes, headerEnd) : headerEnd;
  if (end === null) return null;
  return { segment: { marker, bytes: bytes.subarray(start, end), payload }, next: end };
}

/**
 * Whether a marker outside a scan is followed by a length field. SOI, a restart, `TEM` (`01`) and
 * `FF00` stand alone and have no place between segments.
 */
function hasLengthField(marker: number): boolean {
  const standsAlone =
    marker === Marker.SOI ||
    marker === STUFFED_ZERO ||
    marker === TEM ||
    (marker >= FIRST_RESTART && marker <= LAST_RESTART);
  return !standsAlone;
}

/**
 * The position of the first marker after the entropy-coded data that starts at `start`: `FF00`
 * and `RST0`–`RST7` belong to the data. Null if the data runs to the end without a marker.
 */
function endOfScanData(bytes: Uint8Array, start: number): number | null {
  let index = start;
  while (index < bytes.length) {
    if (byteAt(bytes, index) !== MARKER_PREFIX) {
      index += 1;
      continue;
    }
    if (index + 1 >= bytes.length) return null;
    const next = byteAt(bytes, index + 1);
    const belongsToData = next === STUFFED_ZERO || (next >= FIRST_RESTART && next <= LAST_RESTART);
    if (!belongsToData) return index;
    index += MARKER_BYTES;
  }
  return null;
}

/** APP15, the last application marker. */
const LAST_APPLICATION_MARKER = 0xef;

/** Whether `marker` is one of the application markers APP0–APP15. */
export function isApplicationMarker(marker: number): boolean {
  return marker >= Marker.APP0 && marker <= LAST_APPLICATION_MARKER;
}

/** Whether `payload` starts with the ASCII `identifier` (e.g. `JFIF\0`). */
export function startsWithAscii(payload: Uint8Array, identifier: string): boolean {
  return hasAsciiAt(payload, 0, identifier);
}

/** Whether the ASCII `text` stands in `bytes` from `start` on; false if it would reach past the end. */
export function hasAsciiAt(bytes: Uint8Array, start: number, text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    if (byteAt(bytes, start + index) !== text.charCodeAt(index)) return false;
  }
  return true;
}

/** The frame header of a SOF0 or SOF2 segment. */
export interface FrameHeader {
  /** Bits per sample. */
  readonly precision: number;
  readonly widthPx: number;
  readonly heightPx: number;
  /** Number of colour components (1 greyscale, 3 YCbCr). */
  readonly components: number;
}

/** Fixed bytes of a frame header before the component entries (T.81 B.2.2). */
const FRAME_HEADER_BYTES = 6;
/** Bytes per component entry in a frame header. */
const FRAME_COMPONENT_BYTES = 3;

/** Reads a SOF payload; null if its length does not match its component count. */
export function readFrameHeader(payload: Uint8Array): FrameHeader | null {
  if (payload.length < FRAME_HEADER_BYTES) return null;
  const components = byteAt(payload, 5);
  if (payload.length !== FRAME_HEADER_BYTES + components * FRAME_COMPONENT_BYTES) return null;
  return {
    precision: byteAt(payload, 0),
    heightPx: uint16At(payload, 1),
    widthPx: uint16At(payload, 3),
    components,
  };
}

/** The identifier of an APP14 Adobe segment. */
export const ADOBE_IDENTIFIER = 'Adobe';
/** Offset of the transform flag in an APP14 Adobe payload: identifier, version, two flag words. */
const ADOBE_TRANSFORM_OFFSET = 11;

/** The colour transform flag of an APP14 Adobe payload, or null if the payload is too short. */
export function readAdobeTransform(payload: Uint8Array): number | null {
  return payload.length > ADOBE_TRANSFORM_OFFSET ? byteAt(payload, ADOBE_TRANSFORM_OFFSET) : null;
}
