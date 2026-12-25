// A restore from R0 to the marker (#363, ADR-0012 §4). R0, the second confirmation, the protection
// of the manual backups and R9 are the real ones, over an in-memory document directory. R1–R7 and R8
// are fakes that leave what the real steps leave: they have their own tests over real files
// (`restore-preparation.test.ts`, `restore-safety-backup.test.ts`). Synthetic data.
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { DatabaseError, type DeviceId, type MigratedDatabase } from '@nordbrise/home-core';

import type { WritableFile } from '../../../services/backup/backup-archive';
import type { BackupReport, BackupStepFiles } from '../../../services/backup/backup-service';
import { createDataLock, type DataLock } from '../../../services/backup/data-lock';
import { MARKER_NOT_WRITTEN } from '../../../services/backup/restore-commit';
import type { FolderFallbackQuestions } from '../../../services/backup/restore-folder-fallback';
import {
  classifyRestoreMarker,
  type RestoreMarkerFiles,
} from '../../../services/backup/restore-marker';
import type { RestorePreparationOutcome } from '../../../services/backup/restore-preparation';
import type { RestoreRecoveryScope } from '../../../services/backup/restore-recovery-slot';
import type {
  BlockedNotePort,
  RestoreSafetyBackupOutcome,
} from '../../../services/backup/restore-safety-backup';
import {
  PENDING_ZIP_CLEANUP_STEP,
  runRestoreToMarker,
  type RestoreStepRequest,
  type RestoreToMarkerOptions,
  type RestoreToMarkerOutcome,
  type WrittenMarker,
} from '../../../services/backup/restore-to-marker';
import {
  heldDatabase,
  holdDatabase,
  releaseDatabase,
  replaceHeldDatabase,
  type SlotScope,
} from '../../../services/database/live-database-slot';
import type { OpenedDatabase, StartedDatabase } from '../../../services/database/start-database';
import { createFileSaveGuard, type FileSaveGuard } from '../../../services/files/file-save-guard';
import {
  createFakeBackupExclusion,
  fileStatOverKind,
  type FakeBackupExclusion,
} from '../../../test-support/fake-backup-exclusion';
import { fakeMarkerFiles } from '../../../test-support/fake-backup-step-files';
import {
  createFakeLeftoverFiles,
  FAKE_DOCUMENT_DIRECTORY as DOC,
  type FakeLeftoverFiles,
} from '../../../test-support/fake-leftover-files';
import {
  createFakeRestoreLatchProcess,
  type FakeRestoreLatchProcess,
} from '../../../test-support/fake-restore-latch';
import { createFakeRuntimeCountProcess } from '../../../test-support/fake-runtime-count';

const STAGING = `${DOC}/restore-staging`;
const STAGED_DATABASE = `${STAGING}/home.db`;
const STAGED_PHOTO_PATH = 'photo/0194f3a2-7c1e-7abc-8def-0123456789ab.jpg';
const SAFETY_FOLDER = `${DOC}/backups/safety`;
const SAFETY_ZIP = `${SAFETY_FOLDER}/safety.zip`;
const PENDING_ZIP = `${SAFETY_FOLDER}/pending.zip`;
const PENDING_PARTIAL = `${PENDING_ZIP}.partial`;
const MARKER = `${DOC}/restore.json`;
const MARKER_PARTIAL = `${MARKER}.partial`;
/** A leftover that only the cleanup of R0 deletes. */
const LEFTOVER = `${DOC}/restore-check.started`;
const CREATED_AT = 1_796_083_200_000;
const PROTECTED_FOLDER = `${DOC}/backups/manual/2026-12-24T10-00-00Z`;

const bytes = (text: string): Uint8Array => Uint8Array.from(text, (char) => char.charCodeAt(0));
const LIVE_BYTES = bytes('live database');
const SAFETY_BYTES = bytes('earlier safety backup');
const FOREIGN_BYTES = bytes('written by someone else');

const PREPARED: RestorePreparationOutcome = {
  status: 'prepared',
  files: [{ path: STAGED_PHOTO_PATH, size: 4 }],
  missingFiles: [],
};
const PREPARATION_FAILURE = {
  code: 'restore-staging-failed',
  step: 'R2',
  source: 'picked-file',
} as const;
const BACKUP_FAILURE = { code: 'archive-failed', step: 'B7', reason: 'error' } as const;
const TARGET_EXISTS = { code: 'snapshot-failed', step: 'B2', reason: 'target-exists' } as const;
const UNREADABLE = { kind: 'stored-files', bytesAvailable: 9_000_000_000 } as const;
const NO_HANDLE_OFFER = { status: 'folder-fallback-offered', reason: 'no-handle' } as const;
const CHOSEN_OFFER = {
  status: 'folder-fallback-offered',
  reason: 'unreadable',
  unreadable: UNREADABLE,
  failure: BACKUP_FAILURE,
} as const;
const LOCKED = {
  kind: 'failed',
  reason: 'restore-recovery-failed',
  restartRequired: true,
};

type Scope = SlotScope & RestoreRecoveryScope;
type Signal = RestoreToMarkerOptions<string>['signal'];
type Outcome = RestoreToMarkerOutcome<string>;
/** A call of the marker's files that a test can make fail. */
type MarkerCall = 'create' | 'write' | 'close' | 'rename' | 'rename-landed';

