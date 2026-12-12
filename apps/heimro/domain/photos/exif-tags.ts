/**
 * The allow-list over the EXIF object of `expo-camera` and `expo-image-picker` (ADR-0027 §1):
 * only `DateTimeOriginal`, `OffsetTimeOriginal` and `Orientation` are ever read from it. The
 * object itself – with GPS and everything else – is never stored, logged or passed on.
 */

/** The three EXIF tags the app reads; each undefined if missing or of an unexpected type. */
export interface AllowedExifTags {
  /** `YYYY:MM:DD HH:MM:SS` as reported, possibly with trailing NUL or spaces. */
  readonly dateTimeOriginal: string | undefined;
  /** `±HH:MM` as reported, possibly with trailing NUL or spaces. */
  readonly offsetTimeOriginal: string | undefined;
  /** The orientation value as an integer. */
  readonly orientation: number | undefined;
}

/** Reads the three allowed tags from `exif`, the library's object (or null/undefined). */
export function readAllowedExifTags(exif: unknown): AllowedExifTags {
  if (typeof exif !== 'object' || exif === null) {
    return { dateTimeOriginal: undefined, offsetTimeOriginal: undefined, orientation: undefined };
  }
  return {
    dateTimeOriginal: stringTag(exif, 'DateTimeOriginal'),
    offsetTimeOriginal: stringTag(exif, 'OffsetTimeOriginal'),
    orientation: integerTag(exif, 'Orientation'),
  };
}

/** An own string property of `exif`, or undefined. */
function stringTag(exif: object, name: string): string | undefined {
  const value: unknown = Object.getOwnPropertyDescriptor(exif, name)?.value;
  return typeof value === 'string' ? value : undefined;
}

/** Digits only: Android's ExifInterface reports numbers as strings. */
const DIGITS = /^\d+$/;

/** An own property of `exif` that is an integer or a string of digits, or undefined. */
function integerTag(exif: object, name: string): number | undefined {
  const value: unknown = Object.getOwnPropertyDescriptor(exif, name)?.value;
  if (typeof value === 'number') return Number.isInteger(value) ? value : undefined;
  if (typeof value === 'string' && DIGITS.test(value)) return Number(value);
  return undefined;
}
