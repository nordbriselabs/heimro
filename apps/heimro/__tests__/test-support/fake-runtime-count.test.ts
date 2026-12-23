import { describe, expect, it } from '@jest/globals';

import { createFakeRuntimeCountProcess } from '../../test-support/fake-runtime-count';

describe('createFakeRuntimeCountProcess', () => {
  it('counts the first runtime, every reload, and starts again after a restart', () => {
    const phone = createFakeRuntimeCountProcess();
    expect(phone.load().read()).toBe(1);

    phone.reload();
    phone.reload();
    expect(phone.load().read()).toBe(3);

    phone.restart();
    expect(phone.load().read()).toBe(1);
  });

  it.each(['reload', 'restart'] as const)(
    'refuses a port of the runtime that ended with a %s',
    (end) => {
      const phone = createFakeRuntimeCountProcess();
      const old = phone.load();

      phone[end]();

      expect(() => old.read()).toThrow('ended');
    },
  );

  it('fails each operation on demand', () => {
    const phone = createFakeRuntimeCountProcess();
    const count = phone.load();
    const error = new Error('native');

    phone.failOn('load', error);
    phone.failOn('read', error);

    expect(() => phone.load()).toThrow(error);
    expect(() => count.read()).toThrow(error);
  });
});
