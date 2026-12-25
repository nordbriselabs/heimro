import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import type { LiveRestoreResult } from '../../../services/backup/expo-restore';
import {
  confirmShownRestore,
  onShownRestoreChanged,
  runShownRestore,
  shownRestore,
  type RestoreProgress,
  type ShownRestoreScope,
} from '../../../services/backup/shown-restore';

const CANCELLED: LiveRestoreResult = { outcome: { status: 'cancelled' }, database: undefined };

let scope: ShownRestoreScope;
let progress: RestoreProgress;
let end: (result: LiveRestoreResult) => void;
let fail: (error: Error) => void;
const onError = jest.fn<() => void>();

const start = () =>
  runShownRestore(
    (told) => {
      progress = told;
      return new Promise<LiveRestoreResult>((resolve, reject) => {
        end = resolve;
        fail = reject;
      });
    },
    onError,
    scope,
  );

const running = (step: string, percent: number | null = null) => ({
  kind: 'running',
  step,
  percent,
  canCancel: step !== 'swapping',
});

beforeEach(() => {
  scope = {};
  onError.mockClear();
});

describe('a shown restore', () => {
  it('is shown before the run starts, says what it does, and stays until its result is confirmed', async () => {
    expect(shownRestore(scope)).toBeNull();
    let atStart: unknown;
    const ended = runShownRestore(
      (told) => {
        atStart = shownRestore(scope);
        progress = told;
        return new Promise((resolve) => (end = resolve));
      },
      onError,
      scope,
    );
    expect(atStart).toEqual(running('starting'));

    progress.onWaitingForSave();
    expect(shownRestore(scope)).toEqual(running('waiting-for-save'));
    progress.onProgress(0, 3);
    expect(shownRestore(scope)).toEqual(running('copying', 0));
    progress.onProgress(2, 3);
    expect(shownRestore(scope)).toEqual(running('copying', 66));
    progress.onProgress(3, 3);
    expect(shownRestore(scope)).toEqual(running('checking'));
    progress.onCommitting();
    expect(shownRestore(scope)).toEqual(running('swapping'));

    end(CANCELLED);
    expect(await ended).toBe(CANCELLED);
    const shown = shownRestore(scope);
    expect(shown).toEqual({ kind: 'ended', result: CANCELLED });
    if (shown === null) throw new Error('test: nothing shown');
    confirmShownRestore(shown, scope);
    expect(shownRestore(scope)).toBeNull();
    expect(onError).not.toHaveBeenCalled();
  });

  it('tells its listeners only what changes the view, and none that unsubscribed', () => {
    const listener = jest.fn();
    const gone = jest.fn();
    onShownRestoreChanged(listener, scope);
    onShownRestoreChanged(gone, scope)();
    void start();
    progress.onProgress(100, 1000);
    progress.onProgress(101, 1000);
    progress.onProgress(110, 1000);

    expect(listener).toHaveBeenCalledTimes(3);
    expect(gone).not.toHaveBeenCalled();
  });

  it('never offers a cancel again once it is gone', () => {
    void start();
    progress.onCommitting();

    progress.onProgress(1, 2);
    progress.onWaitingForSave();

    expect(shownRestore(scope)).toEqual(running('swapping'));
  });

  it('says that it hangs, also after the marker, and cannot be confirmed then', () => {
    void start();
    progress.onCommitting();
    progress.onStuck();
    progress.onProgress(1, 2);

    const shown = shownRestore(scope);
    expect(shown).toEqual({ kind: 'stuck' });
    if (shown !== null) confirmShownRestore(shown, scope);
    expect(shownRestore(scope)).toBe(shown);
  });

  it('ends with no result after an error, and passes on nothing of it', async () => {
    const ended = start();
    fail(new Error('EIO at /secret/home.db'));

    expect(await ended).toBeNull();
    expect(shownRestore(scope)).toEqual({ kind: 'ended', result: null });
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith();
  });

  it('lets no other start until its result was confirmed; an old tap confirms no later one', async () => {
    const first = start();
    expect(start()).toBeNull();
    end(CANCELLED);
    await first;
    expect(start()).toBeNull();
    const shown = shownRestore(scope);
    if (shown === null) throw new Error('test: nothing shown');
    confirmShownRestore(shown, scope);

    const second = start();
    end(CANCELLED);
    await second;
    const later = shownRestore(scope);
    confirmShownRestore(shown, scope);

    expect(shownRestore(scope)).toBe(later);
    // Whatever the ended run still tells changes nothing.
    progress.onStuck();
    progress.onCommitting();
    expect(shownRestore(scope)).toBe(later);
  });

  it('lives in globalThis, so a module that Fast Refresh re-ran finds it', () => {
    try {
      void runShownRestore(() => new Promise(() => undefined), onError);
      jest.isolateModules(() => {
        const again = jest.requireActual<typeof import('../../../services/backup/shown-restore')>(
          '../../../services/backup/shown-restore',
        );
        expect(again.shownRestore()).toBe(shownRestore());
        expect(again.runShownRestore(() => Promise.reject(new Error('test')), onError)).toBeNull();
      });
      expect(shownRestore()).toEqual(running('starting'));
    } finally {
      globalThis.__nordbriseHeimroShownRestore = undefined;
    }
  });
});
