import { describe, expect, it } from '@jest/globals';

import { readAllowedExifTags } from '../../../domain/photos/exif-tags';

const NONE = { dateTimeOriginal: undefined, offsetTimeOriginal: undefined, orientation: undefined };

describe('readAllowedExifTags', () => {
  it('reads only the three allowed tags and nothing of GPS', () => {
    const tags = readAllowedExifTags({
      DateTimeOriginal: '2026:05:01 14:30:00',
      OffsetTimeOriginal: '+02:00',
      Orientation: 6,
      GPSLatitude: 51.1,
      GPSLongitude: 10.45,
      Make: 'Synthetic',
    });

    expect(tags).toEqual({
      dateTimeOriginal: '2026:05:01 14:30:00',
      offsetTimeOriginal: '+02:00',
      orientation: 6,
    });
    expect(Object.keys(tags)).toEqual(['dateTimeOriginal', 'offsetTimeOriginal', 'orientation']);
  });

  it('reads an Orientation that Android reports as a string of digits', () => {
    expect(readAllowedExifTags({ Orientation: '8' }).orientation).toBe(8);
  });

  it.each([1.5, '6a', '', null, true])('ignores an Orientation of %p', (orientation) => {
    expect(readAllowedExifTags({ Orientation: orientation }).orientation).toBeUndefined();
  });

  it('ignores dates that are not strings', () => {
    expect(readAllowedExifTags({ DateTimeOriginal: 20260501, OffsetTimeOriginal: 2 })).toEqual(
      NONE,
    );
  });

  it('ignores inherited properties', () => {
    const inherited: unknown = Object.create({ Orientation: 6, DateTimeOriginal: 'x' });

    expect(readAllowedExifTags(inherited)).toEqual(NONE);
  });

  it.each([undefined, null, 'exif', 42])('gives no tags for %p', (exif) => {
    expect(readAllowedExifTags(exif)).toEqual(NONE);
  });
});