let scope: Scope;
let disk: FakeLeftoverFiles;
let files: BackupStepFiles;
let lock: DataLock;
let guard: FileSaveGuard;
let latch: FakeRestoreLatchProcess;
let exclusion: FakeBackupExclusion;
let abort: AbortController;
let log: string[];
let reports: BackupReport[];
let markerFailures: Set<MarkerCall>;
let ownConnection: OpenedDatabase & { close: jest.Mock<() => void> };
let blockedNote: { [K in 'end' | 'write' | 'rememberOutlived']: jest.Mock<BlockedNotePort[K]> };
let questions: { [K in keyof FolderFallbackQuestions]: jest.Mock<FolderFallbackQuestions[K]> };
let prepare: jest.Mock<RestoreToMarkerOptions<string>['prepare']>;
let safetyBackup: jest.Mock<RestoreToMarkerOptions<string>['safetyBackup']>;
let onCommitting: jest.Mock<() => void>;
let onStuck: jest.Mock<() => void>;
let afterMarker: jest.Mock<(written: WrittenMarker) => Promise<string>>;

function ready(): StartedDatabase {
  const database = {} as MigratedDatabase;
  return {
    status: {
      kind: 'ready',
      database,
      deviceId: '019a0000-0000-7000-8000-0000000000aa' as DeviceId,
      snapshotPath: null,
    },
    connection: { database, close: jest.fn() },
    dataFolder: 'ready',
  };
}

/** Every entry of the document directory with its bytes. */
const documents = (): (readonly [string, string])[] =>
  disk.entries().map((path) => [path, disk.bytesOf(`${DOC}/${path}`)?.join() ?? 'folder']);

/** R1–R7 that end `prepared`: the checked backup is in `restore-staging/`. */
function stage(): Promise<RestorePreparationOutcome> {
  log.push('R1-R7');
  disk.addFile(STAGED_DATABASE, bytes('staged database'));
  disk.addFile(`${STAGING}/files/${STAGED_PHOTO_PATH}`, bytes('jpeg'));
  return Promise.resolve(PREPARED);
}

/** R8 that ends `done`: `pending.zip` is there, read over `connection` or the app's own. */
function backUp(connection: OpenedDatabase | null = null): Promise<RestoreSafetyBackupOutcome> {
  log.push('R8');
  disk.addFile(PENDING_ZIP, bytes('safety backup of this run'));
  return Promise.resolve({
    status: 'done',
    zipPath: PENDING_ZIP,
    missingFiles: 2,
    protectedFolders: [PROTECTED_FOLDER],
    warnings: [{ step: 'B9', code: 'error' }],
    safetyBackupConnection: connection,
  });
}

/** R8 that ends as `outcome` and leaves nothing. */
const endR8 = (outcome: RestoreSafetyBackupOutcome) => () => {
  log.push('R8');
  return Promise.resolve(outcome);
};

function markerFiles(): RestoreMarkerFiles {
  const call = (failure: MarkerCall): void => {
    log.push(`${failure} marker`);
    if (markerFailures.has(failure)) throw new Error(`fake: ${failure} at ${MARKER}`);
  };
  return {
    documentDirectory: DOC,
    fileStat: fileStatOverKind(disk.kind),
    createNew: (path): WritableFile => {
      call('create');
      disk.addFile(path);
      return {
        writeBytes: (content) => {
          call('write');
          disk.addFile(path, content);
          return Promise.resolve();
        },
        close: () => call('close'),
      };
    },
    openForReading: () => {
      throw new Error('fake: R9 never reads the marker');
    },
    rename: (from, to) => {
      call('rename');
      disk.rename(from, to);
      if (markerFailures.has('rename-landed')) throw new Error('fake: rename failed after landing');
    },
    removeFile: disk.removeFile,
  };
}

function options(signal: Signal = abort.signal): RestoreToMarkerOptions<string> {
  return {
    start: {
      guard,
      lock,
      cleanup: {
        files: {
          ...disk,
          removeFile: (path) => {
            if (path === LEFTOVER) log.push('R0');
            disk.removeFile(path);
          },
        },
        now: () => 1_000,
        reportError: () => undefined,
        snapshotWritesSettled: () => true,
      },
      loadRuntimeCount: createFakeRuntimeCountProcess().load,
      loadLatch: latch.load,
      onWaitingForSave: () => undefined,
    },
    prepare,
    safetyBackup,
    questions,
    blockedNote,
    commit: {
      now: () => CREATED_AT,
      backupExclusion: exclusion,
      isExclusionUnavailable: () => false,
      loadLatch: latch.load,
      markerFiles: markerFiles(),
    },
    files,
    signal,
    onStuck,
    onCommitting,
    afterMarker,
    report: (entry) => reports.push(entry),
    scope,
  };
}

const run = (signal?: Signal): Promise<Outcome> => runRestoreToMarker(options(signal));

/**
 * A signal that is cancelled right after the look that follows the user's answer: too late for the
 * second confirmation, which has just looked, and before R9.
 */
