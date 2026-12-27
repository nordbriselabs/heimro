import { afterEach, describe, expect, it, jest } from '@jest/globals';

import { MAX_JPEG_SEGMENTS } from '../../../domain/photos/jpeg-structure';
import {
  isStrippedJpeg,
  stripAndVerifyJpeg,
  verifyStrippedJpeg,
  type JpegCheckResult,
} from '../../../domain/photos/verified-jpeg';
import {
  adobe,
  ascii,
  comment,
  containsAscii,
  containsBytes,
  dht,
  dqt,
  dri,
  exif,
  frame,
  icc,
  jfif,
  jfxx,
  M,
  mpf,
  scan,
  SCAN_DATA,
  secondaryImage,
  segment,
  syntheticJpeg,
  xmp,
} from '../../../test-support/synthetic-jpeg';

// Synthetic JPEGs only (ADR-0027 §8): no real photo, no real location. No mock of any byte step.

const SIZE = { widthPx: 3000, heightPx: 2250 };

/** The JPEG bytes of a passed result; fails the test otherwise. */
function passedBytes(result: JpegCheckResult): Uint8Array {
  if (!result.ok) throw new Error(`expected a VerifiedJpeg, got ${result.kind}`);
  return result.jpeg.bytes;
}

/** The kind of a failed result; fails the test otherwise. */
function failureKind(result: JpegCheckResult): string {
  if (result.ok) throw new Error('expected a refusal');
  return result.kind;
}

describe('stripAndVerifyJpeg – stripping', () => {
  it('drops Exif with GPS and thumbnail, XMP, MPF, COM, JFXX and other APPn', () => {
    const input = syntheticJpeg({
      width: 3000,
      height: 2250,
      metadata: [
        jfif(),
        jfxx(),
        exif({ gps: true, thumbnail: true }),
        xmp(),
        icc(),
        mpf(),
        segment(M.APP3, [1, 2, 3]),
        segment(M.APP13, ascii('Photoshop 3.0\0')),
        segment(M.APP15, [9]),
        comment(),
      ],
    });

    const output = passedBytes(stripAndVerifyJpeg(input, SIZE));

    for (const gone of ['Exif', 'http://ns.adobe.com/xap', 'GPSLatitude', 'MPF', 'JFXX', 'thumb']) {
      expect(containsAscii(output, gone)).toBe(false);
    }
    expect(containsAscii(output, 'synthetic')).toBe(false);
    expect(containsAscii(output, 'Photoshop')).toBe(false);
  });

  it('keeps JFIF, ICC, tables, frame and scan data byte-identical and in order', () => {
    const metadata = [jfif(), exif({ gps: true }), icc()];
    const input = syntheticJpeg({ width: 3000, height: 2250, metadata });

    const output = passedBytes(stripAndVerifyJpeg(input, SIZE));

    expect(Array.from(output)).toEqual([
      0xff,
      M.SOI,
      ...jfif(),
      ...icc(),
      ...dqt(),
      ...frame({ width: 3000, height: 2250 }),
      ...dht(),
      ...dri(),
      ...scan(),
      0xff,
      M.EOI,
    ]);
    expect(containsBytes(output, SCAN_DATA)).toBe(true);
  });

  it('skips fill bytes before markers and does not copy them', () => {
    const input = Uint8Array.from([
      0xff,
      M.SOI,
      0xff,
      0xff,
      ...jfif(),
      0xff,
      ...dqt(),
      ...frame({ width: 10, height: 10 }),
      ...dht(),
      ...scan(),
      0xff,
      0xff,
      M.EOI,
    ]);

    const output = passedBytes(stripAndVerifyJpeg(input, { widthPx: 10, heightPx: 10 }));

    expect(containsBytes(output, [0xff, 0xff])).toBe(false);
    expect(output.length).toBe(input.length - 4);
  });

  it('drops a secondary image with its own Exif after the first EOI', () => {
    const input = syntheticJpeg({ width: 3000, height: 2250, trailing: secondaryImage() });

    const output = passedBytes(stripAndVerifyJpeg(input, SIZE));

    expect(containsAscii(output, 'Exif')).toBe(false);
    expect(Array.from(output.subarray(-2))).toEqual([0xff, M.EOI]);
  });

  it('keeps an APP14 Adobe with transform 1 and 3 components', () => {
    const input = syntheticJpeg({ width: 3000, height: 2250, metadata: [adobe(1)] });

    expect(containsAscii(passedBytes(stripAndVerifyJpeg(input, SIZE)), 'Adobe')).toBe(true);
  });

  it('drops an APP14 Adobe in a greyscale image, whatever its transform', () => {
    const input = syntheticJpeg({ width: 3000, height: 2250, components: 1, metadata: [adobe(2)] });

    expect(containsAscii(passedBytes(stripAndVerifyJpeg(input, SIZE)), 'Adobe')).toBe(false);
  });

  it('accepts a progressive frame (SOF2) and returns the SOF size', () => {
    const input = syntheticJpeg({
      width: 3000,
      height: 2250,
      frameSegment: frame({ marker: M.SOF2, width: 3000, height: 2250 }),
    });

    const result = stripAndVerifyJpeg(input, SIZE);

    expect(result.ok && [result.jpeg.widthPx, result.jpeg.heightPx]).toEqual([3000, 2250]);
  });
});

