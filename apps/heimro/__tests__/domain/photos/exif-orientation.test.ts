import { describe, expect, it } from '@jest/globals';

import { readExifOrientation } from '../../../domain/photos/exif-orientation';
import { ascii, exif } from '../../../test-support/synthetic-jpeg';

/** The APP1 payload of an `exif()` segment: without `FF E1` and the length field. */
function payloadOf(segmentBytes: number[]): Uint8Array {
  return Uint8Array.from(segmentBytes.slice(4));
}

/** An Exif payload with the given TIFF bytes. */
function tiff(bytes: number[]): Uint8Array {
  return Uint8Array.from([...ascii('Exif\0\0'), ...bytes]);
}

describe('readExifOrientation', () => {
  it.each(['II', 'MM'] as const)('reads the value in both byte orders (%s)', (byteOrder) => {
    for (const orientation of [1, 3, 6, 8]) {
      expect(readExifOrientation(payloadOf(exif({ byteOrder, orientation, gps: true })))).toBe(
        orientation,
      );
    }
  });

  it('says absent when IFD0 has no Orientation tag', () => {
    expect(readExifOrientation(payloadOf(exif({ gps: true, thumbnail: true })))).toBe('absent');
  });

  it('is unreadable for an IFD0 offset past the end', () => {
    expect(readExifOrientation(payloadOf(exif({ brokenIfd0: true })))).toBe('unreadable');
  });

  it('is unreadable for an Orientation of another type than one SHORT', () => {
    expect(readExifOrientation(payloadOf(exif({ orientation: 1, orientationAsLong: true })))).toBe(
      'unreadable',
    );
  });

  it.each<[string, Uint8Array]>([
    ['no Exif identifier', Uint8Array.from(ascii('XMP\0\0\0II'))],
    ['a TIFF header too short', tiff([0x49, 0x49, 42, 0])],
    ['an unknown byte order', tiff([0x49, 0x4d, 42, 0, 8, 0, 0, 0])],
    ['a wrong magic number', tiff([0x49, 0x49, 43, 0, 8, 0, 0, 0])],
    ['entries past the end', tiff([0x49, 0x49, 42, 0, 8, 0, 0, 0, 5, 0])],
  ])('is unreadable for %s', (_name, payload) => {
    expect(readExifOrientation(payload)).toBe('unreadable');
  });
});
