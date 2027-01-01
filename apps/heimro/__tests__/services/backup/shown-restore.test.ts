import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import type { LiveRestoreResult } from '../../../services/backup/expo-restore';
import {
  cancelShownRestore,
  confirmShownRestore,
  continueFromShownRestore,
  forgetRestoreFailures,
  onShownRestoreChanged,
  runShownRestore,
  shownRestore,
  type EndedRestore,
  type RestoreProgress,
  type ShownRestoreScope,
} from '../../../services/backup/shown-restore';

const CANCELLED: LiveRestoreResult = { outcome: { status: 'cancelled' }, database: undefined };
const FAILED: LiveRestoreResult = {
  outcome: { status: 'failed', step: 'R1-R7', failure: { code: 'backup-not-recognized' } },
  database: undefined,
};

let scope: ShownRestoreScope;
let progress: RestoreProgress;
let end: (result: LiveRestoreResult) => void;
let fail: (error: Error) => void;
const onError = jest.fn<() => void>();
const retry = jest.fn<() => void>();
const actions = { retry, 'pick-other-copy': () => undefined };

const start = () =>
  runShownRestore(
    (told) => {
      progress = told;
      return new Promise<LiveRestoreResult>((resolve, reject) => {
        end = resolve;
        fail = reject;
      });
    },
    { onError, withoutData: false, actions },
    scope,
  );

const running = (step: string, percent: number | null = null, isCancelling = false) => ({
  kind: 'running',
  step,
  percent,
  canCancel: step !== 'swapping',
  isCancelling,
  withoutData: false,
});

/** The result that is shown now. */
function shownEnd(): EndedRestore {
  const shown = shownRestore(scope);
  if (shown?.kind !== 'ended') throw new Error('test: no result is shown');
  return shown;
}

/** Runs a restore to its end, which stays shown. */
async function runTo(result: LiveRestoreResult): Promise<EndedRestore> {
  const ended = start();
  end(result);
  await ended;
  return shownEnd();
}

beforeEach(() => {
  scope = {};
  onError.mockClear();
  retry.mockClear();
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
      { onError, withoutData: false, actions },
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
    expect(shown).toEqual({
      kind: 'ended',
      result: CANCELLED,
      withoutData: false,
      actions,
      failures: null,
    });
    if (shown === null) throw new Error('test: nothing shown');
    confirmShownRestore(shown, scope);
    expect(shownRestore(scope)).toBeNull();
    expect(onError).not.toHaveBeenCalled();
  });

  it('says in every step that there was no data, if so', () => {
    void runShownRestore(
      (told) => {
        progress = told;
        return new Promise(() => undefined);
      },
      { onError, withoutData: true, actions },
      scope,
    );
    expect(shownRestore(scope)).toEqual({ ...running('starting'), withoutData: true });

    progress.onProgress(1, 1);
    expect(shownRestore(scope)).toEqual({ ...running('checking'), withoutData: true });
    cancelShownRestore(scope);
    expect(shownRestore(scope)).toEqual({ ...running('checking', null, true), withoutData: true });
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
    expect(shownRestore(scope)).toMatchObject({ kind: 'ended', result: null });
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
    const options = { onError, withoutData: false, actions };
    try {
      void runShownRestore(() => new Promise(() => undefined), options);
      jest.isolateModules(() => {
        const again = jest.requireActual<typeof import('../../../services/backup/shown-restore')>(
          '../../../services/backup/shown-restore',
        );
        expect(again.shownRestore()).toBe(shownRestore());
        expect(again.runShownRestore(() => Promise.reject(new Error('test')), options)).toBeNull();
        // Its cancel reaches the run that the module before started.
        again.cancelShownRestore();
      });
      expect(shownRestore()).toEqual(running('starting', null, true));
    } finally {
      globalThis.__nordbriseHeimroShownRestore = undefined;
    }
  });
});