describe('stripAndVerifyJpeg – orientation guard', () => {
  it.each(['II', 'MM'] as const)('passes Orientation 1 and an Exif without one (%s)', (order) => {
    for (const metadata of [
      exif({ byteOrder: order, orientation: 1 }),
      exif({ byteOrder: order }),
    ]) {
      const input = syntheticJpeg({ width: 3000, height: 2250, metadata: [metadata] });
      expect(stripAndVerifyJpeg(input, SIZE).ok).toBe(true);
    }
  });

  it.each(['II', 'MM'] as const)('refuses Orientation 6 (%s)', (order) => {
    const input = syntheticJpeg({
      width: 3000,
      height: 2250,
      metadata: [exif({ byteOrder: order, orientation: 6, gps: true })],
    });

    expect(failureKind(stripAndVerifyJpeg(input, SIZE))).toBe('orientation-not-applied');
  });

  it.each(['II', 'MM'] as const)('refuses an unreadable IFD0 (%s)', (order) => {
    const input = syntheticJpeg({
      width: 3000,
      height: 2250,
      metadata: [exif({ byteOrder: order, brokenIfd0: true })],
    });

    expect(failureKind(stripAndVerifyJpeg(input, SIZE))).toBe('orientation-not-applied');
  });
});

describe('stripAndVerifyJpeg – refused structures', () => {
  const base = { width: 3000, height: 2250 };
  const cases: [string, Uint8Array][] = [
    ['no SOI', Uint8Array.from([0x00, ...syntheticJpeg(base)])],
    [
      'SOF1 (extended sequential)',
      syntheticJpeg({ ...base, frameSegment: frame({ ...base, marker: M.SOF1 }) }),
    ],
    [
      '12-bit precision',
      syntheticJpeg({ ...base, frameSegment: frame({ ...base, precision: 12 }) }),
    ],
    ['2 components', syntheticJpeg({ ...base, components: 2 })],
    ['4 components', syntheticJpeg({ ...base, components: 4 })],
    ['APP14 Adobe transform 0', syntheticJpeg({ ...base, metadata: [adobe(0)] })],
    ['APP14 Adobe transform 2', syntheticJpeg({ ...base, metadata: [adobe(2)] })],
    [
      'an APP14 Adobe too short for its transform flag',
      syntheticJpeg({ ...base, metadata: [segment(M.APP14, [...ascii('Adobe'), 0, 100])] }),
    ],
    ['zero width', syntheticJpeg({ ...base, width: 0 })],
    ['zero height', syntheticJpeg({ ...base, height: 0 })],
    ['a DNL marker', syntheticJpeg({ ...base, metadata: [segment(M.DNL, [0, 8])] })],
    ['two frames', syntheticJpeg({ ...base, metadata: [frame({ ...base, marker: M.SOF2 })] })],
    ['no frame', Uint8Array.from([0xff, M.SOI, ...dqt(), ...dht(), ...scan(), 0xff, M.EOI])],
    ['no scan', Uint8Array.from([0xff, M.SOI, ...dqt(), ...frame(base), ...dht(), 0xff, M.EOI])],
    ['no EOI', syntheticJpeg(base).subarray(0, -2)],
    ['a segment length beyond the end', Uint8Array.from([0xff, M.SOI, 0xff, M.APP0, 0x40, 0])],
    ['a length below 2', Uint8Array.from([0xff, M.SOI, 0xff, M.APP0, 0, 1, 0xff, M.EOI])],
    ['a length field cut off', Uint8Array.from([0xff, M.SOI, 0xff, M.APP0, 0])],
    ['only fill bytes at the end', Uint8Array.from([0xff, M.SOI, 0xff, 0xff])],
    ['a byte between segments', Uint8Array.from([0xff, M.SOI, 0x00, 0xff, M.EOI])],
    ['a lone restart marker', Uint8Array.from([0xff, M.SOI, 0xff, 0xd0, 0xff, M.EOI])],
    ['a second SOI', Uint8Array.from([0xff, M.SOI, 0xff, M.SOI, 0xff, M.EOI])],
    ['FF00 between segments', Uint8Array.from([0xff, M.SOI, 0xff, 0x00, 0xff, M.EOI])],
    ['TEM between segments', Uint8Array.from([0xff, M.SOI, 0xff, 0x01, 0xff, M.EOI])],
    [
      'scan data that runs to the end',
      Uint8Array.from([0xff, M.SOI, ...dqt(), ...frame(base), ...dht(), ...scan()]),
    ],
    [
      'scan data that ends in a lone FF',
      Uint8Array.from([0xff, M.SOI, ...dqt(), ...frame(base), ...dht(), ...scan(), 0xff]),
    ],
    [
      'a frame with a wrong length',
      syntheticJpeg({ ...base, frameSegment: segment(M.SOF0, [8, 0, 1, 0, 1, 3]) }),
    ],
    ['a frame too short', syntheticJpeg({ ...base, frameSegment: segment(M.SOF0, [8, 0]) })],
    ['a single byte', Uint8Array.from([0xff])],
  ];

  it.each(cases)('refuses %s', (_name, input) => {
    expect(failureKind(stripAndVerifyJpeg(input, SIZE))).toBe('refused-structure');
  });
});

