/**
 * Synthetic JPEG files built byte by byte for the photo pipeline's tests (ADR-0027 §8): no real
 * photo, no real location. The structure is real – markers, lengths, Exif with a GPS IFD and a
 * thumbnail – the pixel data is filler, since the strip-and-verify step never decodes it.
 */

/** Marker codes the builders use. */
export const M = {
  SOI: 0xd8,
  EOI: 0xd9,
  SOS: 0xda,
  SOF0: 0xc0,
  SOF1: 0xc1,
  SOF2: 0xc2,
  DHT: 0xc4,
  DQT: 0xdb,
  DRI: 0xdd,
  DNL: 0xdc,
  COM: 0xfe,
  APP0: 0xe0,
  APP1: 0xe1,
  APP2: 0xe2,
  APP3: 0xe3,
  APP13: 0xed,
  APP14: 0xee,
  APP15: 0xef,
} as const;

/** The ASCII bytes of `text`. */
export function ascii(text: string): number[] {
  return Array.from(text, (character) => character.charCodeAt(0));
}

/** A marker segment with its length field: `FF marker len payload`. */
export function segment(marker: number, payload: readonly number[]): number[] {
  const length = payload.length + 2;
  return [0xff, marker, length >> 8, length & 0xff, ...payload];
}

/** APP0 JFIF 1.01, no thumbnail. */
export function jfif(): number[] {
  return segment(M.APP0, [...ascii('JFIF\0'), 1, 1, 0, 0, 1, 0, 1, 0, 0]);
}

/** APP0 JFXX (a JFIF extension with a thumbnail): dropped. */
export function jfxx(): number[] {
  return segment(M.APP0, [...ascii('JFXX\0'), 0x10, 0xff, 0xd8, 0xff, 0xd9]);
}

/** Options of `exif`. */
export interface ExifOptions {
  readonly byteOrder?: 'II' | 'MM';
  /** The `Orientation` value; omitted if undefined. */
  readonly orientation?: number;
  /** Adds a GPS IFD with a synthetic latitude and longitude. */
  readonly gps?: boolean;
  /** Adds IFD1 with an embedded JPEG thumbnail (its own SOI and EOI inside the segment). */
  readonly thumbnail?: boolean;
  /** Makes IFD0 unreadable: its offset points past the end. */
  readonly brokenIfd0?: boolean;
  /** Writes `Orientation` with type LONG instead of SHORT. */
  readonly orientationAsLong?: boolean;
}

/** A TIFF IFD entry. */
interface IfdEntry {
  readonly tag: number;
  readonly type: number;
  readonly count: number;
  /** Either the value bytes (≤ 4, left-aligned) or an offset. */
  readonly value: number;
  readonly valueIsShort?: boolean;
}

const SHORT = 3;
const LONG = 4;
const RATIONAL = 5;
const ASCII_TYPE = 2;

/** Writes TIFF data in one byte order. */
class TiffWriter {
  readonly bytes: number[] = [];
  constructor(private readonly littleEndian: boolean) {}

  u16(value: number): void {
    const pair = [(value >> 8) & 0xff, value & 0xff];
    this.bytes.push(...(this.littleEndian ? pair.reverse() : pair));
  }

