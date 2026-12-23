import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

import { FileStatUnavailableError } from '../../modules/stored-file-stat';
import { loadRuntimeCount } from '../../modules/stored-file-stat/runtime-count';
import {
  RUNTIME_COUNT_MENU_ITEM,
  runtimeCountItem,
} from '../../modules/stored-file-stat/runtime-count-menu';
import {
  createFakeRuntimeCountProcess,
  type FakeRuntimeCountProcess,
} from '../../test-support/fake-runtime-count';

// The loader needs the native module; a fake process stands in for it.
jest.mock('expo', () => ({ requireNativeModule: jest.fn() }));
jest.mock('../../modules/stored-file-stat/runtime-count', () => ({ loadRuntimeCount: jest.fn() }));

const mockedLoad = jest.mocked(loadRuntimeCount);

let phone: FakeRuntimeCountProcess;
let info: jest.SpiedFunction<typeof console.info>;
let warn: jest.SpiedFunction<typeof console.warn>;

beforeEach(() => {
  phone = createFakeRuntimeCountProcess();
  mockedLoad.mockReset();
  mockedLoad.mockImplementation(() => phone.load());
  info = jest.spyOn(console, 'info').mockImplementation(() => undefined);
  warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  info.mockRestore();
  warn.mockRestore();
});

describe('runtimeCountItem', () => {
  it('is one item that loads nothing by itself', () => {
    expect(runtimeCountItem).toEqual({
      name: RUNTIME_COUNT_MENU_ITEM,
      callback: expect.any(Function),
      shouldCollapse: true,
    });
    expect(mockedLoad).not.toHaveBeenCalled();
  });

  it('shows the answer and the count: at first, after a reload, after a restart', () => {
    runtimeCountItem.callback();
    expect(info).toHaveBeenLastCalledWith('earlier runtime: ruled-out (runtimes so far: 1)');

    phone.reload();
    runtimeCountItem.callback();
    expect(info).toHaveBeenLastCalledWith('earlier runtime: possible (runtimes so far: 2)');

    phone.restart();
    runtimeCountItem.callback();
    expect(info).toHaveBeenLastCalledWith('earlier runtime: ruled-out (runtimes so far: 1)');
    expect(warn).not.toHaveBeenCalled();
  });

  it('says so when the build has no count', () => {
    phone.failOn('load', new FileStatUnavailableError());

    runtimeCountItem.callback();

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('not in this build'));
    expect(info).not.toHaveBeenCalled();
  });

  it('reports a failed call as possible', () => {
    phone.failOn('read', new Error('native'));

    runtimeCountItem.callback();

    expect(warn).toHaveBeenCalledWith('earlier runtime: possible, the call FAILED');
    expect(info).not.toHaveBeenCalled();
  });
});