describe('stripAndVerifyJpeg – size', () => {
  it('fails verification when the SOF size differs from the target', () => {
    const input = syntheticJpeg({ width: 3000, height: 2249 });

    expect(failureKind(stripAndVerifyJpeg(input, SIZE))).toBe('verification-failed');
  });

  it('passes 2250 × 3000 for a target turned by the pipeline (Orientation 6, own 90° rotation)', () => {
    const input = syntheticJpeg({ width: 2250, height: 3000 });

    const result = stripAndVerifyJpeg(input, { widthPx: 2250, heightPx: 3000 });

    expect(result.ok && [result.jpeg.widthPx, result.jpeg.heightPx]).toEqual([2250, 3000]);
  });
});

describe('verifyStrippedJpeg – the independent second pass', () => {
  it('passes stripped bytes', () => {
    const input = syntheticJpeg({ width: 3000, height: 2250, metadata: [jfif(), icc(), adobe(1)] });

    expect(verifyStrippedJpeg(input, SIZE).ok).toBe(true);
  });

  const failing: [string, Uint8Array][] = [
    [
      'an APP14 that is not transform 1',
      syntheticJpeg({ width: 3000, height: 2250, metadata: [adobe(0)] }),
    ],
    [
      'an APP14 Adobe with 1 component',
      syntheticJpeg({ width: 3000, height: 2250, components: 1, metadata: [adobe(1)] }),
    ],
    [
      'an APP14 that is not Adobe',
      syntheticJpeg({ width: 3000, height: 2250, metadata: [segment(M.APP14, [1])] }),
    ],
    ['an Exif segment', syntheticJpeg({ width: 3000, height: 2250, metadata: [exif()] })],
    ['an XMP segment', syntheticJpeg({ width: 3000, height: 2250, metadata: [xmp()] })],
    ['an APP0 that is not JFIF', syntheticJpeg({ width: 3000, height: 2250, metadata: [jfxx()] })],
    ['an APP2 that is not ICC', syntheticJpeg({ width: 3000, height: 2250, metadata: [mpf()] })],
    ['a comment', syntheticJpeg({ width: 3000, height: 2250, metadata: [comment()] })],
    [
      'Exif\\0\\0 hidden in a kept segment',
      syntheticJpeg({
        width: 3000,
        height: 2250,
        metadata: [segment(M.APP2, ascii('ICC_PROFILE\0Exif\0\0'))],
      }),
    ],
    ['bytes after EOI', syntheticJpeg({ width: 3000, height: 2250, trailing: [0x00] })],
    [
      'a marker outside the kept structure',
      syntheticJpeg({ width: 3000, height: 2250, metadata: [segment(M.DNL, [0, 8])] }),
    ],
    [
      'no scan',
      Uint8Array.from([
        0xff,
        M.SOI,
        ...dqt(),
        ...frame({ width: 3000, height: 2250 }),
        0xff,
        M.EOI,
      ]),
    ],
    ['no frame', Uint8Array.from([0xff, M.SOI, ...scan(), 0xff, M.EOI])],
    ['no SOI', Uint8Array.from([0xff, M.EOI])],
  ];

  it.each(failing)('fails on %s', (_name, input) => {
    expect(failureKind(verifyStrippedJpeg(input, SIZE))).toBe('verification-failed');
    expect(isStrippedJpeg(input)).toBe(false);
  });

  it.each([
    ['width', { ...SIZE, widthPx: 2999 }],
    ['height', { ...SIZE, heightPx: 2249 }],
  ])('fails on another %s, which isStrippedJpeg does not look at', (_name, target) => {
    const input = syntheticJpeg({ width: 3000, height: 2250, metadata: [jfif()] });

    expect(failureKind(verifyStrippedJpeg(input, target))).toBe('verification-failed');
    expect(isStrippedJpeg(input)).toBe(true);
  });
});

