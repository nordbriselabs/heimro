import { describe, expect, it } from '@jest/globals';

import { createFakeRestoreLatchProcess } from '../../test-support/fake-restore-latch';

describe('createFakeRestoreLatchProcess', () => {
  it('is free at first, is taken once, and is free again after the release', () => {
    const phone = createFakeRestoreLatchProcess();
    const latch = phone.load();

    expect(phone.held).toBe(false);
    expect(latch.acquire()).toBe(true);
    expect(latch.acquire()).toBe(false);
    expect(phone.held).toBe(true);
    latch.release();
    expect(phone.held).toBe(false);
    latch.release();
    expect(latch.acquire()).toBe(true);
  });

  it('shares the latch between two loads of one runtime', () => {
    const phone = createFakeRestoreLatchProcess();

    expect(phone.load().acquire()).toBe(true);

    expect(phone.load().acquire()).toBe(false);
  });

  it('stays held over a reload, also a second one, until it is released', () => {
    const phone = createFakeRestoreLatchProcess();
    phone.load().acquire();

    phone.reload();
    phone.reload();

    expect(phone.held).toBe(true);
    const latch = phone.load();
    expect(latch.acquire()).toBe(false);
    latch.release();
    expect(latch.acquire()).toBe(true);
  });

  it('is free after a restart', () => {
    const phone = createFakeRestoreLatchProcess();
    phone.load().acquire();

    phone.restart();

    expect(phone.held).toBe(false);
    expect(phone.load().acquire()).toBe(true);
  });

  it.each(['reload', 'restart'] as const)(
    'refuses a port of the runtime that ended with a %s and leaves the latch as it is',
    (end) => {
      const phone = createFakeRestoreLatchProcess();
      const old = phone.load();
      phone[end]();
      phone.load().acquire();

      expect(() => old.acquire()).toThrow('ended');
      expect(() => old.release()).toThrow('ended');
      expect(phone.held).toBe(true);
    },
  );

  it('fails each operation on demand, without a change, until the failures are cleared', () => {
    const phone = createFakeRestoreLatchProcess();
    const latch = phone.load();
    const error = new Error('native');

    phone.failOn('load', error);
    phone.failOn('acquire', error);
    expect(() => phone.load()).toThrow(error);
    expect(() => latch.acquire()).toThrow(error);
    expect(phone.held).toBe(false);

    phone.clearFailures();
    latch.acquire();
    phone.failOn('release', error);
    expect(() => latch.release()).toThrow(error);
    expect(phone.held).toBe(true);
  });

  it('records every call in order, into a shared log if one is passed', () => {
    const log: string[] = ['before'];
    const phone = createFakeRestoreLatchProcess(log);

    const latch = phone.load();
    latch.acquire();
    latch.release();

    expect(phone.calls).toBe(log);
    expect(log).toEqual(['before', 'load latch', 'acquire latch', 'release latch']);
  });
});