function cancelledAfterAnswer(): Signal & { answer(): void } {
  let looksSinceAnswer: number | null = null;
  return {
    answer: () => {
      looksSinceAnswer = 0;
    },
    get aborted() {
      if (looksSinceAnswer === null) return false;
      looksSinceAnswer += 1;
      return looksSinceAnswer > 1;
    },
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };
}

function markerOnDisk() {
  const content = disk.bytesOf(MARKER);
  if (content === undefined) throw new Error('test: no marker');
  const read = classifyRestoreMarker(content);
  if (read.status !== 'valid') throw new Error(`test: the marker is ${read.status}`);
  return read.marker;
}

function expectSlotLocked(): void {
  expect(heldDatabase(scope)?.status).toMatchObject(LOCKED);
}

/** The run gave back the data lock and the mark of a running restore. */
function expectLocksFree(): void {
  expect(lock.isBusy()).toBe(false);
  expect(lock.writesBlocked()).toBe(false);
  expect(guard.isRestoreRunning()).toBe(false);
}

beforeEach(() => {
  scope = {};
  holdDatabase(ready(), scope);
  disk = createFakeLeftoverFiles();
  disk.addFile(`${DOC}/data/home.db`, LIVE_BYTES);
  disk.addFile(`${DOC}/data/files/photo/0194f3a2-7c1e-7abc-8def-0123456789aa.jpg`, bytes('old'));
  disk.addFile(SAFETY_ZIP, SAFETY_BYTES);
  files = {
    ...disk,
    ...fakeMarkerFiles(disk),
    createDirectory: disk.addDirectory,
  };
  lock = createDataLock();
  guard = createFileSaveGuard();
  log = [];
  latch = createFakeRestoreLatchProcess(log);
  exclusion = createFakeBackupExclusion(log);
  exclusion.excluded.add(STAGING);
  abort = new AbortController();
  reports = [];
  markerFailures = new Set();
  ownConnection = { database: {} as OpenedDatabase['database'], close: jest.fn() };
  blockedNote = {
    end: jest.fn(() => {
      log.push('end note');
      return true;
    }),
    write: jest.fn(() => true),
    rememberOutlived: jest.fn(),
  };
  questions = {
    'no-handle': jest.fn(() => Promise.resolve(true)),
    unreadable: jest.fn(() => Promise.resolve(true)),
  };
  prepare = jest.fn(stage);
  safetyBackup = jest.fn(() => backUp());
  onCommitting = jest.fn(() => {
    log.push('committing');
  });
  onStuck = jest.fn();
  afterMarker = jest.fn(() => {
    log.push('after marker');
    return Promise.resolve('swapped');
  });
});

describe('a run that reaches the marker', () => {
  it('runs R0 to R9 in the order of ADR-0012 §4', async () => {
    disk.addFile(LEFTOVER);

    expect((await run()).status).toBe('marker-written');

    expect(log).toEqual([
      // R0: the look at the latch, then the leftover cleanup.
      'load latch',
      'acquire latch',
      'release latch',
      'R0',
      'R1-R7',
      'R8',
      'committing',
      // R9: the staging is part of the device backup again, the latch, the marker.
      `set ${STAGING} false`,
      `read ${STAGING}`,
      'load latch',
      'acquire latch',
      'create marker',
      'write marker',
      'close marker',
      'rename marker',
      'after marker',
    ]);
  });

  it('hands R10 what it needs, under the same data lock', async () => {
    safetyBackup.mockImplementation(() => backUp(ownConnection));
    let locked: boolean | null = null;
    afterMarker.mockImplementation(() => {
      locked = lock.writesBlocked() && guard.isRestoreRunning();
      return Promise.resolve('swapped');
    });

    const outcome = await run();

    const protection = {
      missingFiles: 2,
      protectedFolders: [PROTECTED_FOLDER],
      warnings: [{ step: 'B9', code: 'error' }],
    };
    const marker = {
      createdAt: CREATED_AT,
      safety: 'zip',
      files: PREPARED.files,
      missingFiles: [],
    };
    expect(outcome).toEqual({
      status: 'marker-written',
      value: 'swapped',
      written: {
        marker,
        latch: expect.anything(),
        started: heldDatabase(scope),
        safetyBackupConnection: ownConnection,
        protection,
      },
    });
    expect(markerOnDisk()).toEqual(marker);
    expect(locked).toBe(true);
    expectLocksFree();
    // R10 closes it, and releases the latch by the rule of ADR-0046 §5.
    expect(ownConnection.close).not.toHaveBeenCalled();
    expect(latch.held).toBe(true);
    expect(disk.kind(STAGING)).toBe('directory');
    expect(disk.kind(PENDING_ZIP)).toBe('file');
    expect(reports).toEqual([]);
  });

  it('reads the slot again after R8, which may have closed the connection of the start', async () => {
    const reopened: StartedDatabase = { ...ready(), connection: null };
    safetyBackup.mockImplementation(() => {
      replaceHeldDatabase(reopened, scope);
      return backUp(ownConnection);
    });

    const outcome = await run();

    expect(outcome).toMatchObject({ status: 'marker-written' });
    expect(afterMarker.mock.calls[0]?.[0].started).toBe(reopened);
  });

  it('passes the cancel signal and onStuck on to R1–R7 and R8', async () => {
    const requests: RestoreStepRequest[] = [];
    prepare.mockImplementation((request) => {
      requests.push(request);
      return stage();
    });
    safetyBackup.mockImplementation((request) => {
      requests.push(request);
      return backUp();
    });

    await run();

    expect(requests).toHaveLength(2);
    for (const request of requests) {
      expect(request.signal).toBe(abort.signal);
      request.onStuck();
    }
    expect(onStuck).toHaveBeenCalledTimes(2);
  });

  it('locks the slot before the data lock is free if what follows the marker throws', async () => {
    const error = new Error('test: R10');
    afterMarker.mockImplementation(() => Promise.reject(error));
    safetyBackup.mockImplementation(() => backUp(ownConnection));
    let lockedWhenFree: unknown = null;
    const outcome = run();
    const next = lock.runExclusive(
      () => {
        lockedWhenFree = heldDatabase(scope)?.status;
        return Promise.resolve();
      },
      { blocksWrites: false },
    );

    // The error reaches the caller unchanged.
    await expect(outcome).rejects.toBe(error);
    await next;

    // `restore.json` is there and the swap is not done: nothing opens `data/home.db` any more.
    expect(lockedWhenFree).toMatchObject(LOCKED);
    expectLocksFree();
    const left = documents();
    expect(disk.kind(MARKER)).toBe('file');
    expect(disk.kind(STAGED_DATABASE)).toBe('file');
    expect(disk.kind(PENDING_ZIP)).toBe('file');
    expect(disk.bytesOf(SAFETY_ZIP)).toEqual(SAFETY_BYTES);
    expect(disk.bytesOf(`${DOC}/data/home.db`)).toEqual(LIVE_BYTES);
    // The run does not know how far R10 came, so it neither closes nor reports anything itself.
    expect(ownConnection.close).not.toHaveBeenCalled();
    expect(reports).toEqual([]);

    prepare.mockClear();
    abort = new AbortController();
    expect(await run()).toEqual({ status: 'refused', reason: 'restart-required' });
    expect(prepare).not.toHaveBeenCalled();
    expect(documents()).toEqual(left);
  });

  it('is not stopped by what onCommitting throws', async () => {
    onCommitting.mockImplementation(throwing);

    expect((await run()).status).toBe('marker-written');
  });

  it('never rejects because of the reporter', async () => {
    markerFailures.add('create');
    disk.failOn('removeDirectory', STAGING);
    disk.failOn('removeFile', PENDING_ZIP);

    const outcome = await runRestoreToMarker({ ...options(), report: throwing });

    expect(outcome).toMatchObject({ status: 'failed', step: 'R9' });
  });
});

