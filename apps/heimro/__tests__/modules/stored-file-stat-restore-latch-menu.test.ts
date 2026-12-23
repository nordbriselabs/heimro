import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

import { FileStatUnavailableError, loadRestoreLatch } from '../../modules/stored-file-stat';
import {
  RELEASE_LATCH_MENU_ITEM,
  restoreLatchItems,
  TAKE_LATCH_MENU_ITEM,
} from '../../modules/stored-file-stat/restore-latch-menu';
import type { RestoreLatch } from '../../services/backup/restore-latch';
import {
  createFakeRestoreLatchProcess,
  type FakeRestoreLatchProcess,
} from '../../test-support/fake-restore-latch';

// The loader needs the native module; a fake process stands in for it. The errors stay the real
// ones.
jest.mock('expo', () => ({ requireNativeModule: jest.fn() }));
jest.mock('../../modules/stored-file-stat', () => ({
  ...jest.requireActual<typeof import('../../modules/stored-file-stat')>(
    '../../modules/stored-file-stat',
  ),
  loadRestoreLatch: jest.fn(),
}));

const mockedLoad = jest.mocked<() => RestoreLatch>(loadRestoreLatch);

let phone: FakeRestoreLatchProcess;
let info: jest.SpiedFunction<typeof console.info>;
let warn: jest.SpiedFunction<typeof console.warn>;

beforeEach(() => {
  mockedLoad.mockReset();
  phone = createFakeRestoreLatchProcess();
  mockedLoad.mockImplementation(() => phone.load());
  info = jest.spyOn(console, 'info').mockImplementation(() => undefined);
  warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  info.mockRestore();
  warn.mockRestore();
});

/** Taps the dev-menu item with the given label. */
function tap(name: string): void {
  const item = restoreLatchItems.find((entry) => entry.name === name);
  if (item === undefined) throw new Error(`no item ${name}`);
  item.callback();
}

describe('restoreLatchItems', () => {
  it('has one item to take and one to release the latch, and loads nothing by itself', () => {
    expect(restoreLatchItems).toEqual([
      { name: TAKE_LATCH_MENU_ITEM, callback: expect.any(Function), shouldCollapse: true },
      { name: RELEASE_LATCH_MENU_ITEM, callback: expect.any(Function), shouldCollapse: true },
    ]);
    expect(mockedLoad).not.toHaveBeenCalled();
  });

  it('shows whether the latch was free: first take, second take, after a reload, after a restart', () => {
    tap(TAKE_LATCH_MENU_ITEM);
    expect(info).toHaveBeenLastCalledWith('restore latch: was FREE, is now held');

    tap(TAKE_LATCH_MENU_ITEM);
    expect(info).toHaveBeenLastCalledWith('restore latch: was already HELD, nothing changed');

    phone.reload();
    tap(TAKE_LATCH_MENU_ITEM);
    expect(info).toHaveBeenLastCalledWith('restore latch: was already HELD, nothing changed');

    phone.restart();
    tap(TAKE_LATCH_MENU_ITEM);
    expect(info).toHaveBeenLastCalledWith('restore latch: was FREE, is now held');
    expect(warn).not.toHaveBeenCalled();
  });

  it('releases the latch', () => {
    tap(TAKE_LATCH_MENU_ITEM);

    tap(RELEASE_LATCH_MENU_ITEM);

    expect(info).toHaveBeenLastCalledWith('restore latch: released');
    expect(phone.held).toBe(false);
  });

  it.each([TAKE_LATCH_MENU_ITEM, RELEASE_LATCH_MENU_ITEM])(
    'says so when the build has no latch: %s',
    (name) => {
      phone.failOn('load', new FileStatUnavailableError());

      tap(name);

      expect(warn).toHaveBeenCalledWith(expect.stringContaining('not in this build'));
      expect(info).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['acquire', TAKE_LATCH_MENU_ITEM],
    ['release', RELEASE_LATCH_MENU_ITEM],
  ] as const)('reports a failed %s as unknown, never as free', (operation, name) => {
    phone.failOn(operation, new Error('native'));

    tap(name);

    expect(warn).toHaveBeenCalledWith('restore latch: the call FAILED, its state is unknown');
    expect(info).not.toHaveBeenCalled();
  });
});
