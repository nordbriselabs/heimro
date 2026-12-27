import { afterEach, describe, expect, it, jest } from '@jest/globals';

import { MAX_JPEG_SEGMENTS, readJpegSegments } from '../../../domain/photos/jpeg-structure';
import { M, segment } from '../../../test-support/synthetic-jpeg';

// Synthetic bytes only (ADR-0027 §8).

/** SOI, `emptySegments` DHT segments without a payload (4 bytes each), EOI. */
function jpegOfEmptySegments(emptySegments: number): Uint8Array {
  const empty = segment(M.DHT, []);
  const bytes = new Uint8Array(2 + emptySegments * empty.length + 2);
  bytes.set([0xff, M.SOI]);
  for (let index = 0; index < emptySegments; index += 1) bytes.set(empty, 2 + index * empty.length);
  bytes.set([0xff, M.EOI], bytes.length - 2);
  return bytes;
}

afterEach(() => {
  jest.restoreAllMocks();
});

describe('readJpegSegments – the segment limit', () => {
  it('reads a file with exactly the limit, SOI and EOI included', () => {
    const input = jpegOfEmptySegments(MAX_JPEG_SEGMENTS - 2);

    const structure = readJpegSegments(input);

    expect(structure?.segments).toHaveLength(MAX_JPEG_SEGMENTS);
    expect(structure?.endOfImage).toBe(input.length);
  });

  it('gives null for one segment more', () => {
    expect(readJpegSegments(jpegOfEmptySegments(MAX_JPEG_SEGMENTS - 1))).toBeNull();
  });

  it('stops at the limit instead of reading a million empty segments', () => {
    const input = jpegOfEmptySegments(1_000_000);
    const subarray = jest.spyOn(input, 'subarray');

    expect(readJpegSegments(input)).toBeNull();

    // Two views per segment: the whole segment and its payload.
    expect(subarray.mock.calls.length).toBeLessThanOrEqual(2 * MAX_JPEG_SEGMENTS);
  });
});