function throwing(): never {
  throw new Error('test: /secret/path');
}

describe('the folder fallback', () => {
  it('writes the marker with safety folder after the "yes", without a safety backup', async () => {
    safetyBackup.mockImplementation(endR8(NO_HANDLE_OFFER));

    const outcome = await run();

    expect(outcome).toMatchObject({
      status: 'marker-written',
      written: {
        marker: { createdAt: CREATED_AT, safety: 'folder' },
        safetyBackupConnection: null,
        protection: { missingFiles: null, protectedFolders: [], warnings: [] },
      },
    });
    expect(markerOnDisk().safety).toBe('folder');
    expect(questions['no-handle'].mock.calls).toEqual([[NO_HANDLE_OFFER]]);
    expect(questions.unreadable).not.toHaveBeenCalled();
    expect(disk.kind(PENDING_ZIP)).toBe('missing');
    // Its own way to the marker: the note of the blocked restore is none of its business.
    expect(blockedNote.end).not.toHaveBeenCalled();
  });

  it('keeps the data lock, with writes blocked, while the user is asked', async () => {
    safetyBackup.mockImplementation(endR8(NO_HANDLE_OFFER));
    let locked: boolean | null = null;
    questions['no-handle'].mockImplementation(() => {
      locked = lock.writesBlocked();
      return Promise.resolve(true);
    });

    await run();

    expect(locked).toBe(true);
  });

  it('tells the caller that R9 starts before the manual backups are protected', async () => {
    safetyBackup.mockImplementation(endR8(NO_HANDLE_OFFER));
    const list = files.list;
    files = {
      ...files,
      list: (path) => {
        if (path.startsWith(`${DOC}/backups`)) log.push('protect');
        return list(path);
      },
    };
    disk.addDirectory(`${DOC}/backups/manual`);

    await run();

    expect(log.indexOf('committing')).toBeGreaterThan(-1);
    expect(log.indexOf('committing')).toBeLessThan(log.indexOf('protect'));
  });

  describe('after an offer because of unreadable data', () => {
    beforeEach(() => {
      safetyBackup.mockImplementation(endR8(CHOSEN_OFFER));
    });

    it('reaches the marker only through commitChosenFolder: the note ends first', async () => {
      const outcome = await run();

      expect(outcome).toMatchObject({ status: 'marker-written' });
      expect(questions.unreadable.mock.calls).toEqual([[CHOSEN_OFFER]]);
      expect(log.indexOf('end note')).toBeGreaterThan(log.indexOf('committing'));
      expect(log.indexOf('end note')).toBeLessThan(log.indexOf('create marker'));
      expect(markerOnDisk().safety).toBe('folder');
    });

    it('writes no marker next to a pending.zip.partial of someone else, which stays', async () => {
      // After R0, whose cleanup would have dealt with it; R8 can leave one it could not delete.
      let before: unknown = null;
      safetyBackup.mockImplementation(() => {
        disk.addFile(PENDING_PARTIAL, FOREIGN_BYTES);
        before = documents().filter(([path]) => !path.startsWith('restore-staging'));
        return endR8(CHOSEN_OFFER)();
      });

      const outcome = await run();

      expect(outcome).toMatchObject({ status: 'failed', step: 'R9' });
      expect(documents()).toEqual(before);
      expect(reports.map(({ step }) => step)).toEqual(['R9-pending-taken']);
      // The next R8 in this process offers the way again.
      expect(blockedNote.write).toHaveBeenCalledWith(UNREADABLE.kind);
      expect(blockedNote.rememberOutlived).toHaveBeenCalledWith(UNREADABLE.kind);
    });

    it('does not offer the way again once a restart is needed', async () => {
      safetyBackup.mockImplementation(() => {
        disk.addFile(MARKER, FOREIGN_BYTES);
        return endR8(CHOSEN_OFFER)();
      });

      const outcome = await run();

      expect(outcome).toMatchObject({ status: 'restart-required', cause: 'earlier-restore' });
      expect(blockedNote.write).not.toHaveBeenCalled();
      expect(blockedNote.rememberOutlived).not.toHaveBeenCalled();
    });
  });
});