describe('isStrippedJpeg – crafted photos (#576)', () => {
  const base = { width: 3000, height: 2250 };
  /** An ICC segment, a kept one, whose payload is as long as a segment can hold, ending in `end`. */
  const fullIcc = (end = ''): number[] => {
    const payload = new Array<number>(0xffff - 2).fill(0x45); // 'E', the first byte of `Exif`
    const identifier = ascii('ICC_PROFILE\0');
    payload.splice(0, identifier.length, ...identifier);
    payload.splice(payload.length - end.length, end.length, ...ascii(end));
    return segment(M.APP2, payload);
  };
  /** SOI, a frame, 16 full ICC segments (1 MiB) whose last one ends in `end`, then the scan. */
  const largeArea = (end = ''): Uint8Array =>
    Uint8Array.from([
      ...[0xff, M.SOI],
      ...frame(base),
      ...Array.from({ length: 15 }, () => fullIcc()).flat(),
      ...fullIcc(end),
      ...scan(),
      ...[0xff, M.EOI],
    ]);

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('searches a large metadata area without Exif without a view per byte', () => {
    const input = largeArea();
    const typedArray = Object.getPrototypeOf(Uint8Array.prototype) as Uint8Array;
    const subarray = jest.spyOn(typedArray, 'subarray');

    expect(isStrippedJpeg(input)).toBe(true);

    expect(subarray).toHaveBeenCalled();
    expect(subarray.mock.calls.length).toBeLessThan(100);
  });

  it('finds Exif in the last bytes before the first scan', () => {
    expect(isStrippedJpeg(largeArea('Exif\0\0'))).toBe(false);
  });

  it('passes an area that ends in only a part of the identifier', () => {
    expect(isStrippedJpeg(largeArea('Exif\0'))).toBe(true);
  });

  it('refuses more segments than the limit in both passes', () => {
    const input = syntheticJpeg({
      ...base,
      metadata: new Array<number[]>(MAX_JPEG_SEGMENTS).fill(segment(M.DHT, [])),
    });

    expect(isStrippedJpeg(input)).toBe(false);
    expect(failureKind(stripAndVerifyJpeg(input, SIZE))).toBe('refused-structure');
  });

  it('passes a progressive photo with 500 scans, each with 4 Huffman tables', () => {
    const input = syntheticJpeg({
      ...base,
      frameSegment: frame({ ...base, marker: M.SOF2 }),
      metadata: Array.from({ length: 500 }, () => [
        ...dht(),
        ...dht(),
        ...dht(),
        ...dht(),
        ...scan(),
      ]),
    });

    expect(isStrippedJpeg(input)).toBe(true);
  });
});
