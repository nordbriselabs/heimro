import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { DeviceId, MigratedDatabase } from '@nordbrise/home-core';

import { createDataLock, type DataLock } from '../../../services/backup/data-lock';
import {
  joinOrStartRecovery,
  type RestoreRecoveryScope,
} from '../../../services/backup/restore-recovery-slot';
import { beginRestore, type BeginRestoreOptions } from '../../../services/backup/restore-start';
import type { RestoreRecoveryRunResult } from '../../../services/backup/run-restore-recovery';
import { holdRestoreRecoveryFailed } from '../../../services/database/hold-restore-recovery-failed';
import type { SlotScope } from '../../../services/database/live-database-slot';
import type {
  OpenedDatabase,
  StartedDatabase,
  StartFailureReason,
  SyncDatabase,
} from '../../../services/database/start-database';
import {
  createFileSaveGuard,
  type FileSaveGuard,
  type OpenFileSave,
} from '../../../services/files/file-save-guard';
import {
  createFakeLeftoverFiles,
  FAKE_DOCUMENT_DIRECTORY,
  type FakeLeftoverFiles,
} from '../../../test-support/fake-leftover-files';
import {
  createFakeRestoreLatchProcess,
  type FakeRestoreLatchProcess,
} from '../../../test-support/fake-restore-latch';
import { headerWith } from '../../../test-support/fake-restore-swap';
import {
  createFakeRuntimeCountProcess,
  type FakeRuntimeCountProcess,
} from '../../../test-support/fake-runtime-count';

/** A leftover the cleanup of R0 deletes, so its presence shows that nothing was touched. */
const LEFTOVER = `${FAKE_DOCUMENT_DIRECTORY}/restore-check.started`;

let scope: SlotScope & RestoreRecoveryScope;
let files: FakeLeftoverFiles;
let lock: DataLock;
let guard: FileSaveGuard;
let runtimes: FakeRuntimeCountProcess;
let latch: FakeRestoreLatchProcess;
let abort: AbortController;
let onWaitingForSave: jest.Mock<() => void>;
let operation: jest.Mock<(started: StartedDatabase) => Promise<string>>;

function connection(): OpenedDatabase {
  return { database: {} as SyncDatabase, close: jest.fn() };
}

function ready(opened: OpenedDatabase = connection()): StartedDatabase {
  return {
    status: {
      kind: 'ready',
      database: opened.database as MigratedDatabase,
      deviceId: '019a0000-0000-7000-8000-0000000000aa' as DeviceId,
      snapshotPath: null,
    },
    connection: opened,
    dataFolder: 'ready',
  };
}

function failedStart(
  reason: StartFailureReason,
  { restartRequired = false, opened = null as OpenedDatabase | null } = {},
): StartedDatabase {
  return {
    status: { kind: 'failed', reason, restartRequired, storageFull: false, bytesNeeded: null },
    connection: opened,
    dataFolder: reason === 'data-folder-unexpected' ? 'unexpected' : 'ready',
  };
}

/** A start that could not check the data folder, for example after a read error. */
function uncheckedStart(): StartedDatabase {
  return { ...failedStart('unexpected'), dataFolder: null };
}

function hold(started: StartedDatabase | undefined): void {
  scope.__nordbriseWalloryLiveDatabase = started;
}

