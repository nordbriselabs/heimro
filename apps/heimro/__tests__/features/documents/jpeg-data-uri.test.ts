import { describe, expect, it, jest } from '@jest/globals';

import { jpegDataUri } from '../../../features/documents/jpeg-data-uri';

/** The one part of Node's `Buffer` used here; the app's types leave Node out (`tsconfig.json`). */
interface NodeBuffer {
  from(bytes: Uint8Array): { toString(encoding: 'base64'): string };
}

const { Buffer } = jest.requireActual<{ Buffer: NodeBuffer }>('node:buffer');

describe('jpegDataUri', () => {
  // Every remainder of 3, and lengths around the end of a step.
  it.each([1, 2, 3, 4, 255, 3071, 3072, 3073, 10_000])(
    'holds all of %i bytes, as Node encodes them',
    (length) => {
      const bytes = Uint8Array.from({ length }, (_, index) => (index * 7 + 251) % 256);

      expect(jpegDataUri({ bytes })).toBe(
        `data:image/jpeg;base64,${Buffer.from(bytes).toString('base64')}`,
      );
    },
  );
});
