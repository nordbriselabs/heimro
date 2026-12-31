import { afterEach, describe, expect, it, jest } from '@jest/globals';

import {
  checkIsStuck,
  CheckStuckError,
  markCheckStuck,
  rejectIfStuck,
  toldIfStuck,
  type StuckCheckScope,
} from '../../../services/backup/stuck-check';

const forever = (): Promise<never> => new Promise(() => undefined);

describe('the stuck check of one runtime', () => {
  it('tells every open operation once, whatever one of them throws, and stays stuck', async () => {
    const scope: StuckCheckScope = {};
    const throwing = jest.fn(() => {
      throw new Error('screen is gone');
    });
    const waiting = jest.fn();
    const ended = jest.fn();
    const failed = jest.fn();
    void toldIfStuck(throwing, forever, scope);
    void toldIfStuck(waiting, forever, scope);
    expect(await toldIfStuck(ended, () => Promise.resolve('value'), scope)).toBe('value');
    const error = new Error('failed');
    await expect(toldIfStuck(failed, () => Promise.reject(error), scope)).rejects.toBe(error);
    expect(checkIsStuck(scope)).toBe(false);

    markCheckStuck(scope);
    markCheckStuck(scope);

    expect(checkIsStuck(scope)).toBe(true);
    const calls = [throwing, waiting, ended, failed].map(({ mock }) => mock.calls.length);
    expect(calls).toEqual([1, 1, 0, 0]);
  });

  it('is not shared between runtimes', () => {
    markCheckStuck({});

    expect(checkIsStuck({})).toBe(false);
  });
});

describe('rejectIfStuck (#709)', () => {
  afterEach(() => {
    delete globalThis.__nordbriseHeimroStuckCheck;
  });

  it('ends as the operation does while nothing hangs', async () => {
    const error = new Error('failed');

    await expect(rejectIfStuck(() => Promise.resolve('value'))).resolves.toBe('value');
    await expect(rejectIfStuck(() => Promise.reject(error))).rejects.toBe(error);
  });

  it('rejects one that waits as soon as something hangs, and begins none after that', async () => {
    const waiting = rejectIfStuck(forever);
    markCheckStuck();

    await expect(waiting).rejects.toBeInstanceOf(CheckStuckError);
    const later = jest.fn(forever);
    await expect(rejectIfStuck(later)).rejects.toMatchObject({ code: 'checkStuck' });
    expect(later).not.toHaveBeenCalled();
  });
});