/** How a run ends before the marker, set up by `arrange`; `expected` is its outcome. */
type EndBeforeMarker = readonly [string, () => Signal | void, Partial<Outcome>];

const FAILED_PREPARATION: RestorePreparationOutcome = {
  status: 'failed',
  failure: PREPARATION_FAILURE,
  connectionMayBeOpen: false,
};

/** R1–R7 that end as `outcome`, with their own staging deleted. */
const endPreparation = (outcome: RestorePreparationOutcome) => () => {
  log.push('R1-R7');
  return Promise.resolve(outcome);
};

const ENDS: readonly EndBeforeMarker[] = [
  ['R0 refuses', () => void releaseDatabase(scope), { status: 'refused' }],
  ['R0 is cancelled', () => abort.abort(), { status: 'cancelled' }],
  [
    'R1–R7 fail',
    () => void prepare.mockImplementation(endPreparation(FAILED_PREPARATION)),
    { status: 'failed', step: 'R1-R7', failure: PREPARATION_FAILURE },
  ],
  [
    'R1–R7 are cancelled',
    () =>
      void prepare.mockImplementation(
        endPreparation({ status: 'cancelled', connectionMayBeOpen: false }),
      ),
    { status: 'cancelled' },
  ],
  [
    'the cancel comes as R1–R7 end',
    () =>
      void prepare.mockImplementation(() => {
        abort.abort();
        return stage();
      }),
    { status: 'cancelled' },
  ],
  [
    'R8 fails',
    () =>
      void safetyBackup.mockImplementation(endR8({ status: 'failed', failure: BACKUP_FAILURE })),
    {
      status: 'failed',
      step: 'R8',
      failure: BACKUP_FAILURE,
      unreadable: null,
      restartFirst: false,
    },
  ],
  [
    'R8 fails on data it cannot read',
    () =>
      void safetyBackup.mockImplementation(
        endR8({
          status: 'failed',
          failure: BACKUP_FAILURE,
          unreadable: UNREADABLE,
          restartFirst: true,
        }),
      ),
    { status: 'failed', step: 'R8', unreadable: UNREADABLE, restartFirst: true },
  ],
  [
    'R8 is cancelled',
    () => void safetyBackup.mockImplementation(endR8({ status: 'cancelled' })),
    { status: 'cancelled' },
  ],
  [
    'the cancel comes as R8 ends, with a connection of its own',
    () =>
      void safetyBackup.mockImplementation(() => {
        abort.abort();
        return backUp(ownConnection);
      }),
    { status: 'cancelled' },
  ],
  [
    'the user says no to the folder fallback',
    () => {
      safetyBackup.mockImplementation(endR8(NO_HANDLE_OFFER));
      questions['no-handle'].mockImplementation(() => Promise.resolve(false));
    },
    { status: 'folder-fallback-declined', offer: NO_HANDLE_OFFER },
  ],
  [
    'the user says no to keeping unreadable data as a folder',
    () => {
      safetyBackup.mockImplementation(endR8(CHOSEN_OFFER));
      questions.unreadable.mockImplementation(() => Promise.resolve(false));
    },
    { status: 'folder-fallback-declined', offer: CHOSEN_OFFER },
  ],
  [
    'the question of the folder fallback fails',
    () => {
      safetyBackup.mockImplementation(endR8(NO_HANDLE_OFFER));
      questions['no-handle'].mockImplementation(() => Promise.reject(new Error('test: dialog')));
    },
    { status: 'folder-fallback-declined', offer: NO_HANDLE_OFFER },
  ],
  [
    'the cancel comes while the user is asked',
    () => {
      safetyBackup.mockImplementation(endR8(CHOSEN_OFFER));
      questions.unreadable.mockImplementation(() => {
        abort.abort();
        return Promise.resolve(true);
      });
    },
    { status: 'cancelled' },
  ],
  [
    'the cancel comes between the "yes" and R9',
    () => {
      safetyBackup.mockImplementation(endR8(NO_HANDLE_OFFER));
      const signal = cancelledAfterAnswer();
      questions['no-handle'].mockImplementation(() => {
        signal.answer();
        return Promise.resolve(true);
      });
      return signal;
    },
    { status: 'cancelled' },
  ],
  [
    'R9 fails after a safety backup',
    () => {
      markerFailures.add('create');
      safetyBackup.mockImplementation(() => backUp(ownConnection));
    },
    { status: 'failed', step: 'R9', failure: MARKER_NOT_WRITTEN },
  ],
  [
    'R9 fails on the folder way',
    () => {
      markerFailures.add('write');
      safetyBackup.mockImplementation(endR8(NO_HANDLE_OFFER));
    },
    { status: 'failed', step: 'R9', failure: MARKER_NOT_WRITTEN },
  ],
];

