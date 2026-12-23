import { beforeEach, describe, expect, it } from '@jest/globals';

import { earlierRuntime } from '../../../services/backup/earlier-runtime';
import {
  createFakeRuntimeCountProcess,
  type FakeRuntimeCountProcess,
} from '../../../test-support/fake-runtime-count';

let phone: FakeRuntimeCountProcess;

beforeEach(() => {
  phone = createFakeRuntimeCountProcess();
});

/** Asks in the current runtime. */
const ask = () => earlierRuntime(() => phone.load());

describe('earlierRuntime', () => {
  it('rules it out in the first runtime of the process, also when asked again (Fast Refresh)', () => {
    expect(ask()).toBe('ruled-out');
    expect(ask()).toBe('ruled-out');
  });

  // Also if the old connection was closed: nobody can tell, so the answer is the same.
  it('says possible after a reload, and after every further one', () => {
    ask();

    phone.reload();
    expect(ask()).toBe('possible');
    expect(ask()).toBe('possible');

    phone.reload();
    expect(ask()).toBe('possible');
  });

  // The window of #351: the first runtime opened the database and was reloaded before any of its
  // code had used our native module.
  it('says possible after a reload of a runtime that never loaded the module', () => {
    phone.reload();

    expect(ask()).toBe('possible');
  });

  it('rules it out again after a real restart', () => {
    phone.reload();
    phone.restart();

    expect(ask()).toBe('ruled-out');
  });

  it.each(['load', 'read'] as const)('says possible when %s fails', (operation) => {
    phone.failOn(operation, new Error('native'));

    expect(ask()).toBe('possible');
  });

  // 0: not even this runtime was counted, so an earlier one may be missing too.
  it.each([0, -1, 2, 1.5, NaN])('says possible for the count %p', (count) => {
    expect(earlierRuntime(() => ({ read: () => count }))).toBe('possible');
  });
});
