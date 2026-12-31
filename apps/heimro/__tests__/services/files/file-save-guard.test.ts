import { describe, expect, it } from '@jest/globals';

import {
  appFileSaveGuard,
  createFileSaveGuard,
  FileSaveEndedError,
  type FileSaveGuardScope,
  type OpenFileSave,
} from '../../../services/files/file-save-guard';

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (e: Error) => void;
} {
  let resolve: (value: T) => void = () => undefined;
  let reject: (e: Error) => void = () => undefined;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
}

function opened(save: OpenFileSave | null): OpenFileSave {
  if (save === null) throw new Error('expected an open save');
  return save;
}

describe('createFileSaveGuard', () => {
  it('lets a restore start when nothing is open, and refuses a second one', () => {
    const guard = createFileSaveGuard();

    expect(guard.startRestore()).toEqual({ started: true });
    expect(guard.isRestoreRunning()).toBe(true);
    expect(guard.startRestore()).toEqual({ started: false, reason: 'restore-running' });

    guard.finishRestore();
    expect(guard.isRestoreRunning()).toBe(false);
  });

  it('opens no save while a restore runs, and one after it finished', () => {
    const guard = createFileSaveGuard();
    guard.startRestore();

    expect(guard.openSave()).toBeNull();

    guard.finishRestore();
    expect(guard.openSave()?.isOpen).toBe(true);
  });

  it('refuses a restore while a save is open, also while no step runs', () => {
    const guard = createFileSaveGuard();
    const save = opened(guard.openSave());

    expect(guard.startRestore()).toEqual({ started: false, reason: 'save-open' });
    expect(guard.isRestoreRunning()).toBe(false);

    save.end();
    expect(guard.startRestore()).toEqual({ started: true });
  });

  // #516: a photo before "Speichern" has no save yet, and a restore would drop it without a word.
  it('refuses a restore while a photo is not saved, until every one of them is let go', () => {
    const guard = createFileSaveGuard();
    const endFirst = guard.holdUnsavedPhoto();
    const endSecond = guard.holdUnsavedPhoto();
    // The save of that photo.
    opened(guard.openSave()).end();

    endFirst();
    endFirst();
    expect(guard.startRestore()).toEqual({ started: false, reason: 'save-open' });

    endSecond();
    expect(guard.startRestore()).toEqual({ started: true });
  });

  it('lets exactly one of a save and a restore started in the same tick proceed', () => {
    const saveFirst = createFileSaveGuard();
    expect(saveFirst.openSave()).not.toBeNull();
    expect(saveFirst.startRestore().started).toBe(false);

    const restoreFirst = createFileSaveGuard();
    expect(restoreFirst.startRestore().started).toBe(true);
    expect(restoreFirst.openSave()).toBeNull();
  });

  it('keeps a restore away until a step of an ended save has settled', async () => {
    const guard = createFileSaveGuard();
    const save = opened(guard.openSave());
    const step = deferred<string>();
    const result = save.runStep(() => step.promise);

    save.end();
    expect(save.isOpen).toBe(false);
    expect(guard.startRestore()).toEqual({ started: false, reason: 'save-step-running' });

    let waited = false;
    const waiting = guard.whenEndedStepsSettled().then(() => {
      waited = true;
    });
    await flush();
    expect(waited).toBe(false);

    step.resolve('synced');
    await expect(result).resolves.toBe('synced');
    await waiting;
    expect(guard.startRestore()).toEqual({ started: true });
  });

  it('releases the guard after a step that rejects, and passes its error on', async () => {
    const guard = createFileSaveGuard();
    const save = opened(guard.openSave());
    const step = deferred<void>();
    const error = new Error('step failed');
    const result = save.runStep(() => step.promise);
    save.end();

    step.reject(error);

    await expect(result).rejects.toBe(error);
    await guard.whenEndedStepsSettled();
    expect(guard.startRestore().started).toBe(true);
  });

  it('counts a step that throws synchronously as settled', async () => {
    const guard = createFileSaveGuard();
    const save = opened(guard.openSave());
    const error = new Error('thrown');

    await expect(
      save.runStep(() => {
        throw error;
      }),
    ).rejects.toBe(error);
    save.end();
    expect(guard.startRestore().started).toBe(true);
  });

  it('runs no step of an ended save', async () => {
    const guard = createFileSaveGuard();
    const save = opened(guard.openSave());
    save.end();
    save.end();
    let ran = false;

    await expect(
      save.runStep(async () => {
        ran = true;
      }),
    ).rejects.toBeInstanceOf(FileSaveEndedError);
    expect(ran).toBe(false);
  });

  it('resolves the wait at once when no step of an ended save runs', async () => {
    await expect(createFileSaveGuard().whenEndedStepsSettled()).resolves.toBeUndefined();
  });

  it('waits for every ended save with a running step', async () => {
    const guard = createFileSaveGuard();
    const first = opened(guard.openSave());
    const second = opened(guard.openSave());
    const firstStep = deferred<void>();
    const secondStep = deferred<void>();
    const firstResult = first.runStep(() => firstStep.promise);
    const secondResult = second.runStep(() => secondStep.promise);
    first.end();
    second.end();
    let waited = false;
    const waiting = guard.whenEndedStepsSettled().then(() => {
      waited = true;
    });

    firstStep.resolve();
    await firstResult;
    await flush();
    expect(waited).toBe(false);

    secondStep.resolve();
    await secondResult;
    await waiting;
    expect(waited).toBe(true);
  });

  it('holds FileSaveEndedError free of paths', () => {
    const error = new FileSaveEndedError();
    expect(error.code).toBe('fileSaveEnded');
    expect(error.message).not.toContain('/');
  });
});

describe('appFileSaveGuard', () => {
  it('creates one guard per scope and keeps it', () => {
    const scope: FileSaveGuardScope = {};
    const guard = appFileSaveGuard(scope);

    expect(appFileSaveGuard(scope)).toBe(guard);
    expect(appFileSaveGuard({})).not.toBe(guard);
  });
});