describe('every end before the marker', () => {
  it.each(ENDS)(
    'leaves the document directory as it was if %s',
    async (_label, arrange, expected) => {
      const before = documents();
      const signal = arrange() ?? undefined;

      const outcome = await run(signal);

      expect(outcome).toMatchObject(expected);
      // `data/` and `safety.zip` as they were, and neither a staging nor a pending.zip nor a marker.
      expect(documents()).toEqual(before);
      expect(afterMarker).not.toHaveBeenCalled();
      expect(latch.held).toBe(false);
      expectLocksFree();
      // The start of the app is still the one in the slot: a new run may begin.
      expect(heldDatabase(scope)?.status.kind ?? 'none').not.toBe('failed');
    },
  );

  it('closes the connection of R8 before it deletes the staging and pending.zip', async () => {
    safetyBackup.mockImplementation(() => backUp(ownConnection));
    markerFailures.add('create');
    let leftAtClose: string[] | null = null;
    ownConnection.close.mockImplementation(() => {
      leftAtClose = [STAGING, PENDING_ZIP].filter((path) => disk.kind(path) !== 'missing');
    });

    await run();

    expect(ownConnection.close).toHaveBeenCalledTimes(1);
    expect(leftAtClose).toEqual([STAGING, PENDING_ZIP]);
  });

  it('says that a cancel still counts only until R9 starts', async () => {
    safetyBackup.mockImplementation(() => {
      abort.abort();
      return backUp();
    });

    expect(await run()).toEqual({ status: 'cancelled' });

    expect(onCommitting).not.toHaveBeenCalled();
    expect(log).not.toContain('create marker');
  });

  it('never ends as cancelled once R9 started, whatever the signal says then', async () => {
    onCommitting.mockImplementation(() => abort.abort());

    const outcome = await run();

    expect(outcome.status).toBe('marker-written');
    expect(disk.kind(MARKER)).toBe('file');
  });

  it('reports a cancel during R9 that fails as the failure it is', async () => {
    onCommitting.mockImplementation(() => abort.abort());
    markerFailures.add('rename');

    expect(await run()).toMatchObject({ status: 'failed', step: 'R9' });
    expect(disk.kind(MARKER)).toBe('missing');
  });

  it('keeps what was protected in the result of a failed R9', async () => {
    markerFailures.add('create');

    expect(await run()).toMatchObject({
      status: 'failed',
      step: 'R9',
      protection: { missingFiles: 2, protectedFolders: [PROTECTED_FOLDER] },
    });
  });

  it.each([
    ['pending.zip', PENDING_ZIP],
    ['pending.zip.partial', PENDING_PARTIAL],
  ])('leaves a %s that this run did not write', async (_name, path) => {
    const before = documents();
    // It appears after R0, whose cleanup would have set it aside; R8 then refuses its names.
    safetyBackup.mockImplementation(() => {
      disk.addFile(path, FOREIGN_BYTES);
      return endR8({ status: 'failed', failure: TARGET_EXISTS })();
    });

    expect(await run()).toMatchObject({ status: 'failed', step: 'R8', failure: TARGET_EXISTS });

    const name = path.slice(DOC.length + 1);
    expect(documents().filter(([entry]) => entry !== name)).toEqual(before);
    expect(disk.bytesOf(path)).toEqual(FOREIGN_BYTES);
  });

  it('leaves a pending.zip.partial of someone else when it deletes its own pending.zip', async () => {
    markerFailures.add('create');
    safetyBackup.mockImplementation(() => {
      disk.addFile(PENDING_PARTIAL, FOREIGN_BYTES);
      return backUp();
    });

    await run();

    expect(disk.kind(PENDING_ZIP)).toBe('missing');
    expect(disk.bytesOf(PENDING_PARTIAL)).toEqual(FOREIGN_BYTES);
  });

  it.each([
    ['restore-staging/', 'removeDirectory', STAGING, 'restore-staging-cleanup'],
    ['pending.zip', 'removeFile', PENDING_ZIP, PENDING_ZIP_CLEANUP_STEP],
  ] as const)(
    'only reports a %s it cannot delete, and deletes the rest',
    async (_name, operation, path, step) => {
      markerFailures.add('create');
      disk.failOn(operation, path);

      expect(await run()).toMatchObject({ status: 'failed', step: 'R9' });

      expect(reports.map((entry) => entry.step)).toEqual(['R9-create', step]);
      expect([STAGING, PENDING_ZIP].filter((entry) => disk.kind(entry) !== 'missing')).toEqual([
        path,
      ]);
      expect(disk.bytesOf(SAFETY_ZIP)).toEqual(SAFETY_BYTES);
    },
  );
});