function begin(overrides: Partial<BeginRestoreOptions> = {}) {
  return beginRestore(
    {
      guard,
      lock,
      cleanup: {
        files,
        now: () => 1_000,
        reportError: () => undefined,
        snapshotWritesSettled: () => true,
      },
      loadRuntimeCount: () => runtimes.load(),
      loadLatch: () => latch.load(),
      signal: abort.signal,
      onWaitingForSave,
      scope,
      ...overrides,
    },
    operation,
  );
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

function openSave(): OpenFileSave {
  const save = guard.openSave();
  if (save === null) throw new Error('expected an open save');
  return save;
}

/** Another operation that holds the data lock until `release`. */
function holdLock(): { release: () => void } {
  const { promise, resolve } = deferred();
  void lock.runExclusive(() => promise, { blocksWrites: false });
  return { release: resolve };
}

/** Nothing ran or changed, and the next save and the next data operation may start. */
function expectNothingTouched(): void {
  expect(operation).not.toHaveBeenCalled();
  expect(files.kind(LEFTOVER)).toBe('file');
  expect(guard.isRestoreRunning()).toBe(false);
  expect(lock.isBusy()).toBe(false);
  expect(lock.writesBlocked()).toBe(false);
}

beforeEach(() => {
  scope = {};
  files = createFakeLeftoverFiles();
  files.addFile(LEFTOVER);
  lock = createDataLock();
  guard = createFileSaveGuard();
  runtimes = createFakeRuntimeCountProcess();
  latch = createFakeRestoreLatchProcess();
  abort = new AbortController();
  onWaitingForSave = jest.fn<() => void>();
  operation = jest.fn(async (_started: StartedDatabase) => 'restored');
  hold(ready());
});

describe('beginRestore', () => {
  it('runs the restore after the cleanup, with writes and saves blocked, and frees both', async () => {
    operation.mockImplementation(async () => {
      expect(files.entries()).toEqual([]);
      expect(lock.writesBlocked()).toBe(true);
      expect(guard.openSave()).toBeNull();
      expect(latch.held).toBe(false);
      return 'restored';
    });

    expect(await begin()).toEqual({ status: 'done', value: 'restored' });

    expect(operation).toHaveBeenCalledTimes(1);
    expect(onWaitingForSave).not.toHaveBeenCalled();
    expect(lock.writesBlocked()).toBe(false);
    expect(guard.isRestoreRunning()).toBe(false);
  });

  it('hands over the start the slot holds under the lock, not the one before', async () => {
    const other = holdLock();
    const running = begin();
    await flush();
    const renewed = ready();
    hold(renewed);
    other.release();

    await running;

    expect(operation.mock.calls[0]?.[0]).toBe(renewed);
  });

  it.each([
    ['without a connection, since opening failed', null],
    ['with the connection of a failed migration', connection()],
  ])('starts after a failed start %s', async (_label, opened) => {
    const held = failedStart('migration-failed', { opened });
    hold(held);

    expect(await begin()).toEqual({ status: 'done', value: 'restored' });
    expect(operation.mock.calls[0]?.[0]).toBe(held);
  });

  it('passes an error of the restore on and frees everything', async () => {
    const error = new Error('unexpected');
    operation.mockRejectedValue(error);

    await expect(begin()).rejects.toBe(error);

    expect(guard.openSave()).not.toBeNull();
    expect(lock.isBusy()).toBe(false);
  });

  it('starts nothing over a slot that the cleanup emptied against its contract', async () => {
    const cleanup = {
      files,
      now: () => 1_000,
      reportError: () => undefined,
      snapshotWritesSettled: () => {
        hold(undefined);
        return true;
      },
    };

    await expect(begin({ cleanup })).rejects.toThrow('the database slot was emptied');

    expect(operation).not.toHaveBeenCalled();
    expect(guard.isRestoreRunning()).toBe(false);
  });

  it('uses the slots of globalThis by default', async () => {
    const held = failedStart('restore-recovery-failed');
    globalThis.__nordbriseWalloryLiveDatabase = held;
    try {
      const reason = 'restore-recovery-failed';
      expect(await begin({ scope: undefined })).toEqual({ status: 'refused', reason });
    } finally {
      globalThis.__nordbriseWalloryLiveDatabase = undefined;
    }
  });

  it('frees the saves if the data lock fails against its contract', async () => {
    const error = new Error('unexpected');
    const broken = { runExclusive: () => Promise.reject(error) } as unknown as DataLock;

    await expect(begin({ lock: broken })).rejects.toBe(error);

    expectNothingTouched();
  });
});

describe('beginRestore during a save (ADR-0035 §4)', () => {
  it('refuses while a sync is pending and never starts later on its own', async () => {
    const save = openSave();
    const sync = deferred();
    const step = save.runStep(() => sync.promise);

    expect(await begin()).toEqual({ status: 'refused', reason: 'photo-save-open' });
    expectNothingTouched();

    sync.resolve();
    await step;
    save.end();
    await flush();
    expectNothingTouched();
    expect(onWaitingForSave).not.toHaveBeenCalled();
  });

  it('refuses while a save error waits for the user, and starts once the save ended', async () => {
    const save = openSave();
    await expect(save.runStep(() => Promise.reject(new Error('create')))).rejects.toThrow();

    expect(await begin()).toEqual({ status: 'refused', reason: 'photo-save-open' });
    // The retry of the save goes on: the refusal marked nothing.
    await expect(save.runStep(async () => 'row')).resolves.toBe('row');
    save.end();

    expect(await begin()).toMatchObject({ status: 'done' });
  });

  it('lets exactly one of a save and a restore of the same tick proceed', async () => {
    const running = begin();
    expect(guard.openSave()).toBeNull();
    expect(await running).toMatchObject({ status: 'done' });

    openSave();
    expect(await begin()).toMatchObject({ status: 'refused' });
  });

  it('refuses a second restore and leaves the mark of the first', async () => {
    const work = deferred();
    operation.mockImplementation(async () => {
      await work.promise;
      return 'first';
    });
    const first = begin();
    await flush();

    expect(await begin()).toEqual({ status: 'refused', reason: 'restore-running' });
    expect(guard.isRestoreRunning()).toBe(true);

    work.resolve();
    expect(await first).toEqual({ status: 'done', value: 'first' });
    expect(guard.isRestoreRunning()).toBe(false);
  });

  it('waits for the steps of ended saves, says so once, and asks again', async () => {
    const steps = [deferred(), deferred()] as const;
    const results = steps.map(({ promise }) => {
      const save = openSave();
      const result = save.runStep(() => promise);
      save.end();
      return result;
    });
    const running = begin();
    await flush();
    expect(onWaitingForSave).toHaveBeenCalledTimes(1);
    expect(operation).not.toHaveBeenCalled();
    expect(lock.isBusy()).toBe(false);

    steps[0].resolve();
    await flush();
    expect(operation).not.toHaveBeenCalled();
    steps[1].resolve();
    await Promise.all(results);

    expect(await running).toEqual({ status: 'done', value: 'restored' });
    expect(onWaitingForSave).toHaveBeenCalledTimes(1);
  });

  it('refuses after the wait if another save was opened meanwhile', async () => {
    const step = deferred();
    const ended = openSave();
    const result = ended.runStep(() => step.promise);
    ended.end();
    const running = begin();
    openSave();

    step.resolve();
    await result;

    expect(await running).toEqual({ status: 'refused', reason: 'photo-save-open' });
    expectNothingTouched();
  });

  it('can be cancelled while it waits for a step, at once', async () => {
    const save = openSave();
    const step = deferred();
    const result = save.runStep(() => step.promise);
    save.end();
    const running = begin();
    await flush();

    abort.abort();
    expect(await running).toEqual({ status: 'cancelled' });

    step.resolve();
    await result;
    await flush();
    expectNothingTouched();
  });
});

describe('beginRestore, cancelled', () => {
  it('ends at once if onWaitingForSave itself cancels (#390)', async () => {
    const save = openSave();
    const step = deferred();
    const result = save.runStep(() => step.promise);
    save.end();
    onWaitingForSave.mockImplementation(() => abort.abort());
    let outcome: unknown = 'still waiting';
    const running = begin().then((value) => (outcome = value));

    await flush();
    expect(outcome).toEqual({ status: 'cancelled' });

    step.resolve();
    await Promise.all([result, running]);
    expectNothingTouched();
  });

  it('starts nothing if it was cancelled before', async () => {
    abort.abort();

    expect(await begin()).toEqual({ status: 'cancelled' });
    expectNothingTouched();
  });

  it('ends at once while it waits for the data lock, and does nothing when its turn comes', async () => {
    const other = holdLock();
    const running = begin();
    await flush();

    abort.abort();
    expect(await running).toEqual({ status: 'cancelled' });
    expect(guard.isRestoreRunning()).toBe(false);

    other.release();
    await flush();
    expectNothingTouched();
    expect(latch.calls).toEqual([]);
  });

  it('leaves a cancel to the restore once that runs', async () => {
    const work = deferred();
    operation.mockImplementation(async () => {
      await work.promise;
      return 'ended by itself';
    });
    const running = begin();
    await flush();

    abort.abort();
    await flush();
    expect(guard.isRestoreRunning()).toBe(true);
    work.resolve();

    expect(await running).toEqual({ status: 'done', value: 'ended by itself' });
  });
});

describe('beginRestore, refused under the data lock before the cleanup', () => {
  it.each([
    ['restart-required', failedStart('rollback-failed', { restartRequired: true })],
    ['restart-required', failedStart('restore-recovery-failed', { restartRequired: true })],
    [
      'restart-required',
      failedStart('unexpected', { restartRequired: true, opened: connection() }),
    ],
    ['restore-recovery-failed', failedStart('restore-recovery-failed')],
    ['data-folder-unexpected', failedStart('data-folder-unexpected')],
    ['database-not-started', undefined],
  ] as const)('answers %s and loads nothing native', async (reason, held) => {
    hold(held);

    expect(await begin()).toEqual({ status: 'refused', reason });
    expectNothingTouched();
    expect(latch.calls).toEqual([]);
  });

  it('sees a restart that became necessary while it waited for the lock', async () => {
    const other = holdLock();
    const running = begin();
    await flush();
    holdRestoreRecoveryFailed({ restartRequired: true, scope });
    other.release();

    expect(await running).toEqual({ status: 'refused', reason: 'restart-required' });
    expectNothingTouched();
  });

  it('asks for a restart after a reload, and starts after a real restart (ADR-0046)', async () => {
    runtimes.reload();
    latch.reload();
    scope = {};
    hold(ready());

    expect(await begin()).toEqual({ status: 'refused', reason: 'earlier-runtime' });
    expect(await begin()).toEqual({ status: 'refused', reason: 'earlier-runtime' });
    expectNothingTouched();

    runtimes.restart();
    latch.restart();
    expect(await begin()).toMatchObject({ status: 'done' });
  });

  // An answer kept from an earlier restore would miss what happened since.
  it('asks for the runtimes anew on every restore, only once it holds the lock', async () => {
    const loadRuntimeCount = jest.fn(() => runtimes.load());
    const other = holdLock();
    const running = begin({ loadRuntimeCount });
    await flush();
    expect(loadRuntimeCount).not.toHaveBeenCalled();
    other.release();
    expect(await running).toMatchObject({ status: 'done' });

    files.addFile(LEFTOVER);
    operation.mockClear();
    runtimes.reload();
    expect(await begin({ loadRuntimeCount })).toMatchObject({ reason: 'earlier-runtime' });
    expectNothingTouched();
  });

  it.each(['load', 'read'] as const)(
    'names no restart if %s of the runtime count fails, since none would help',
    async (call) => {
      runtimes.failOn(call, new Error('native'));

      expect(await begin()).toEqual({ status: 'refused', reason: 'process-state-unknown' });
      expectNothingTouched();
    },
  );

  // The slot does not say so: `start-refused` leaves a usable start next to a stray connection.
  it('refuses while the latch says that a second connection may be open', async () => {
    latch.load().acquire();

    expect(await begin()).toEqual({ status: 'refused', reason: 'second-connection' });
    expectNothingTouched();
    expect(latch.held).toBe(true);

    latch.restart();
    expect(await begin()).toMatchObject({ status: 'done' });
  });

  it.each(['load', 'acquire', 'release'] as const)(
    'refuses if %s of the latch fails',
    async (call) => {
      latch.failOn(call, new Error('native'));

      expect(await begin()).toEqual({ status: 'refused', reason: 'process-state-unknown' });
      expectNothingTouched();
    },
  );
});

describe('beginRestore after a start that could not check the data folder (#390)', () => {
  const inDocuments = (relative: string): string => `${FAKE_DOCUMENT_DIRECTORY}/${relative}`;

  beforeEach(() => {
    hold(uncheckedStart());
    // `restore-check.started` alone would already need a repair.
    files.removeFile(LEFTOVER);
  });

  /** Refused with `reason`, with every entry still there. */
  async function expectRefused(reason: string): Promise<void> {
    const before = files.entries();
    expect(await begin()).toEqual({ status: 'refused', reason });
    expect(operation).not.toHaveBeenCalled();
    expect(files.entries()).toEqual(before);
    expect(guard.isRestoreRunning()).toBe(false);
    expect(lock.isBusy()).toBe(false);
    expect(latch.calls).toEqual([]);
  }

  it.each([
    ['restore-staging/ without data/ (case A)', ['restore-staging/home.db']],
    ['data.previous/ next to data/ (case B)', ['data/home.db', 'data.previous/home.db']],
    ['data.failed/ next to data/', ['data/home.db', 'data.failed/home.db']],
    ['a restore marker', ['data/home.db', 'restore.json']],
    ['restore-check.started', ['data/home.db', 'restore-check.started']],
  ])('refuses if the start-up recovery is needed: %s', async (_label, paths) => {
    for (const path of paths) files.addFile(inDocuments(path));

    await expectRefused('restore-recovery-needed');
  });

  it.each([
    ['data/ without home.db', ['data/files/photo.jpg']],
    ['snapshots/ without data/', ['snapshots/copy.db']],
    ['a file named snapshots', ['data/home.db', 'snapshots']],
    // R11 could not rename a missing `data/`, with the marker already written.
    ['no data/ at all', ['backups/manual/keep.txt']],
  ])('refuses an unexpected folder: %s', async (_label, paths) => {
    for (const path of paths) files.addFile(inDocuments(path));

    await expectRefused('data-folder-unexpected');
  });

  it('refuses an empty home.db next to earlier data (#395)', async () => {
    files.addFile(inDocuments('data/home.db'), new Uint8Array());
    files.addFile(inDocuments('data/home.db-wal'), new Uint8Array([1]));

    await expectRefused('data-folder-unexpected');
  });

  it('refuses an empty data/ next to earlier data (#400)', async () => {
    files.addDirectory(inDocuments('data'));
    files.addFile(inDocuments('snapshots/copy.db'));

    await expectRefused('data-folder-unexpected');
  });

  it.each([
    ['list', FAKE_DOCUMENT_DIRECTORY],
    ['kind', `${FAKE_DOCUMENT_DIRECTORY}/data/home.db`],
    ['size', `${FAKE_DOCUMENT_DIRECTORY}/data/home.db`],
  ] as const)(
    'refuses if the folder still cannot be read (%s) and reports it',
    async (call, at) => {
      files.addFile(inDocuments('data/home.db'));
      files.addFile(inDocuments('restore-staging/home.db'));
      files.failOn(call, at);
      const reportError = jest.fn();
      const cleanup = { files, now: () => 1_000, reportError, snapshotWritesSettled: () => true };

      expect(await begin({ cleanup })).toEqual({
        status: 'refused',
        reason: 'data-folder-unknown',
      });

      expect(operation).not.toHaveBeenCalled();
      expect(files.entries()).toContain('restore-staging/home.db');
      expect(reportError.mock.calls).toEqual([
        [expect.objectContaining({ step: 'data-folder-check' })],
      ]);
    },
  );

  it('starts if the folder is in order now, and cleans up first', async () => {
    files.addFile(inDocuments('data/home.db'));
    files.addFile(inDocuments('restore-staging/home.db'));

    expect(await begin()).toEqual({ status: 'done', value: 'restored' });
    expect(files.entries()).toEqual([
      'data',
      'data.damaged-1000-unused',
      'data.damaged-1000-unused/home.db',
      'data/home.db',
    ]);
  });

  it('starts again and again on a new device whose home.db stayed empty (#419)', async () => {
    files.addFile(inDocuments('data/home.db'), new Uint8Array());
    for (const attempt of [1, 2, 3]) {
      // The restore before ended in R2 to R8.
      files.addFile(inDocuments('restore-staging/home.db'), headerWith(undefined));

      expect(await begin()).toEqual({ status: 'done', value: 'restored' });
      const aside = files.entries().filter((name) => name.endsWith('-unused/home.db'));
      expect(aside).toHaveLength(attempt);
    }
  });

  it('refuses next to a staging that was set aside and may have been used (#419)', async () => {
    files.addFile(inDocuments('data/home.db'), new Uint8Array());
    files.addFile(inDocuments('restore-staging/home.db'), headerWith(1_798_761_600_000));
    expect(await begin()).toEqual({ status: 'done', value: 'restored' });
    operation.mockClear();
    latch.calls.length = 0;

    await expectRefused('data-folder-unexpected');
  });

  it('looks only once it holds the lock', async () => {
    files.addFile(inDocuments('data/home.db'));
    const other = holdLock();
    const running = begin();
    await flush();
    files.addFile(inDocuments('data.previous/home.db'));
    other.release();

    expect(await running).toEqual({ status: 'refused', reason: 'restore-recovery-needed' });
  });
});

describe('beginRestore, refused by the cleanup of R0', () => {
  it.each(['restore.json', 'restore-rollback.json'])('answers restore-marker for %s', async (m) => {
    files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/${m}`);

    expect(await begin()).toEqual({ status: 'refused', reason: 'restore-marker' });
    expectNothingTouched();
  });

  it('touches nothing next to a marker that this start tolerates (#430)', async () => {
    files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/restore.json`);
    hold({ ...ready(), toleratedMarkers: ['restore.json'] });

    expect(await begin()).toEqual({
      status: 'refused',
      reason: 'cleanup-failed',
      code: 'leftoverCleanupFailed',
      failedSteps: ['restore-marker'],
    });
    expectNothingTouched();
  });

  it('touches nothing next to a data.previous/ that cannot be set aside (#430)', async () => {
    files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/data.previous/home.db`);
    hold({ ...ready(), toleratedMarkers: ['data.previous'] });

    expect(await begin()).toEqual({
      status: 'refused',
      reason: 'cleanup-failed',
      code: 'leftoverCleanupFailed',
      failedSteps: ['data-previous'],
    });
    expectNothingTouched();
    expect(files.kind(`${FAKE_DOCUMENT_DIRECTORY}/data.previous/home.db`)).toBe('file');
  });

  it('names the failed steps of the cleanup, and a save may start again', async () => {
    files.failOn('removeFile', LEFTOVER);

    expect(await begin()).toEqual({
      status: 'refused',
      reason: 'cleanup-failed',
      code: 'leftoverCleanupFailed',
      failedSteps: ['restore-check-started'],
    });
    expectNothingTouched();
    expect(guard.openSave()).not.toBeNull();
  });
});

describe('beginRestore and what a failed repair had done already (ADR-0046 §6)', () => {
  const run = (result: Partial<RestoreRecoveryRunResult>) =>
    joinOrStartRecovery(async () => result as RestoreRecoveryRunResult, scope);
  const failedLast = {
    status: 'failed',
    failure: 'delete-marker',
    news: { status: 'restored' },
  } as const;

  it('forgets it, so a later run does not say "restored"', async () => {
    await run(failedLast);

    await begin();

    expect(await run({ status: 'not-needed' })).toMatchObject({ status: 'not-needed' });
  });

  it('keeps it if the restore was refused', async () => {
    await run(failedLast);
    holdRestoreRecoveryFailed({ restartRequired: true, scope });

    await begin();

    expect(await run({ status: 'not-needed' })).toMatchObject({ status: 'restored' });
  });
});