describe('the cancel', () => {
  it.each(['starting', 'waiting-for-save', 'copying', 'checking'] as const)(
    'aborts the run once and is shown at once: %s',
    (step) => {
      void start();
      const onAbort = jest.fn();
      progress.signal.addEventListener('abort', onAbort);
      if (step === 'waiting-for-save') progress.onWaitingForSave();
      if (step === 'copying') progress.onProgress(1, 2);
      if (step === 'checking') progress.onProgress(2, 2);
      const percent = step === 'copying' ? 50 : null;
      expect(shownRestore(scope)).toEqual(running(step, percent));
      expect(progress.signal.aborted).toBe(false);
      const listener = jest.fn();
      onShownRestoreChanged(listener, scope);

      cancelShownRestore(scope);
      cancelShownRestore(scope);
      // What the run still tells brings no step back.
      progress.onProgress(3, 4);

      expect(shownRestore(scope)).toEqual(running(step, percent, true));
      expect(progress.signal.aborted).toBe(true);
      expect(onAbort).toHaveBeenCalledTimes(1);
      expect(listener).toHaveBeenCalledTimes(1);
    },
  );

  it('does nothing from the marker on, nor without a running restore', async () => {
    cancelShownRestore(scope);
    expect(shownRestore(scope)).toBeNull();

    const ended = start();
    progress.onCommitting();
    cancelShownRestore(scope);
    expect(shownRestore(scope)).toEqual(running('swapping'));
    end(CANCELLED);
    await ended;
    const shown = shownEnd();
    cancelShownRestore(scope);

    expect(shownRestore(scope)).toBe(shown);
    expect(progress.signal.aborted).toBe(false);
  });

  it('is no longer shown if it came too late', () => {
    void start();
    cancelShownRestore(scope);
    progress.onCommitting();

    expect(shownRestore(scope)).toEqual(running('swapping'));
  });

  it('never reaches a later restore', async () => {
    const ended = start();
    cancelShownRestore(scope);
    end(CANCELLED);
    await ended;
    confirmShownRestore(shownEnd(), scope);
    void start();

    expect(progress.signal.aborted).toBe(false);
  });
});

describe('going on from a result', () => {
  it('frees the screens before the action, so it can start the next restore', async () => {
    const shown = await runTo(FAILED);
    retry.mockImplementationOnce(() => void start());

    continueFromShownRestore(shown, 'retry', scope);
    expect(shownRestore(scope)).toEqual(running('starting'));
    continueFromShownRestore(shown, 'retry', scope);

    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('tells the caller once that the user confirmed it, after the screens are free', async () => {
    const shownThen: unknown[] = [];
    await runShownRestore(
      () => Promise.resolve(FAILED),
      {
        onError,
        withoutData: false,
        actions: { ...actions, continue: () => void shownThen.push(shownRestore(scope)) },
      },
      scope,
    );
    const shown = shownEnd();

    confirmShownRestore(shown, scope);
    confirmShownRestore(shown, scope);

    expect(shownThen).toEqual([null]);
    expect(retry).not.toHaveBeenCalled();
  });

  it('only frees the screens for an action nobody passed', async () => {
    continueFromShownRestore(await runTo(FAILED), 'update-app', scope);

    expect(shownRestore(scope)).toBeNull();
  });
});

describe('the count of failures in a row', () => {
  const timesAfter = async (result: LiveRestoreResult) => (await runTo(result)).failures?.times;

  it('grows from one try to the next and is not lost between them', async () => {
    expect(await timesAfter(FAILED)).toBe(1);
    continueFromShownRestore(shownEnd(), 'retry', scope);
    expect(await timesAfter(FAILED)).toBe(2);
    continueFromShownRestore(shownEnd(), 'pick-other-copy', scope);
    expect(await timesAfter(FAILED)).toBe(3);
  });

  it('starts anew once the user confirmed the result', async () => {
    await runTo(FAILED);
    confirmShownRestore(shownEnd(), scope);

    expect(await timesAfter(FAILED)).toBe(1);
  });

  it('starts anew once the user left the screen, but not while a restore is shown', async () => {
    await runTo(FAILED);
    forgetRestoreFailures(scope);
    continueFromShownRestore(shownEnd(), 'pick-other-copy', scope);
    expect(await timesAfter(FAILED)).toBe(2);

    continueFromShownRestore(shownEnd(), 'pick-other-copy', scope);
    forgetRestoreFailures(scope);
    expect(await timesAfter(FAILED)).toBe(1);
  });

  it('starts anew after another end', async () => {
    await runTo(FAILED);
    continueFromShownRestore(shownEnd(), 'retry', scope);
    expect(await timesAfter(CANCELLED)).toBeUndefined();
    continueFromShownRestore(shownEnd(), 'retry', scope);

    expect(await timesAfter(FAILED)).toBe(1);
  });
});