describe('a retry', () => {
  it('is a run of its own, with its own R0, and leaves no folder per try', async () => {
    const before = documents();
    markerFailures.add('create');

    for (let attempt = 0; attempt < 3; attempt += 1) {
      disk.addFile(LEFTOVER);
      expect(await run()).toMatchObject({ status: 'failed', step: 'R9' });
      expect(documents()).toEqual(before);
    }
    markerFailures.clear();
    disk.addFile(LEFTOVER);
    expect((await run()).status).toBe('marker-written');

    expect(log.filter((entry) => entry === 'R0')).toHaveLength(4);
    expect(prepare).toHaveBeenCalledTimes(4);
    expect(disk.entries().filter((path) => path.startsWith('data.'))).toEqual([]);
  });
});

describe('an end that needs a full restart of the app', () => {
  /** Nothing starts in this process any more: not a retry, and nothing else that opens the data. */
  async function expectNoNewRun(): Promise<void> {
    expectSlotLocked();
    expectLocksFree();
    prepare.mockClear();
    abort = new AbortController();
    expect(await run()).toEqual({ status: 'refused', reason: 'restart-required' });
    expect(prepare).not.toHaveBeenCalled();
  }

  it.each([
    ['failed', { status: 'failed', failure: PREPARATION_FAILURE, connectionMayBeOpen: true }],
    ['was cancelled', { status: 'cancelled', connectionMayBeOpen: true }],
  ] as const)(
    'keeps the staging if R1–R7 %s with a check connection that may be open',
    async (_label, ended) => {
      prepare.mockImplementation(async () => {
        await stage();
        return ended;
      });

      expect(await run()).toEqual({
        status: 'restart-required',
        cause: 'check-connection',
        protection: null,
      });

      expect(disk.kind(STAGED_DATABASE)).toBe('file');
      expect(safetyBackup).not.toHaveBeenCalled();
      await expectNoNewRun();
      // R0 of that run did not set the folder aside under the connection either.
      expect(disk.kind(STAGED_DATABASE)).toBe('file');
    },
  );

  it('locks the slot before the data lock is free if R8 left a connection open', async () => {
    safetyBackup.mockImplementation(
      endR8({
        status: 'restart-required',
        ended: { status: 'failed', failure: BACKUP_FAILURE },
        connection: ownConnection,
      }),
    );
    const before = documents();
    let lockedWhenFree: unknown = null;
    const outcome = run();
    const next = lock.runExclusive(
      () => {
        lockedWhenFree = heldDatabase(scope)?.status;
        return Promise.resolve();
      },
      { blocksWrites: false },
    );

    expect(await outcome).toEqual({
      status: 'restart-required',
      cause: 'safety-backup-connection',
      protection: null,
    });
    await next;

    expect(lockedWhenFree).toMatchObject(LOCKED);
    // Its connection is on `data/home.db`, so the staging can go.
    expect(documents()).toEqual(before);
    await expectNoNewRun();
  });

  it.each([
    ['a cancel', () => abort.abort(), null],
    [
      'a failed R9',
      () => markerFailures.add('create'),
      { missingFiles: 2, protectedFolders: [PROTECTED_FOLDER] },
    ],
  ])(
    'follows %s if the connection of R8 cannot be shown closed',
    async (_label, end, protection) => {
      const before = documents();
      ownConnection.close.mockImplementation(() => {
        // A driver error can carry a path in its `name` as well: only fixed names are reported.
        throw Object.assign(new Error('test: /secret/path'), { name: '/secret/path/home.db' });
      });
      safetyBackup.mockImplementation(() => {
        end();
        return backUp(ownConnection);
      });

      const outcome = await run();

      expect(outcome).toMatchObject({
        status: 'restart-required',
        cause: 'safety-backup-connection',
        protection,
      });
      expect(reports.at(-1)).toEqual({ name: 'Error', code: 'error', step: 'R8-close' });
      expect(documents()).toEqual(before);
      await expectNoNewRun();
    },
  );

  it('deletes nothing if the marker may exist', async () => {
    safetyBackup.mockImplementation(() => backUp(ownConnection));
    markerFailures.add('rename-landed');

    const outcome = await run();

    expect(outcome).toMatchObject({
      status: 'restart-required',
      cause: 'marker-may-exist',
      protection: { missingFiles: 2 },
    });
    expect(disk.kind(MARKER)).toBe('file');
    expect(disk.kind(STAGED_DATABASE)).toBe('file');
    expect(disk.kind(PENDING_ZIP)).toBe('file');
    // Closing is no delete: the connection of R8 ends here, since no R10 follows in this process.
    expect(ownConnection.close).toHaveBeenCalledTimes(1);
    expect(afterMarker).not.toHaveBeenCalled();
    expect(latch.held).toBe(true);
    await expectNoNewRun();
    expect(disk.kind(STAGED_DATABASE)).toBe('file');
  });

  it.each([
    ['the latch is held by an earlier run', () => void latch.load().acquire(), []],
    ['an earlier restore left its marker', () => disk.addFile(MARKER, FOREIGN_BYTES), [MARKER]],
    [
      'nobody can tell whether an earlier restore left its marker',
      () => disk.failOn('kind', MARKER),
      [],
    ],
  ])('takes its own files back if %s', async (_label, arrange, added) => {
    const before = documents();
    safetyBackup.mockImplementation(() => {
      arrange();
      return backUp(ownConnection);
    });

    const outcome = await run();

    expect(outcome).toMatchObject({
      status: 'restart-required',
      cause: 'earlier-restore',
      protection: { missingFiles: 2 },
    });
    // The staging and its own pending.zip are gone; a marker of someone else is never deleted.
    expect(disk.entries().filter((path) => !before.some(([entry]) => entry === path))).toEqual(
      added.map((path) => path.slice(DOC.length + 1)),
    );
    expect(disk.bytesOf(SAFETY_ZIP)).toEqual(SAFETY_BYTES);
    expect(ownConnection.close).toHaveBeenCalledTimes(1);
    expect(latch.held).toBe(true);
    expectSlotLocked();
    expectLocksFree();
  });

  it.each([
    [
      'R1–R7',
      () =>
        void prepare.mockImplementation(async () => {
          await stage();
          throw new Error('test: bug');
        }),
    ],
    [
      'R8',
      () => void safetyBackup.mockImplementation(() => Promise.reject(new Error('test: bug'))),
    ],
  ])('deletes nothing if %s throw what no contract names', async (_step, arrange) => {
    arrange();

    expect(await run()).toEqual({
      status: 'restart-required',
      cause: 'unexpected',
      protection: null,
    });

    expect(reports).toEqual([
      { name: 'RestoreStepUnexpectedError', code: 'restoreStepUnexpected', step: 'R1-R9' },
    ]);
    expect(disk.kind(STAGED_DATABASE)).toBe('file');
    expect(disk.bytesOf(`${DOC}/data/home.db`)).toEqual(LIVE_BYTES);
    await expectNoNewRun();
  });

  /** A signal whose look right after R8 throws, once: what no contract names, with R8's connection open. */
  function throwingAfterR8(): Signal & { arm(): void } {
    let armed = false;
    return {
      arm: () => {
        armed = true;
      },
      get aborted(): boolean {
        if (!armed) return false;
        armed = false;
        throw new Error('test: bug');
      },
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    };
  }

  it('closes the connection of R8 after an unexpected error, and still deletes nothing', async () => {
    const signal = throwingAfterR8();
    safetyBackup.mockImplementation(() => {
      signal.arm();
      return backUp(ownConnection);
    });

    expect(await run(signal)).toEqual({
      status: 'restart-required',
      cause: 'unexpected',
      protection: null,
    });

    // Closing is no delete.
    expect(ownConnection.close).toHaveBeenCalledTimes(1);
    expect(reports).toEqual([
      { name: 'RestoreStepUnexpectedError', code: 'restoreStepUnexpected', step: 'R1-R9' },
    ]);
    expect(disk.kind(STAGED_DATABASE)).toBe('file');
    expect(disk.kind(PENDING_ZIP)).toBe('file');
    expect(disk.kind(MARKER)).toBe('missing');
    await expectNoNewRun();
  });

  it.each<[string, () => Signal | undefined]>([
    [
      'after an unexpected error',
      () => {
        const signal = throwingAfterR8();
        safetyBackup.mockImplementation(() => {
          signal.arm();
          return backUp(ownConnection);
        });
        return signal;
      },
    ],
    [
      'if the marker may exist',
      () => {
        markerFailures.add('rename-landed');
        safetyBackup.mockImplementation(() => backUp(ownConnection));
        return undefined;
      },
    ],
  ])('locks the slot before it closes the connection of R8 %s', async (_label, arrange) => {
    const signal = arrange();
    let slotAtClose: unknown = null;
    ownConnection.close.mockImplementation(() => {
      slotAtClose = heldDatabase(scope)?.status;
    });

    expect(await run(signal)).toMatchObject({ status: 'restart-required' });

    // Whatever closing does, nothing can open `data/home.db` in this process any more.
    expect(slotAtClose).toMatchObject(LOCKED);
  });

  it('reports a connection of R8 that cannot be closed after an unexpected error', async () => {
    const signal = throwingAfterR8();
    ownConnection.close.mockImplementation(() => {
      throw new DatabaseError({ code: 'rollback-failed' });
    });
    safetyBackup.mockImplementation(() => {
      signal.arm();
      return backUp(ownConnection);
    });

    expect(await run(signal)).toMatchObject({ status: 'restart-required', cause: 'unexpected' });

    expect(reports).toEqual([
      { name: 'RestoreStepUnexpectedError', code: 'restoreStepUnexpected', step: 'R1-R9' },
      { name: 'DatabaseError', code: 'rollback-failed', step: 'R8-close' },
    ]);
    expect(disk.kind(STAGED_DATABASE)).toBe('file');
    expect(disk.kind(PENDING_ZIP)).toBe('file');
    await expectNoNewRun();
  });
});
