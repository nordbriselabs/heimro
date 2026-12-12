import { describe, expect, it } from '@jest/globals';

import { megabytesRoundedUp } from '../../services/storage-megabytes';

describe('megabytesRoundedUp', () => {
  it.each([
    [1, 1],
    [999_999, 1],
    [1_000_000, 1],
    [1_000_001, 2],
    [1_234_500_001, 1235],
  ])('turns %d bytes into %d decimal megabytes, rounded up', (bytes, megabytes) => {
    expect(megabytesRoundedUp(bytes)).toBe(megabytes);
  });
});
