import { describe, expect, it, jest } from '@jest/globals';

import { CLOSED, tryClose } from '../../../services/database/close-connection';

describe('tryClose', () => {
  it('closes the connection and returns CLOSED', () => {
    const close = jest.fn<() => void>();

    const result = tryClose({ close });

    expect(close).toHaveBeenCalledTimes(1);
    expect(result).toBe(CLOSED);
    expect(result).toEqual({ closed: true });
  });

  it('returns what close() threw instead of throwing it', () => {
    const error = new Error('close failed');

    const result = tryClose({
      close: () => {
        throw error;
      },
    });

    expect(result).toEqual({ closed: false, error });
  });
});

describe('CLOSED', () => {
  it('is frozen, so no caller can turn it into a failed close', () => {
    expect(Object.isFrozen(CLOSED)).toBe(true);
  });
});
