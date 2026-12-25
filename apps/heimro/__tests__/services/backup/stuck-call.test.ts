import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

import {
  atMostOnce,
  CONNECTION_CALL_TIMEOUT_MS,
  orStuck,
} from '../../../services/backup/stuck-call';

const onStuck = jest.fn<() => void>();

beforeEach(() => {
  jest.useFakeTimers();
  onStuck.mockReset();
});

afterEach(() => {
  jest.useRealTimers();
});

describe('orStuck', () => {
  it('settles as the call does within the time, and leaves no timer', async () => {
    const error = new Error('open failed');

    expect(await orStuck(() => Promise.resolve('opened'), { onStuck })).toBe('opened');
    await expect(orStuck(() => Promise.reject(error), { onStuck })).rejects.toBe(error);

    expect(jest.getTimerCount()).toBe(0);
    expect(onStuck).not.toHaveBeenCalled();
  });

  it('rejects if the call throws at once', async () => {
    const error = new Error('open failed');
    const throwing = (): Promise<never> => {
      throw error;
    };

    await expect(orStuck(throwing, { onStuck })).rejects.toBe(error);
  });

  it.each([
    ['ends', (): string => 'late', [['late']]],
    [
      'fails',
      (): string => {
        throw new Error('late');
      },
      [],
    ],
  ])(
    'stays pending after the timeout, also if the call %s later',
    async (_label, end, lateCalls) => {
      onStuck.mockImplementation(() => {
        throw new Error('a throw from a timer would be uncaught');
      });
      // Its failure is dropped too.
      const onLate = jest.fn(() => Promise.reject<void>(new Error('close failed')));
      const settled = jest.fn();
      const call = (): Promise<string> =>
        new Promise<void>((resolve) => {
          setTimeout(() => resolve(), CONNECTION_CALL_TIMEOUT_MS + 1);
        }).then(end);
      void orStuck(call, { onStuck, onLate }).then(settled, settled);

      await jest.advanceTimersByTimeAsync(CONNECTION_CALL_TIMEOUT_MS * 2);

      expect(onStuck).toHaveBeenCalledTimes(1);
      expect(onLate.mock.calls).toEqual(lateCalls);
      expect(settled).not.toHaveBeenCalled();
    },
  );
});

describe('atMostOnce', () => {
  it('calls the first time only', () => {
    const tell = atMostOnce(onStuck);

    tell();
    tell();

    expect(onStuck).toHaveBeenCalledTimes(1);
  });
});
