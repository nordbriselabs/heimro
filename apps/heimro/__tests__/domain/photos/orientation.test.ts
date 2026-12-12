import { describe, expect, it } from '@jest/globals';

import {
  DECODER_APPLIES_ORIENTATION,
  NO_ORIENTATION_FIX,
  pipelineOrientationFix,
  uprightSize,
  type DecoderOrientationTable,
} from '../../../domain/photos/orientation';
import { photoTargetSize } from '../../../domain/photos/target-size';

/** A table in which no decoder applies the orientation, so the pipeline must. */
const NO_DECODER_ORIENTATION: DecoderOrientationTable = {
  ios: { camera: false, gallery: false },
  android: { camera: false, gallery: false },
};

describe('DECODER_APPLIES_ORIENTATION (expo-image-manipulator 58.0.16, to be proven on devices)', () => {
  it.each([
    ['ios', 'camera'],
    ['ios', 'gallery'],
    ['android', 'camera'],
    ['android', 'gallery'],
  ] as const)(
    '%s %s: the decoder makes the photo upright, the pipeline adds nothing',
    (platform, source) => {
      expect(DECODER_APPLIES_ORIENTATION[platform][source]).toBe(true);
      expect(pipelineOrientationFix({ platform, source, exifOrientation: 6 })).toEqual(
        NO_ORIENTATION_FIX,
      );
    },
  );
});

describe('pipelineOrientationFix where the decoder does not apply the orientation', () => {
  it.each([
    [1, false, 0, false],
    [2, true, 0, false],
    [3, false, 180, false],
    [4, true, 180, false],
    [5, true, 270, true],
    [6, false, 90, true],
    [7, true, 90, true],
    [8, false, 270, true],
  ] as const)(
    'Orientation %i → flip %p, rotate %i°, swap %p',
    (orientation, flip, rotate, swaps) => {
      expect(
        pipelineOrientationFix(
          { platform: 'android', source: 'gallery', exifOrientation: orientation },
          NO_DECODER_ORIENTATION,
        ),
      ).toEqual({ flipHorizontal: flip, rotateClockwise: rotate, swapsDimensions: swaps });
    },
  );

  it.each([undefined, 0, 9])('treats Orientation %p as upright', (orientation) => {
    expect(
      pipelineOrientationFix(
        { platform: 'ios', source: 'camera', exifOrientation: orientation },
        NO_DECODER_ORIENTATION,
      ),
    ).toEqual(NO_ORIENTATION_FIX);
  });

  it('turns a 4032 × 3024 Orientation 6 photo into a 2250 × 3000 target', () => {
    const fix = pipelineOrientationFix(
      { platform: 'ios', source: 'gallery', exifOrientation: 6 },
      NO_DECODER_ORIENTATION,
    );

    expect(photoTargetSize(uprightSize({ widthPx: 4032, heightPx: 3024 }, fix))).toEqual({
      widthPx: 2250,
      heightPx: 3000,
    });
  });
});

describe('uprightSize', () => {
  it('keeps the size without a swap', () => {
    expect(uprightSize({ widthPx: 4, heightPx: 3 }, NO_ORIENTATION_FIX)).toEqual({
      widthPx: 4,
      heightPx: 3,
    });
  });
});