  u32(value: number): void {
    const quad = [(value >>> 24) & 0xff, (value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
    this.bytes.push(...(this.littleEndian ? quad.reverse() : quad));
  }

  ifd(entries: readonly IfdEntry[], next: number): void {
    this.u16(entries.length);
    for (const entry of entries) {
      this.u16(entry.tag);
      this.u16(entry.type);
      this.u32(entry.count);
      if (entry.valueIsShort === true) {
        this.u16(entry.value);
        this.u16(0);
      } else {
        this.u32(entry.value);
      }
    }
    this.u32(next);
  }

  raw(values: readonly number[]): void {
    this.bytes.push(...values);
  }
}

/** Size of an IFD with `count` entries: count, entries, next offset. */
function ifdSize(count: number): number {
  return 2 + count * 12 + 4;
}

/** A small embedded JPEG, as Exif thumbnails are: SOI, a COM, EOI. */
const THUMBNAIL = [0xff, 0xd8, ...segment(M.COM, ascii('thumb')), 0xff, 0xd9];

/**
 * APP1 Exif with IFD0 (`Orientation`, a GPS pointer), an optional GPS IFD with synthetic
 * coordinates (51° 10' N, 10° 27' E – no real place of anyone) and an optional IFD1 thumbnail.
 */
export function exif(options: ExifOptions = {}): number[] {
  const littleEndian = (options.byteOrder ?? 'II') === 'II';
  const writer = new TiffWriter(littleEndian);
  writer.raw(ascii(littleEndian ? 'II' : 'MM'));
  writer.u16(42);
  writer.u32(options.brokenIfd0 === true ? 0xffff : 8);

  const ifd0Entries: IfdEntry[] = [];
  if (options.orientation !== undefined) {
    ifd0Entries.push(
      options.orientationAsLong === true
        ? { tag: 0x0112, type: LONG, count: 1, value: options.orientation }
        : { tag: 0x0112, type: SHORT, count: 1, value: options.orientation, valueIsShort: true },
    );
  }
  const gpsEntryCount = 4;
  const ifd0Count = ifd0Entries.length + (options.gps === true ? 1 : 0);
  const gpsOffset = 8 + ifdSize(ifd0Count);
  if (options.gps === true) {
    ifd0Entries.push({ tag: 0x8825, type: LONG, count: 1, value: gpsOffset });
  }
  const gpsSize = options.gps === true ? ifdSize(gpsEntryCount) + 2 * 3 * 8 : 0;
  const ifd1Offset = options.thumbnail === true ? gpsOffset + gpsSize : 0;
  writer.ifd(ifd0Entries, ifd1Offset);

  if (options.gps === true) {
    const latitudeOffset = gpsOffset + ifdSize(gpsEntryCount);
    writer.ifd(
      [
        { tag: 0x0001, type: ASCII_TYPE, count: 2, value: 0x4e000000 },
        { tag: 0x0002, type: RATIONAL, count: 3, value: latitudeOffset },
        { tag: 0x0003, type: ASCII_TYPE, count: 2, value: 0x45000000 },
        { tag: 0x0004, type: RATIONAL, count: 3, value: latitudeOffset + 24 },
      ],
      0,
    );
    for (const [numerator] of [[51], [10], [0], [10], [27], [0]]) {
      writer.u32(numerator ?? 0);
      writer.u32(1);
    }
  }
  if (options.thumbnail === true) {
    const thumbnailOffset = ifd1Offset + ifdSize(2);
    writer.ifd(
      [
        { tag: 0x0201, type: LONG, count: 1, value: thumbnailOffset },
        { tag: 0x0202, type: LONG, count: 1, value: THUMBNAIL.length },
      ],
      0,
    );
    writer.raw(THUMBNAIL);
  }
  return segment(M.APP1, [...ascii('Exif\0\0'), ...writer.bytes]);
}

/** APP1 XMP with a synthetic GPS property. */
export function xmp(): number[] {
  return segment(M.APP1, [
    ...ascii('http://ns.adobe.com/xap/1.0/\0'),
    ...ascii('<x:xmpmeta><exif:GPSLatitude>51,10N</exif:GPSLatitude></x:xmpmeta>'),
  ]);
}

/** APP2 ICC profile (a fake profile body). */
export function icc(): number[] {
  return segment(M.APP2, [...ascii('ICC_PROFILE\0'), 1, 1, ...ascii('fake-display-p3')]);
}

/** APP2 MPF, the Multi-Picture Format index of appended images. */
export function mpf(): number[] {
  return segment(M.APP2, [...ascii('MPF\0'), ...ascii('MM'), 0, 42, 0, 0, 0, 8]);
}

/** APP14 Adobe with `transform` (0 unknown/RGB, 1 YCbCr, 2 YCCK). */
export function adobe(transform: number): number[] {
  return segment(M.APP14, [...ascii('Adobe'), 0, 100, 0, 0, 0, 0, transform]);
}

/** A comment. */
export function comment(text = 'synthetic'): number[] {
  return segment(M.COM, ascii(text));
}

/** Options of `frame`. */
export interface FrameOptions {
  readonly marker?: number;
  readonly width: number;
  readonly height: number;
  readonly precision?: number;
  readonly components?: number;
}

/** A SOFn frame header. */
export function frame(options: FrameOptions): number[] {
  const components = options.components ?? 3;
  const entries: number[] = [];
  for (let id = 1; id <= components; id += 1) entries.push(id, id === 1 ? 0x22 : 0x11, 0);
  return segment(options.marker ?? M.SOF0, [
    options.precision ?? 8,
    options.height >> 8,
    options.height & 0xff,
    options.width >> 8,
    options.width & 0xff,
    components,
    ...entries,
  ]);
}

/** A quantisation table (64 ones). */
export function dqt(): number[] {
  return segment(M.DQT, [0, ...new Array<number>(64).fill(1)]);
}

/** A tiny Huffman table. */
export function dht(): number[] {
  return segment(M.DHT, [0, 1, ...new Array<number>(15).fill(0), 0]);
}

/** A restart interval of 1 MCU. */
export function dri(): number[] {
  return segment(M.DRI, [0, 1]);
}

/**
 * Scan data with what a real one contains: a stuffed `FF00`, restart markers `FFD0` and `FFD7`,
 * and plain bytes.
 */
export const SCAN_DATA = [0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56, 0xff, 0xd7, 0x78];

/** SOS for `components` components, followed by `SCAN_DATA`. */
export function scan(components = 3): number[] {
  const entries: number[] = [];
  for (let id = 1; id <= components; id += 1) entries.push(id, 0);
  return [...segment(M.SOS, [components, ...entries, 0, 63, 0]), ...SCAN_DATA];
}

/** Options of `syntheticJpeg`. */
export interface JpegOptions {
  readonly width: number;
  readonly height: number;
  readonly components?: number;
  /** Segments between SOI and the tables (APPn, COM …). */
  readonly metadata?: readonly (readonly number[])[];
  /** Replaces the default SOF0 frame. */
  readonly frameSegment?: readonly number[];
  /** Bytes after EOI (an MPF or Ultra HDR secondary image). */
  readonly trailing?: readonly number[];
}

/** SOI, metadata, DQT, SOF, DHT, DRI, SOS with data, EOI, trailing bytes. */
export function syntheticJpeg(options: JpegOptions): Uint8Array {
  const components = options.components ?? 3;
  const frameSegment =
    options.frameSegment ?? frame({ width: options.width, height: options.height, components });
  return Uint8Array.from([
    0xff,
    M.SOI,
    ...(options.metadata ?? []).flat(),
    ...dqt(),
    ...frameSegment,
    ...dht(),
    ...dri(),
    ...scan(components),
    0xff,
    M.EOI,
    ...(options.trailing ?? []),
  ]);
}

/** A secondary image as MPF and Ultra HDR append it after the first EOI, with its own Exif. */
export function secondaryImage(): number[] {
  return [0xff, M.SOI, ...exif({ gps: true }), 0xff, M.EOI];
}

/** Whether the ASCII `text` occurs in `bytes`. */
export function containsAscii(bytes: Uint8Array, text: string): boolean {
  return containsBytes(bytes, ascii(text));
}

/** Whether `needle` occurs in `bytes` as a contiguous run. */
export function containsBytes(bytes: Uint8Array, needle: readonly number[]): boolean {
  outer: for (let start = 0; start + needle.length <= bytes.length; start += 1) {
    for (let index = 0; index < needle.length; index += 1) {
      if (bytes[start + index] !== needle[index]) continue outer;
    }
    return true;
  }
  return false;
}
