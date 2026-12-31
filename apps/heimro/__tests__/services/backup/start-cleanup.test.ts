import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

import { createDataLock, type DataLock } from '../../../services/backup/data-lock';
import { runDataOperation } from '../../../services/backup/data-operation';
import {
  LeftoverCleanupFailedError,
  type LeftoverCleanupResult,
} from '../../../services/backup/leftover-cleanup';
import type { InterruptedRestoreNotice } from '../../../services/backup/restore-notice';
import {
  CameraCleanupFailedError,
  describeStartCleanupError,
  DeviceBackupExclusionAtStartError,
  FIRST_SCREEN_WAIT_CAP_MS,
  firstScreenSignal,
  ImageManipulatorCleanupFailedError,
  ImagePickerCleanupFailedError,
  PhotoPipelineCleanupFailedError,
  PickedCopiesAtStartError,
  runStartCleanup,
  SharedBackupAtStartError,
  STAGING_LOOK_CAP_MS,
  type FirstScreenSignal,
  startCleanupEnded,
  startCleanupOnce,
  SupportDataAtStartError,
  type StartCleanupOptions,
  type StartCleanupOutcome,
  type StartCleanupScope,
} from '../../../services/backup/start-cleanup';
import {
  StartCleanupGuardError,
  type GuardFile,
} from '../../../services/backup/start-cleanup-guard';
import {
  DocumentCopiesCleanupFailedError,
  DocumentGrantsRevokeFailedError,
  DocumentOutFolderUnexpectedError,
  removeDocumentCopies as emptyDocumentOut,
} from '../../../services/documents/document-copies';
import type { ReportDeviceBackup } from '../../../services/files/backup-exclusion';
import { createCaptureLock, type CaptureLock } from '../../../services/photos/capture-lock';
import { processCapturedPhoto } from '../../../services/photos/photo-pipeline';
import {
  emptyCameraFolder,
  emptyImageManipulatorFolder,
  emptyImagePickerFolder,
  emptyPhotoPipelineFolder,
  PipelineFolderUnexpectedError,
} from '../../../services/photos/photo-pipeline-cleanup';
import { createFakeLeftoverFiles } from '../../../test-support/fake-leftover-files';
import {
  createFakePipelineFolderFiles,
  type FakePipelineFolderFiles,
} from '../../../test-support/fake-pipeline-folder-files';

const BUILD = '1.4.0';
const SECRET = '/private/var/mobile/Containers/Data/secret';

/** An in-memory guard file. */
interface FakeGuardFile extends GuardFile {
  text: string | null;
}

function createFakeGuardFile(text: string | null = null): FakeGuardFile {
  const fake: FakeGuardFile = {
    text,
    read: () => fake.text,
    create: (content) => {
      if (fake.text !== null) throw new Error('exists');
      fake.text = content;
    },
    remove: () => {
      fake.text = null;
    },
  };
  return fake;
}

/** Lets every pending promise callback run, also under fake timers. */
async function settle(): Promise<void> {
  for (let round = 0; round < 10; round += 1) await Promise.resolve();
}

describe('runStartCleanup', () => {
  let lock: DataLock;
  let guardFile: FakeGuardFile;
  let markShown: () => void;
  let firstScreenShown: Promise<void>;
  let runLeftoverCleanup: jest.Mock<(report: (error: unknown) => void) => LeftoverCleanupResult>;
  let reportError: jest.Mock<(error: unknown) => void>;
  let normalStart: boolean;
  let documentNames: string[];
  let raiseRestoreNotice: jest.Mock<(notice: InterruptedRestoreNotice) => void>;
  let stagingMayHoldEntries: jest.Mock<() => Promise<boolean>>;
  let openDataMayBeRestored: jest.Mock<() => boolean>;
  let removeSupportData: jest.Mock<() => void>;
  let captureLock: CaptureLock;
  let emptyPhotoPipeline: jest.Mock<() => void>;
  let emptyImagePicker: jest.Mock<() => void>;
  let emptyCamera: jest.Mock<() => void>;
  let emptyImageManipulator: jest.Mock<() => void>;
  let removeSharedBackups: jest.Mock<() => void>;
  let removeDocumentCopies: jest.Mock<(report: (error: unknown) => void) => void>;
  let emptyPickedCopies: jest.Mock<() => void>;
  let endRestoreBlockedNote: jest.Mock<() => void>;
  let excludeFromDeviceBackup: jest.Mock<(report: ReportDeviceBackup) => void>;

  /** The options of a normal start whose first screen shows once `markShown` is called. */
  function options(overrides: Partial<StartCleanupOptions> = {}): StartCleanupOptions {
    return {
      lock,
      firstScreenShown,
      normalStart: () => normalStart,
      guardFile,
      build: () => BUILD,
      documentNames: () => documentNames,
      restoreUndone: () => false,
      stagingMayHoldEntries,
      openDataMayBeRestored,
      raiseRestoreNotice,
      removeSupportData,
      captureLock,
      emptyPhotoPipeline,
      emptyImagePicker,
      emptyCamera,
      emptyImageManipulator,
      removeSharedBackups,
      removeDocumentCopies,
      emptyPickedCopies,
      endRestoreBlockedNote,
      runLeftoverCleanup,
      excludeFromDeviceBackup,
      reportError,
      ...overrides,
    };
  }

  beforeEach(() => {
    jest.useFakeTimers();
    lock = createDataLock();
    guardFile = createFakeGuardFile();
    firstScreenShown = new Promise<void>((resolve) => {
      markShown = resolve;
    });
    runLeftoverCleanup = jest.fn<(report: (error: unknown) => void) => LeftoverCleanupResult>(
      () => {
        // While the cleanup runs, the guard records this attempt.
        expect(guardFile.text).toBe(JSON.stringify({ build: BUILD, attempts: 1 }));
        return 'done';
      },
    );
    reportError = jest.fn<(error: unknown) => void>();
    normalStart = true;
    documentNames = ['data'];
    raiseRestoreNotice = jest.fn<(notice: InterruptedRestoreNotice) => void>();
    stagingMayHoldEntries = jest.fn(async () => false);
    openDataMayBeRestored = jest.fn(() => false);
    removeSupportData = jest.fn<() => void>(() => {
      // While the support data is removed, the guard records this attempt (ADR-0025 §5).
      expect(guardFile.text).toBe(JSON.stringify({ build: BUILD, attempts: 1 }));
    });
    captureLock = createCaptureLock();
    excludeFromDeviceBackup = jest.fn<(report: ReportDeviceBackup) => void>();
    emptyPhotoPipeline = jest.fn<() => void>(() => {
      // Step 1a runs behind the guard and holds the capture lock (ADR-0027 §8).
      expect(guardFile.text).toBe(JSON.stringify({ build: BUILD, attempts: 1 }));
      expect(captureLock.isBusy()).toBe(true);
    });
    emptyImagePicker = jest.fn<() => void>(() => {
      expect(guardFile.text).toBe(JSON.stringify({ build: BUILD, attempts: 1 }));
      expect(captureLock.isBusy()).toBe(true);
    });
    emptyCamera = jest.fn<() => void>(() => {
      expect(guardFile.text).toBe(JSON.stringify({ build: BUILD, attempts: 1 }));
      expect(captureLock.isBusy()).toBe(true);
    });
    emptyImageManipulator = jest.fn<() => void>(() => {
      expect(guardFile.text).toBe(JSON.stringify({ build: BUILD, attempts: 1 }));
      expect(captureLock.isBusy()).toBe(true);
    });
    removeSharedBackups = jest.fn<() => void>(() => {
      // Step 1b runs behind the guard and under the data lock (ADR-0044).
      expect(guardFile.text).toBe(JSON.stringify({ build: BUILD, attempts: 1 }));
      expect(lock.isBusy()).toBe(true);
    });
    removeDocumentCopies = jest.fn<(report: (error: unknown) => void) => void>(() => {
      // Step 1b runs behind the guard and under the data lock (ADR-0060 §8).
      expect(guardFile.text).toBe(JSON.stringify({ build: BUILD, attempts: 1 }));
      expect(lock.isBusy()).toBe(true);
    });
    emptyPickedCopies = jest.fn<() => void>(() => {
      // Step 1b runs behind the guard and under the data lock (ADR-0044).
      expect(guardFile.text).toBe(JSON.stringify({ build: BUILD, attempts: 1 }));
      expect(lock.isBusy()).toBe(true);
    });
    endRestoreBlockedNote = jest.fn<() => void>(() => {
      // Step 1c runs behind the guard and under the data lock (ADR-0052, addendum point 4).
      expect(guardFile.text).toBe(JSON.stringify({ build: BUILD, attempts: 1 }));
      expect(lock.isBusy()).toBe(true);
    });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  describe('when it starts', () => {
    it('takes the lock at once but does nothing before the first screen was shown', async () => {
      const run = runStartCleanup(options());
      await settle();

      expect(lock.isBusy()).toBe(true);
      expect(removeSupportData).not.toHaveBeenCalled();
      expect(runLeftoverCleanup).not.toHaveBeenCalled();
      expect(guardFile.text).toBeNull();

      markShown();

      await expect(run).resolves.toBe('done');
      expect(runLeftoverCleanup).toHaveBeenCalledTimes(1);
      expect(lock.isBusy()).toBe(false);
      expect(jest.getTimerCount()).toBe(0);
    });

    it('starts after the wait cap when the signal never comes, then releases the lock', async () => {
      const run = runStartCleanup(options());

      await jest.advanceTimersByTimeAsync(FIRST_SCREEN_WAIT_CAP_MS - 1);
      expect(runLeftoverCleanup).not.toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(1);

      await expect(run).resolves.toBe('done');
      expect(FIRST_SCREEN_WAIT_CAP_MS).toBe(5_000);
      expect(lock.isBusy()).toBe(false);
    });

    it('counts the wait cap from when it got the lock, not from when it asked', async () => {
      let releaseEarlier: () => void = () => undefined;
      const earlier = lock.runExclusive(
        () =>
          new Promise<void>((resolve) => {
            releaseEarlier = resolve;
          }),
        { blocksWrites: false },
      );
      const run = runStartCleanup(options());

      await jest.advanceTimersByTimeAsync(FIRST_SCREEN_WAIT_CAP_MS);
      expect(runLeftoverCleanup).not.toHaveBeenCalled();

      releaseEarlier();
      await earlier;
      await jest.advanceTimersByTimeAsync(FIRST_SCREEN_WAIT_CAP_MS);

      await expect(run).resolves.toBe('done');
    });

    it('does not block writes while it holds the lock', async () => {
      const run = runStartCleanup(options());
      await settle();

      expect(lock.writesBlocked()).toBe(false);

      markShown();
      await run;
    });
  });

  describe('never at the same time as a backup or restore', () => {
    it.each(['backup', 'restore'] as const)(
      'lets a %s asked for during the run wait until the run has ended',
      async (kind) => {
        const order: string[] = [];
        runLeftoverCleanup.mockImplementation(() => {
          order.push('start cleanup');
          return 'done';
        });
        const run = runStartCleanup(options());
        const operation = runDataOperation(
          {
            kind,
            lock,
            heldStart: () => undefined,
            cleanup: {
              files: createFakeLeftoverFiles(),
              now: () => 1,
              reportError: () => order.push('operation cleanup error'),
              snapshotWritesSettled: () => true,
            },
          },
          async () => {
            order.push(kind);
          },
        );
        await settle();
        expect(order).toEqual([]);

        markShown();
        await run;
        await operation;

        expect(order).toEqual(['start cleanup', kind]);
      },
    );

    it('waits for a backup that holds the lock before it starts', async () => {
      const order: string[] = [];
      let finishBackup: () => void = () => undefined;
      const backup = lock.runExclusive(
        () =>
          new Promise<void>((resolve) => {
            order.push('backup started');
            finishBackup = () => {
              order.push('backup ended');
              resolve();
            };
          }),
        { blocksWrites: false },
      );
      runLeftoverCleanup.mockImplementation(() => {
        order.push('start cleanup');
        return 'done';
      });
      markShown();
      const run = runStartCleanup(options());
      await settle();
      expect(order).toEqual(['backup started']);

      finishBackup();
      await backup;
      await run;

      expect(order).toEqual(['backup started', 'backup ended', 'start cleanup']);
    });
  });

  describe('on a start that is not a normal start', () => {
    it('skips the leftover cleanup, so nothing is renamed or deleted', async () => {
      normalStart = false;
      markShown();

      await expect(runStartCleanup(options())).resolves.toBe('not-a-normal-start');

      expect(runLeftoverCleanup).not.toHaveBeenCalled();
      expect(guardFile.text).toBeNull();
      expect(reportError).not.toHaveBeenCalled();
    });

    it('still removes the support data, behind the guard (ADR-0025 §1, step 1)', async () => {
      normalStart = false;
      markShown();

      await expect(runStartCleanup(options())).resolves.toBe('not-a-normal-start');

      expect(removeSupportData).toHaveBeenCalledTimes(1);
      expect(guardFile.text).toBeNull();
    });
  });

  describe('removing the support data (ADR-0025 §1, step 1)', () => {
    it('runs on every start before the leftover cleanup', async () => {
      markShown();

      await expect(runStartCleanup(options())).resolves.toBe('done');

      expect(removeSupportData).toHaveBeenCalledTimes(1);
      expect(removeSupportData.mock.invocationCallOrder[0]).toBeLessThan(
        runLeftoverCleanup.mock.invocationCallOrder[0] ?? 0,
      );
    });

    it('runs before the data-folder check is read, so a throwing check cannot skip it', async () => {
      markShown();

      const outcome = await runStartCleanup(
        options({
          normalStart: () => {
            throw new Error('no status');
          },
        }),
      );

      expect(outcome).toBe('failed');
      expect(removeSupportData).toHaveBeenCalledTimes(1);
    });

    it('reports a failure with fixed identifiers only and still runs the leftover cleanup', async () => {
      const cause = new Error(`${SECRET}: FileStat unavailable`);
      removeSupportData.mockImplementation(() => {
        throw cause;
      });
      markShown();

      await expect(runStartCleanup(options())).resolves.toBe('done');

      expect(runLeftoverCleanup).toHaveBeenCalledTimes(1);
      expect(reportError).toHaveBeenCalledTimes(1);
      const reported = reportError.mock.calls[0]?.[0];
      expect(reported).toBeInstanceOf(SupportDataAtStartError);
      expect((reported as SupportDataAtStartError).cause).toBe(cause);
      expect((reported as SupportDataAtStartError).message).not.toContain('/');
      expect(guardFile.text).toBeNull();
    });

    it('is not done when the guard skips the run', async () => {
      guardFile.text = JSON.stringify({ build: BUILD, attempts: 2 });
      markShown();

      await expect(runStartCleanup(options())).resolves.toBe('skipped-by-guard');

      expect(removeSupportData).not.toHaveBeenCalled();
    });
  });

  describe('emptying <cache>/shared-backup/ (ADR-0044, step 1b)', () => {
    it.each([true, false])('runs after step 1a, on a normal start: %s', async (normal) => {
      normalStart = normal;
      markShown();

      await runStartCleanup(options());

      expect(removeSharedBackups).toHaveBeenCalledTimes(1);
      expect(endRestoreBlockedNote).toHaveBeenCalledTimes(1);
      const [step1b = 0] = removeSharedBackups.mock.invocationCallOrder;
      expect(emptyPhotoPipeline.mock.invocationCallOrder[0]).toBeLessThan(step1b);
      const [step2] = runLeftoverCleanup.mock.invocationCallOrder;
      if (normal) expect(step1b).toBeLessThan(step2 ?? 0);
      expect(reportError).not.toHaveBeenCalled();
    });

    it('runs after failed earlier steps, and its own failure skips no other step', async () => {
      const fail = (): void => {
        throw new Error(`${SECRET}: EIO`);
      };
      removeSupportData.mockImplementation(fail);
      emptyPhotoPipeline.mockImplementation(fail);
      removeSharedBackups.mockImplementation(fail);
      markShown();

      await expect(runStartCleanup(options())).resolves.toBe('done');

      expect(removeSharedBackups).toHaveBeenCalledTimes(1);
      expect(runLeftoverCleanup).toHaveBeenCalledTimes(1);
      expect(excludeFromDeviceBackup).toHaveBeenCalledTimes(1);
      expect(guardFile.text).toBeNull();
      const reported = reportError.mock.calls.at(-1)?.[0];
      expect(reported).toBeInstanceOf(SharedBackupAtStartError);
      expect(describeStartCleanupError(reported)).toEqual({
        name: 'SharedBackupAtStartError',
        code: 'sharedBackupAtStartFailed',
        step: 'shared-backup',
      });
    });

    it('is not done when the guard skips the run', async () => {
      guardFile.text = JSON.stringify({ build: BUILD, attempts: 2 });
      markShown();

      await expect(runStartCleanup(options())).resolves.toBe('skipped-by-guard');

      expect(removeSharedBackups).not.toHaveBeenCalled();
    });
  });

  describe('emptying <cache>/document-out/ (ADR-0060 §8, §9 guard 8, step 1b)', () => {
    const CACHE = '/app/Caches';
    const COPIES = `${CACHE}/document-out`;
    const PDF_COPY = `${COPIES}/${'a'.repeat(32)}/Heimro-Rechnung.pdf`;
    const PARTIAL_COPY = `${COPIES}/${'b'.repeat(32)}/Heimro-Vertrag.jpg.partial`;
    const STORED_DOCUMENT =
      '/app/Documents/data/files/document/0194f3a2-7c1e-7abc-8def-0123456789ab.pdf';
    let files: FakePipelineFolderFiles;
    let revokeGrants: jest.Mock<() => void>;

    /** The step over the fake cache with the real link-safe removal. */
    function realStep(): Partial<StartCleanupOptions> {
      return {
        removeDocumentCopies: (report) =>
          emptyDocumentOut({ files, revokeGrants, reportError: report }),
      };
    }

    const fail = (): never => {
      throw new Error(`${SECRET}: EIO`);
    };

    beforeEach(() => {
      files = createFakePipelineFolderFiles(CACHE);
      files.addFile(STORED_DOCUMENT);
      files.addFile(PDF_COPY);
      files.addFile(PARTIAL_COPY);
      revokeGrants = jest.fn<() => void>(() => {
        // The access is taken back while the copies are still there (ADR-0060 §5).
        expect(files.has(PDF_COPY)).toBe(true);
      });
    });

    it.each([true, false])('leaves no copy, on a normal start: %s', async (normal) => {
      normalStart = normal;
      markShown();

      await runStartCleanup(options(realStep()));

      expect(files.has(COPIES)).toBe(false);
      expect(files.has(STORED_DOCUMENT)).toBe(true);
      expect(revokeGrants).toHaveBeenCalledTimes(1);
      expect(reportError).not.toHaveBeenCalled();
    });

    it('runs after shared-backup/ and before steps 1c and 2', async () => {
      markShown();

      await expect(runStartCleanup(options())).resolves.toBe('done');

      const [step = 0] = removeDocumentCopies.mock.invocationCallOrder;
      expect(removeSharedBackups.mock.invocationCallOrder[0]).toBeLessThan(step);
      expect(step).toBeLessThan(endRestoreBlockedNote.mock.invocationCallOrder[0] ?? 0);
      expect(step).toBeLessThan(runLeftoverCleanup.mock.invocationCallOrder[0] ?? 0);
      // The checks inside the default step (guard entered, data lock held) passed.
      expect(reportError).not.toHaveBeenCalled();
    });

    it('runs although shared-backup/ and every step before it failed', async () => {
      for (const step of [
        removeSupportData,
        emptyPhotoPipeline,
        emptyImagePicker,
        emptyCamera,
        emptyImageManipulator,
        removeSharedBackups,
      ]) {
        step.mockImplementation(fail);
      }
      markShown();

      await expect(runStartCleanup(options(realStep()))).resolves.toBe('done');

      expect(files.has(COPIES)).toBe(false);
      expect(reportError).toHaveBeenCalledTimes(6);
    });

    it('reports its failure with fixed identifiers and skips no other step', async () => {
      files.addFile(`${COPIES}/Dachrechnung.pdf`);
      markShown();

      await expect(runStartCleanup(options(realStep()))).resolves.toBe('done');

      expect(files.has(`${COPIES}/Dachrechnung.pdf`)).toBe(true);
      expect(files.has(PDF_COPY)).toBe(false);
      for (const step of [
        removeSupportData,
        emptyPhotoPipeline,
        emptyImagePicker,
        emptyCamera,
        emptyImageManipulator,
        removeSharedBackups,
        endRestoreBlockedNote,
        runLeftoverCleanup,
        excludeFromDeviceBackup,
      ]) {
        expect(step).toHaveBeenCalledTimes(1);
      }
      expect(guardFile.text).toBeNull();
      expect(reportError).toHaveBeenCalledTimes(1);
      const reported = reportError.mock.calls[0]?.[0] as DocumentCopiesCleanupFailedError;
      expect(reported).toBeInstanceOf(DocumentCopiesCleanupFailedError);
      expect(reported.cause).toBeInstanceOf(DocumentOutFolderUnexpectedError);
      expect(reported.message).toBe('deleting the document copies failed');
      expect(describeStartCleanupError(reported)).toEqual({
        name: 'DocumentCopiesCleanupFailedError',
        code: 'documentCopiesCleanupFailed',
        step: 'document-out',
      });
    });

    it('deletes nothing without FileStat, and the later steps still run', async () => {
      files.stat.failOn('lstat', COPIES, new Error(`${SECRET}: FileStat unavailable`));
      markShown();

      await expect(runStartCleanup(options(realStep()))).resolves.toBe('done');

      expect(files.has(PDF_COPY)).toBe(true);
      expect(files.has(PARTIAL_COPY)).toBe(true);
      expect(files.calls).toEqual([]);
      expect(runLeftoverCleanup).toHaveBeenCalledTimes(1);
      const described = reportError.mock.calls.map(([error]) => describeStartCleanupError(error));
      expect(described).toEqual([
        {
          name: 'DocumentCopiesCleanupFailedError',
          code: 'documentCopiesCleanupFailed',
          step: 'document-out',
        },
      ]);
    });

    it('deletes the copies although the read access could not be taken back', async () => {
      revokeGrants.mockImplementation(fail);
      markShown();

      await expect(runStartCleanup(options(realStep()))).resolves.toBe('done');

      expect(files.has(COPIES)).toBe(false);
      expect(reportError.mock.calls).toEqual([[expect.any(DocumentGrantsRevokeFailedError)]]);
      expect(describeStartCleanupError(reportError.mock.calls[0]?.[0])).toEqual({
        name: 'DocumentGrantsRevokeFailedError',
        code: 'documentGrantsRevokeFailed',
        step: 'document-out-grants',
      });
    });

    it('is not done when the guard skips the run', async () => {
      guardFile.text = JSON.stringify({ build: BUILD, attempts: 2 });
      markShown();

      await expect(runStartCleanup(options(realStep()))).resolves.toBe('skipped-by-guard');

      expect(revokeGrants).not.toHaveBeenCalled();
      expect(files.has(PDF_COPY)).toBe(true);
      expect(files.calls).toEqual([]);
    });
  });

  describe('emptying <cache>/DocumentPicker/ (ADR-0044 guard 7, step 1b)', () => {
    it.each([true, false])('runs after document-out/, on a normal start: %s', async (normal) => {
      normalStart = normal;
      markShown();

      await runStartCleanup(options());

      expect(emptyPickedCopies).toHaveBeenCalledTimes(1);
      const [step = 0] = emptyPickedCopies.mock.invocationCallOrder;
      expect(removeDocumentCopies.mock.invocationCallOrder[0]).toBeLessThan(step);
      expect(step).toBeLessThan(endRestoreBlockedNote.mock.invocationCallOrder[0] ?? 0);
      expect(runLeftoverCleanup).toHaveBeenCalledTimes(normal ? 1 : 0);
      expect(reportError).not.toHaveBeenCalled();
    });

    it('runs after failed earlier steps, and its own failure skips no other step', async () => {
      const fail = (): void => {
        throw new Error(`${SECRET}: EIO`);
      };
      removeSharedBackups.mockImplementation(fail);
      removeDocumentCopies.mockImplementation(fail);
      emptyPickedCopies.mockImplementation(fail);
      markShown();

      await expect(runStartCleanup(options())).resolves.toBe('done');

      expect(emptyPickedCopies).toHaveBeenCalledTimes(1);
      expect(endRestoreBlockedNote).toHaveBeenCalledTimes(1);
      expect(runLeftoverCleanup).toHaveBeenCalledTimes(1);
      expect(excludeFromDeviceBackup).toHaveBeenCalledTimes(1);
      expect(guardFile.text).toBeNull();
      const reported = reportError.mock.calls.at(-1)?.[0];
      expect(reported).toBeInstanceOf(PickedCopiesAtStartError);
      expect(describeStartCleanupError(reported)).toEqual({
        name: 'PickedCopiesAtStartError',
        code: 'pickedCopiesAtStartFailed',
        step: 'picked-copies',
      });
    });

    it('is not done when the guard skips the run', async () => {
      guardFile.text = JSON.stringify({ build: BUILD, attempts: 2 });
      markShown();

      await expect(runStartCleanup(options())).resolves.toBe('skipped-by-guard');

      expect(emptyPickedCopies).not.toHaveBeenCalled();
    });
  });

  describe('emptying <cache>/photo-pipeline/ (ADR-0027 §8, step 1a)', () => {
    const CACHE = '/app/Caches';
    const PIPELINE = `${CACHE}/photo-pipeline`;
    const CRASH_ORIGINAL = `${PIPELINE}/3b241101-e2bb-4255-8caf-4136c566a962.heic`;
    const CRASH_OUTPUT = `${PIPELINE}/9f1c2d3e-4a5b-4c6d-8e7f-0123456789ab.jpg`;
    const RUNNING_CAPTURE = `${PIPELINE}/0a1b2c3d-4e5f-4a6b-9c7d-8e9fa0b1c2d3.jpg`;
    const STORED_PHOTO = '/app/Documents/data/files/photo/0194f3a2-7c1e-7abc-8def-0123456789ab.jpg';
    let files: FakePipelineFolderFiles;

    /** Step 1a over the fake cache with the real link-safe removal. */
    function realStep(): Partial<StartCleanupOptions> {
      return { emptyPhotoPipeline: () => emptyPhotoPipelineFolder(files) };
    }

    /** A promise the test settles by hand. */
    function deferred(): { promise: Promise<void>; resolve: () => void } {
      let resolve: () => void = () => undefined;
      const promise = new Promise<void>((res) => {
        resolve = res;
      });
      return { promise, resolve };
    }

    beforeEach(() => {
      files = createFakePipelineFolderFiles(CACHE);
      files.addFile(STORED_PHOTO);
    });

    it('runs on every start after step 1 and before step 2', async () => {
      markShown();

      await expect(runStartCleanup(options())).resolves.toBe('done');

      expect(emptyPhotoPipeline).toHaveBeenCalledTimes(1);
      const [step1a] = emptyPhotoPipeline.mock.invocationCallOrder;
      expect(removeSupportData.mock.invocationCallOrder[0]).toBeLessThan(step1a ?? 0);
      expect(step1a).toBeLessThan(runLeftoverCleanup.mock.invocationCallOrder[0] ?? 0);
      expect(captureLock.isBusy()).toBe(false);
      // The checks inside the default step (guard entered, capture lock held) passed.
      expect(reportError).not.toHaveBeenCalled();
    });

    it('also runs on a start that is not a normal start', async () => {
      normalStart = false;
      markShown();

      await expect(runStartCleanup(options())).resolves.toBe('not-a-normal-start');

      expect(emptyPhotoPipeline).toHaveBeenCalledTimes(1);
    });

    it('leaves no pipeline file and no folder after a crash mid-processing (AC 1)', async () => {
      files.addFile(CRASH_ORIGINAL);
      files.addFile(CRASH_OUTPUT);
      markShown();

      await expect(runStartCleanup(options(realStep()))).resolves.toBe('done');

      expect(files.has(CRASH_ORIGINAL)).toBe(false);
      expect(files.has(CRASH_OUTPUT)).toBe(false);
      expect(files.has(PIPELINE)).toBe(false);
      expect(files.has(STORED_PHOTO)).toBe(true);
      expect(reportError).not.toHaveBeenCalled();
    });

    it.each<[string, () => void]>([
      [
        'skipped by the crash guard',
        () => {
          guardFile.text = JSON.stringify({ build: BUILD, attempts: 2 });
        },
      ],
      [
        'skipped because the guard file cannot be written',
        () => {
          guardFile.create = () => {
            throw new Error('ENOSPC');
          };
        },
      ],
    ])('deletes nothing when the run is %s', async (_label, arrange) => {
      files.addFile(CRASH_ORIGINAL);
      arrange();
      const step = jest.fn(() => emptyPhotoPipelineFolder(files));
      markShown();

      await expect(runStartCleanup(options({ emptyPhotoPipeline: step }))).resolves.toBe(
        'skipped-by-guard',
      );

      expect(step).not.toHaveBeenCalled();
      expect(files.has(CRASH_ORIGINAL)).toBe(true);
      expect(files.calls).toEqual([]);
    });

    it('deletes nothing without FileStat, and steps 1 and 2 still run', async () => {
      files.addFile(CRASH_ORIGINAL);
      files.stat.failOn('lstat', PIPELINE, new Error(`${SECRET}: FileStat unavailable`));
      markShown();

      await expect(runStartCleanup(options(realStep()))).resolves.toBe('done');

      expect(files.has(CRASH_ORIGINAL)).toBe(true);
      expect(files.calls).toEqual([]);
      expect(removeSupportData).toHaveBeenCalledTimes(1);
      expect(runLeftoverCleanup).toHaveBeenCalledTimes(1);
      expect(reportError).toHaveBeenCalledWith(expect.any(PhotoPipelineCleanupFailedError));
      expect(captureLock.isBusy()).toBe(false);
      expect(guardFile.text).toBeNull();
    });

    it('reports a kept entry as its own step error with fixed identifiers, and step 2 still runs', async () => {
      files.addFile(`${PIPELINE}/notes.txt`);
      files.addFile(CRASH_ORIGINAL);
      markShown();

      await expect(runStartCleanup(options(realStep()))).resolves.toBe('done');

      expect(runLeftoverCleanup).toHaveBeenCalledTimes(1);
      expect(reportError).toHaveBeenCalledTimes(1);
      const reported = reportError.mock.calls[0]?.[0] as PhotoPipelineCleanupFailedError;
      expect(reported).toBeInstanceOf(PhotoPipelineCleanupFailedError);
      expect(reported.code).toBe('photoPipelineCleanupFailed');
      expect(reported.step).toBe('photo-pipeline');
      expect(reported.cause).toBeInstanceOf(PipelineFolderUnexpectedError);
      expect(reported.message).not.toMatch(/\/|notes|pipeline\//);
      expect(describeStartCleanupError(reported)).toEqual({
        name: 'PhotoPipelineCleanupFailedError',
        code: 'photoPipelineCleanupFailed',
        step: 'photo-pipeline',
      });
      expect(files.has(`${PIPELINE}/notes.txt`)).toBe(true);
      expect(files.has(CRASH_ORIGINAL)).toBe(false);
    });

    it('runs after a failed step 1, and its own failure leaves step 1 and step 2 alone', async () => {
      removeSupportData.mockImplementation(() => {
        throw new Error('support data failed');
      });
      emptyPhotoPipeline.mockImplementation(() => {
        throw new Error('pipeline failed');
      });
      markShown();

      await expect(runStartCleanup(options())).resolves.toBe('done');

      expect(removeSupportData).toHaveBeenCalledTimes(1);
      expect(emptyPhotoPipeline).toHaveBeenCalledTimes(1);
      expect(runLeftoverCleanup).toHaveBeenCalledTimes(1);
      expect(reportError.mock.calls.map(([error]) => (error as Error).name)).toEqual([
        'SupportDataAtStartError',
        'PhotoPipelineCleanupFailedError',
      ]);
    });

    describe('and <cache>/ImagePicker/ (addendum on #536)', () => {
      const PICKER = `${CACHE}/ImagePicker`;
      const PICKED_COPY = `${PICKER}/9F1C2D3E-4A5B-4C6D-8E7F-0123456789AB.HEIC`;

      /** Step 1a over the fake cache with the real link-safe removal of both folders. */
      function bothFolders(): Partial<StartCleanupOptions> {
        return { ...realStep(), emptyImagePicker: () => emptyImagePickerFolder(files) };
      }

      it.each([true, false])('is emptied too, on a normal start: %s', async (normal) => {
        normalStart = normal;
        files.addFile(CRASH_ORIGINAL);
        files.addFile(PICKED_COPY);
        markShown();

        await runStartCleanup(options(bothFolders()));

        expect(files.has(PIPELINE)).toBe(false);
        expect(files.has(PICKER)).toBe(false);
        expect(files.has(STORED_PHOTO)).toBe(true);
        expect(reportError).not.toHaveBeenCalled();
      });

      it('runs behind the guard, under the capture lock and before step 2', async () => {
        markShown();

        await expect(runStartCleanup(options())).resolves.toBe('done');

        const [step = 0] = emptyImagePicker.mock.invocationCallOrder;
        expect(emptyPhotoPipeline.mock.invocationCallOrder[0]).toBeLessThan(step);
        expect(step).toBeLessThan(runLeftoverCleanup.mock.invocationCallOrder[0] ?? 0);
        expect(reportError).not.toHaveBeenCalled();
      });

      it('is emptied although photo-pipeline/ failed', async () => {
        files.addFile(CRASH_ORIGINAL);
        files.addFile(PICKED_COPY);
        files.stat.failOn('lstat', PIPELINE, new Error('EIO'));
        markShown();

        await expect(runStartCleanup(options(bothFolders()))).resolves.toBe('done');

        expect(files.has(PICKER)).toBe(false);
        expect(files.has(CRASH_ORIGINAL)).toBe(true);
        expect(reportError.mock.calls).toEqual([[expect.any(PhotoPipelineCleanupFailedError)]]);
      });

      it('keeps photo-pipeline/ emptied and the later steps running when it fails', async () => {
        files.addFile(CRASH_ORIGINAL);
        files.addFile(PICKED_COPY);
        files.addFile(`${PICKER}/IMG_0001.HEIC`);
        markShown();

        await expect(runStartCleanup(options(bothFolders()))).resolves.toBe('done');

        expect(files.has(PIPELINE)).toBe(false);
        expect(files.has(PICKED_COPY)).toBe(false);
        expect(files.has(`${PICKER}/IMG_0001.HEIC`)).toBe(true);
        expect(removeSharedBackups).toHaveBeenCalledTimes(1);
        expect(runLeftoverCleanup).toHaveBeenCalledTimes(1);
        expect(captureLock.isBusy()).toBe(false);
        expect(reportError).toHaveBeenCalledTimes(1);
        const reported = reportError.mock.calls[0]?.[0] as ImagePickerCleanupFailedError;
        expect(reported).toBeInstanceOf(ImagePickerCleanupFailedError);
        expect(reported.message).not.toMatch(/IMG|HEIC|Caches/);
        expect(describeStartCleanupError(reported)).toEqual({
          name: 'ImagePickerCleanupFailedError',
          code: 'imagePickerCleanupFailed',
          step: 'image-picker',
        });
      });

      it('loses the original that a failed move and a failed delete left there', async () => {
        files.addFile(PICKED_COPY);
        const refuse = (): never => {
          throw new Error('EIO');
        };
        const result = await processCapturedPhoto(
          { source: 'gallery', uri: `file://${PICKED_COPY}` },
          {
            files: {
              cacheDirectoryUri: `file://${CACHE}/`,
              createDirectory: () => undefined,
              move: async () => refuse(),
              exists: () => true,
              readBytes: async () => refuse(),
              deleteFile: refuse,
            },
            converter: { decode: async () => refuse() },
            platform: 'ios',
            clock: { now: () => 1, localToUtcMs: () => 1 },
            newUuid: () => '3b241101-e2bb-4255-8caf-4136c566a962',
            report: () => undefined,
          },
        );
        expect(result).toEqual({ ok: false, failure: { kind: 'cache-io', step: 'move' } });
        expect(files.has(PICKED_COPY)).toBe(true);
        markShown();

        await runStartCleanup(options(bothFolders()));

        expect(files.has(PICKED_COPY)).toBe(false);
      });
    });

    describe('and <cache>/Camera/ and <cache>/ImageManipulator/ (addendum on #542)', () => {
      const PICKER = `${CACHE}/ImagePicker`;
      const CAMERA = `${CACHE}/Camera`;
      const MANIPULATOR = `${CACHE}/ImageManipulator`;
      const PICKED_COPY = `${PICKER}/9F1C2D3E-4A5B-4C6D-8E7F-0123456789AB.HEIC`;
      const SHOT = `${CAMERA}/9F1C2D3E-4A5B-4C6D-8E7F-0123456789AB.jpg`;
      const HALF_SHOT = `${CAMERA}/3b241101-e2bb-4255-8caf-4136c566a962.jpg`;
      const RESIZED = `${MANIPULATOR}/0a1b2c3d-4e5f-4a6b-9c7d-8e9fa0b1c2d3.jpg`;

      /** Step 1a over the fake cache with the real link-safe removal of all four folders. */
      function allFolders(): Partial<StartCleanupOptions> {
        return {
          ...realStep(),
          emptyImagePicker: () => emptyImagePickerFolder(files),
          emptyCamera: () => emptyCameraFolder(files),
          emptyImageManipulator: () => emptyImageManipulatorFolder(files),
        };
      }

      it.each([true, false])('are emptied too, on a normal start: %s', async (normal) => {
        normalStart = normal;
        files.addFile(CRASH_ORIGINAL);
        files.addFile(PICKED_COPY);
        files.addFile(SHOT);
        files.addFile(HALF_SHOT);
        files.stat.addFile(HALF_SHOT, 0);
        files.addFile(RESIZED);
        markShown();

        await runStartCleanup(options(allFolders()));

        for (const folder of [PIPELINE, PICKER, CAMERA, MANIPULATOR]) {
          expect(files.has(folder)).toBe(false);
        }
        expect(files.has(STORED_PHOTO)).toBe(true);
        expect(reportError).not.toHaveBeenCalled();
      });

      it('run behind the guard, under the capture lock, after the picker folder and before step 2', async () => {
        markShown();

        await expect(runStartCleanup(options())).resolves.toBe('done');

        const [camera = 0] = emptyCamera.mock.invocationCallOrder;
        const [manipulator = 0] = emptyImageManipulator.mock.invocationCallOrder;
        expect(emptyImagePicker.mock.invocationCallOrder[0]).toBeLessThan(camera);
        expect(camera).toBeLessThan(manipulator);
        expect(manipulator).toBeLessThan(removeSharedBackups.mock.invocationCallOrder[0] ?? 0);
        expect(manipulator).toBeLessThan(runLeftoverCleanup.mock.invocationCallOrder[0] ?? 0);
        // The checks inside the default steps (guard entered, capture lock held) passed.
        expect(reportError).not.toHaveBeenCalled();
        expect(captureLock.isBusy()).toBe(false);
      });

      it('are emptied although both folders before them failed', async () => {
        files.addFile(CRASH_ORIGINAL);
        files.addFile(PICKED_COPY);
        files.addFile(SHOT);
        files.addFile(RESIZED);
        files.stat.failOn('lstat', PIPELINE, new Error('EIO'));
        files.stat.failOn('lstat', PICKER, new Error('EIO'));
        markShown();

        await expect(runStartCleanup(options(allFolders()))).resolves.toBe('done');

        expect(files.has(CAMERA)).toBe(false);
        expect(files.has(MANIPULATOR)).toBe(false);
        expect(files.has(CRASH_ORIGINAL)).toBe(true);
        expect(files.has(PICKED_COPY)).toBe(true);
        expect(reportError.mock.calls).toEqual([
          [expect.any(PhotoPipelineCleanupFailedError)],
          [expect.any(ImagePickerCleanupFailedError)],
        ]);
      });

      it('each report their own step error without a path or name, and every other step runs', async () => {
        files.addFile(CRASH_ORIGINAL);
        files.addFile(PICKED_COPY);
        files.addFile(SHOT);
        files.addFile(`${CAMERA}/IMG_0001.jpg`);
        files.addFile(RESIZED);
        files.addSymlink(`${MANIPULATOR}/3b241101-e2bb-4255-8caf-4136c566a962.jpg`, STORED_PHOTO);
        markShown();

        await expect(runStartCleanup(options(allFolders()))).resolves.toBe('done');

        expect(files.has(PIPELINE)).toBe(false);
        expect(files.has(PICKER)).toBe(false);
        expect(files.has(SHOT)).toBe(false);
        expect(files.has(RESIZED)).toBe(false);
        expect(files.has(`${CAMERA}/IMG_0001.jpg`)).toBe(true);
        expect(files.has(STORED_PHOTO)).toBe(true);
        expect(removeSharedBackups).toHaveBeenCalledTimes(1);
        expect(runLeftoverCleanup).toHaveBeenCalledTimes(1);
        expect(excludeFromDeviceBackup).toHaveBeenCalledTimes(1);
        expect(captureLock.isBusy()).toBe(false);
        expect(guardFile.text).toBeNull();
        const reported = reportError.mock.calls.map(([error]) => error as Error);
        expect(reported).toEqual([
          expect.any(CameraCleanupFailedError),
          expect.any(ImageManipulatorCleanupFailedError),
        ]);
        for (const error of reported) {
          expect(error.cause).toBeInstanceOf(PipelineFolderUnexpectedError);
          expect(error.message).not.toMatch(/\/|IMG|Caches|[0-9a-f]{8}-/);
        }
        expect(reported.map(describeStartCleanupError)).toEqual([
          { name: 'CameraCleanupFailedError', code: 'cameraCleanupFailed', step: 'camera' },
          {
            name: 'ImageManipulatorCleanupFailedError',
            code: 'imageManipulatorCleanupFailed',
            step: 'image-manipulator',
          },
        ]);
      });

      it('delete nothing without FileStat, and the other steps still run', async () => {
        files.addFile(SHOT);
        files.addFile(RESIZED);
        files.stat.failOn('lstat', CAMERA, new Error(`${SECRET}: FileStat unavailable`));
        files.stat.failOn('lstat', MANIPULATOR, new Error(`${SECRET}: FileStat unavailable`));
        markShown();

        await expect(runStartCleanup(options(allFolders()))).resolves.toBe('done');

        expect(files.has(SHOT)).toBe(true);
        expect(files.has(RESIZED)).toBe(true);
        expect(files.calls).toEqual([]);
        expect(runLeftoverCleanup).toHaveBeenCalledTimes(1);
        expect(reportError.mock.calls.map(([error]) => (error as Error).name)).toEqual([
          'CameraCleanupFailedError',
          'ImageManipulatorCleanupFailedError',
        ]);
      });

      it('are not touched when the crash guard skips the run', async () => {
        guardFile.text = JSON.stringify({ build: BUILD, attempts: 2 });
        markShown();

        await expect(runStartCleanup(options())).resolves.toBe('skipped-by-guard');

        expect(emptyCamera).not.toHaveBeenCalled();
        expect(emptyImageManipulator).not.toHaveBeenCalled();
      });
    });

    it('releases the capture lock when step 1a fails, so the next capture runs', async () => {
      emptyPhotoPipeline.mockImplementation(() => {
        throw new Error('pipeline failed');
      });
      markShown();

      await runStartCleanup(options());

      expect(captureLock.isBusy()).toBe(false);
      await expect(captureLock.runExclusive(async () => 'captured')).resolves.toBe('captured');
    });

    it('waits for a running processing phase, whose files survive (AC 2)', async () => {
      const order: string[] = [];
      const processing = deferred();
      files.addFile(CRASH_ORIGINAL);
      const capture = captureLock.runExclusive(async () => {
        files.addFile(RUNNING_CAPTURE);
        await processing.promise;
        order.push(files.has(RUNNING_CAPTURE) ? 'capture read its file' : 'capture lost its file');
        // The processing phase's `finally` deletes its own file before it releases the lock.
        files.removeFile(RUNNING_CAPTURE);
      });
      const step = jest.fn(() => {
        order.push('step 1a');
        emptyPhotoPipelineFolder(files);
      });
      markShown();
      const run = runStartCleanup(options({ emptyPhotoPipeline: step }));
      await settle();

      // The run holds the data lock and waits for the capture lock; nothing was deleted.
      expect(step).not.toHaveBeenCalled();
      expect(files.has(RUNNING_CAPTURE)).toBe(true);
      expect(files.has(CRASH_ORIGINAL)).toBe(true);
      expect(lock.isBusy()).toBe(true);

      processing.resolve();
      await capture;

      await expect(run).resolves.toBe('done');
      expect(order).toEqual(['capture read its file', 'step 1a']);
      expect(files.has(PIPELINE)).toBe(false);
    });

    it('lets a capture that asks during step 1a move its file only after the step (AC 2)', async () => {
      const order: string[] = [];
      let capture: Promise<void> = Promise.resolve();
      files.addFile(CRASH_ORIGINAL);
      const step = jest.fn(() => {
        // The camera returns while step 1a holds the capture lock.
        capture = captureLock.runExclusive(async () => {
          files.addFile(RUNNING_CAPTURE);
          order.push('capture moved its file');
        });
        emptyPhotoPipelineFolder(files);
        order.push('step 1a ended');
      });
      markShown();

      await expect(runStartCleanup(options({ emptyPhotoPipeline: step }))).resolves.toBe('done');
      await capture;

      expect(order).toEqual(['step 1a ended', 'capture moved its file']);
      expect(files.has(RUNNING_CAPTURE)).toBe(true);
      expect(files.has(CRASH_ORIGINAL)).toBe(false);
    });

    it('runs, and so does a backup, while a capture waits on the assignment screen (AC 3)', async () => {
      const order: string[] = [];
      const userConfirms = deferred();
      // Processing phase: bounded, releases the lock when it settles.
      await captureLock.runExclusive(async () => {
        order.push('processing phase');
      });
      // The user picks stage and wall; the capture holds only the photo in memory meanwhile.
      const captureFlow = userConfirms.promise.then(() =>
        captureLock.runExclusive(async () => {
          order.push('save phase');
        }),
      );
      expect(captureLock.isBusy()).toBe(false);
      markShown();

      const run = runStartCleanup(
        options({
          emptyPhotoPipeline: () => {
            order.push('step 1a');
          },
        }),
      );
      const backup = runDataOperation(
        {
          kind: 'backup',
          lock,
          heldStart: () => undefined,
          cleanup: {
            files: createFakeLeftoverFiles(),
            now: () => 1,
            reportError: () => order.push('backup cleanup error'),
            snapshotWritesSettled: () => true,
          },
        },
        async () => {
          order.push('backup');
        },
      );
      await expect(run).resolves.toBe('done');
      await backup;

      expect(order).toEqual(['processing phase', 'step 1a', 'backup']);

      userConfirms.resolve();
      await captureFlow;

      expect(order).toEqual(['processing phase', 'step 1a', 'backup', 'save phase']);
      expect(captureLock.isBusy()).toBe(false);
      expect(lock.isBusy()).toBe(false);
    });

    it('takes the data lock before the capture lock and cannot deadlock (AC 4)', async () => {
      const order: string[] = [];
      const processing = deferred();
      const capture = captureLock.runExclusive(async () => {
        order.push('capture holds the capture lock');
        await processing.promise;
        order.push('capture done');
      });
      markShown();
      const run = runStartCleanup(
        options({
          emptyPhotoPipeline: () => {
            order.push(lock.isBusy() ? 'step 1a under both locks' : 'step 1a without data lock');
          },
        }),
      );
      const backup = lock.runExclusive(
        async () => {
          order.push('backup');
        },
        { blocksWrites: false },
      );
      await settle();
      expect(order).toEqual(['capture holds the capture lock']);

      processing.resolve();
      await Promise.all([capture, run, backup]);

      expect(order).toEqual([
        'capture holds the capture lock',
        'capture done',
        'step 1a under both locks',
        'backup',
      ]);
      expect(lock.isBusy()).toBe(false);
      expect(captureLock.isBusy()).toBe(false);
    });
  });

  describe('the notice about an interrupted restore (ADR-0025 §4)', () => {
    it('raises it after the first screen when restore-staging/ is there without the notice file', async () => {
      documentNames = ['data', 'restore-staging'];
      const run = runStartCleanup(options());
      await settle();
      expect(raiseRestoreNotice).not.toHaveBeenCalled();

      markShown();

      await expect(run).resolves.toBe('done');
      expect(raiseRestoreNotice).toHaveBeenCalledTimes(1);
      expect(raiseRestoreNotice.mock.invocationCallOrder[0]).toBeLessThan(
        runLeftoverCleanup.mock.invocationCallOrder[0] ?? 0,
      );
    });

    it.each<[string, string[]]>([
      ['no restore-staging/ is there', ['data', 'restore-interrupted.noticed']],
      ['the document directory holds only the data', ['data']],
    ])('does not raise it when %s', async (_label, names) => {
      documentNames = names;
      markShown();

      await expect(runStartCleanup(options())).resolves.toBe('done');

      expect(raiseRestoreNotice).not.toHaveBeenCalled();
      expect(stagingMayHoldEntries).not.toHaveBeenCalled();
    });

    it.each<[InterruptedRestoreNotice, boolean]>([
      ['unchanged', false],
      ['entries-aside', true],
    ])('says "%s" by what restore-staging/ may hold, before the cleanup', async (notice, may) => {
      documentNames = ['data', 'restore-staging'];
      stagingMayHoldEntries.mockImplementation(async () => {
        expect(runLeftoverCleanup).not.toHaveBeenCalled();
        return may;
      });
      markShown();

      await expect(runStartCleanup(options())).resolves.toBe('done');

      expect(raiseRestoreNotice.mock.calls).toEqual([[notice]]);
      expect(runLeftoverCleanup).toHaveBeenCalledTimes(1);
    });

    it.each([false, true])(
      'says nothing about data that may be restored itself (#524), staging may hold entries: %s',
      async (may) => {
        documentNames = ['data', 'restore-staging'];
        stagingMayHoldEntries.mockResolvedValue(may);
        openDataMayBeRestored.mockReturnValue(true);
        markShown();

        await expect(runStartCleanup(options())).resolves.toBe('done');

        expect(raiseRestoreNotice.mock.calls).toEqual([['unclear']]);
        expect(runLeftoverCleanup).toHaveBeenCalledTimes(1);
      },
    );

    it('says nothing about data it cannot ask, and reports that (#524)', async () => {
      documentNames = ['data', 'restore-staging'];
      openDataMayBeRestored.mockImplementation(() => {
        throw new Error(`${SECRET}: SQLITE_IOERR`);
      });
      markShown();

      await expect(runStartCleanup(options())).resolves.toBe('done');

      expect(raiseRestoreNotice.mock.calls).toEqual([['unclear']]);
      expect(reportError).toHaveBeenCalledTimes(1);
    });

    describe('with a notice file that says it was shown', () => {
      const NAMES = ['data', 'restore-staging', 'restore-interrupted.noticed'];

      beforeEach(() => {
        documentNames = NAMES;
        markShown();
      });

      /** A cleanup that sets `restore-staging/` aside. */
      const setsAside = (): LeftoverCleanupResult => {
        documentNames = ['data', 'data.damaged-1'];
        return 'done';
      };

      it('does not raise it if restore-staging/ holds no entries', async () => {
        runLeftoverCleanup.mockImplementation(setsAside);

        await expect(runStartCleanup(options())).resolves.toBe('done');

        expect(raiseRestoreNotice).not.toHaveBeenCalled();
      });

      // A power loss can bring the file back from an earlier restore.
      it.each([
        ['entries-aside', false],
        ['unclear', true],
      ])(
        'raises "%s" once a folder that may hold entries was set aside, data may be restored: %s',
        async (notice, mayBeRestored) => {
          stagingMayHoldEntries.mockResolvedValue(true);
          openDataMayBeRestored.mockReturnValue(mayBeRestored);
          runLeftoverCleanup.mockImplementation(() => {
            expect(raiseRestoreNotice).not.toHaveBeenCalled();
            return setsAside();
          });

          await expect(runStartCleanup(options())).resolves.toBe('done');

          expect(raiseRestoreNotice.mock.calls).toEqual([[notice]]);
        },
      );

      it('does not repeat it on every start while the folder cannot be set aside', async () => {
        stagingMayHoldEntries.mockResolvedValue(true);
        runLeftoverCleanup.mockReturnValue('failed');
        for (let start = 0; start < 3; start += 1) {
          await expect(runStartCleanup(options())).resolves.toBe('failed');
        }
        expect(raiseRestoreNotice).not.toHaveBeenCalled();

        runLeftoverCleanup.mockImplementation(setsAside);
        await runStartCleanup(options());
        await runStartCleanup(options());

        expect(raiseRestoreNotice.mock.calls).toEqual([['entries-aside']]);
      });

      it('raises it if another step of the cleanup failed, by the folder alone', async () => {
        stagingMayHoldEntries.mockResolvedValue(true);
        runLeftoverCleanup.mockImplementation(() => {
          setsAside();
          return 'failed';
        });

        await expect(runStartCleanup(options())).resolves.toBe('failed');

        expect(raiseRestoreNotice).toHaveBeenCalledTimes(1);
      });

      it('only reports it if the names cannot be read after the cleanup', async () => {
        stagingMayHoldEntries.mockResolvedValue(true);
        let lists = 0;
        const listNames = (): readonly string[] => {
          lists += 1;
          if (lists > 1) throw new Error(`${SECRET}: EIO`);
          return NAMES;
        };

        await expect(runStartCleanup(options({ documentNames: listNames }))).resolves.toBe('done');

        expect(raiseRestoreNotice).not.toHaveBeenCalled();
        expect(reportError).toHaveBeenCalledTimes(1);
      });
    });

    it('says "entries-aside" if the look into restore-staging/ hangs, and ignores a late answer', async () => {
      documentNames = ['data', 'restore-staging'];
      let answer: (mayHoldEntries: boolean) => void = () => undefined;
      stagingMayHoldEntries.mockReturnValue(new Promise((resolve) => (answer = resolve)));
      markShown();
      const run = runStartCleanup(options());

      await jest.advanceTimersByTimeAsync(STAGING_LOOK_CAP_MS - 1);
      expect(runLeftoverCleanup).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(1);

      await expect(run).resolves.toBe('done');
      expect(lock.isBusy()).toBe(false);
      answer(false);
      await settle();
      expect(raiseRestoreNotice.mock.calls).toEqual([['entries-aside']]);
      expect(runLeftoverCleanup).toHaveBeenCalledTimes(1);
      expect(jest.getTimerCount()).toBe(0);
    });

    it('says "entries-aside" if the look into restore-staging/ fails, and reports it', async () => {
      documentNames = ['data', 'restore-staging'];
      stagingMayHoldEntries.mockRejectedValue(new Error(`${SECRET}: EIO`));
      markShown();

      await expect(runStartCleanup(options())).resolves.toBe('done');

      expect(raiseRestoreNotice.mock.calls).toEqual([['entries-aside']]);
      expect(reportError).toHaveBeenCalledTimes(1);
    });

    it('does not raise it after a repair that undid the restore, but cleans up (ADR-0046 §6)', async () => {
      documentNames = ['data', 'restore-staging'];
      markShown();

      await expect(runStartCleanup(options({ restoreUndone: () => true }))).resolves.toBe('done');

      expect(raiseRestoreNotice).not.toHaveBeenCalled();
      expect(runLeftoverCleanup).toHaveBeenCalledTimes(1);
    });

    it('raises it also when the guard skips the run', async () => {
      documentNames = ['data', 'restore-staging'];
      guardFile.text = JSON.stringify({ build: BUILD, attempts: 2 });
      markShown();

      await expect(runStartCleanup(options())).resolves.toBe('skipped-by-guard');

      expect(raiseRestoreNotice).toHaveBeenCalledTimes(1);
    });

    it('neither lists nor raises on a start that is not a normal start', async () => {
      normalStart = false;
      const listNames = jest.fn(() => ['restore-staging']);
      markShown();

      await expect(runStartCleanup(options({ documentNames: listNames }))).resolves.toBe(
        'not-a-normal-start',
      );

      expect(listNames).not.toHaveBeenCalled();
      expect(raiseRestoreNotice).not.toHaveBeenCalled();
    });

    it.each<[string, Partial<StartCleanupOptions>]>([
      [
        'the listing',
        {
          documentNames: () => {
            throw new Error(`${SECRET}: EIO`);
          },
        },
      ],
      [
        'raising it',
        {
          raiseRestoreNotice: () => {
            throw new Error(`${SECRET}: no screen`);
          },
        },
      ],
    ])('reports a failure of %s and still runs the cleanup', async (_label, overrides) => {
      documentNames = ['restore-staging'];
      markShown();

      await expect(runStartCleanup(options(overrides))).resolves.toBe('done');

      expect(reportError).toHaveBeenCalledTimes(1);
      expect(runLeftoverCleanup).toHaveBeenCalledTimes(1);
    });
  });

  describe('keeping the backup folders out of the iOS device backup (ADR-0039 §3, step 3)', () => {
    it('runs on every start after step 2, behind the guard, and leaves the outcome alone', async () => {
      excludeFromDeviceBackup.mockImplementation(() => {
        expect(guardFile.text).toBe(JSON.stringify({ build: BUILD, attempts: 1 }));
      });
      markShown();

      await expect(runStartCleanup(options())).resolves.toBe('done');

      expect(excludeFromDeviceBackup).toHaveBeenCalledTimes(1);
      expect(runLeftoverCleanup.mock.invocationCallOrder[0]).toBeLessThan(
        excludeFromDeviceBackup.mock.invocationCallOrder[0] ?? 0,
      );
      expect(guardFile.text).toBeNull();
    });

    it('also runs on a start that is not a normal start', async () => {
      normalStart = false;
      markShown();

      await expect(runStartCleanup(options())).resolves.toBe('not-a-normal-start');

      expect(excludeFromDeviceBackup).toHaveBeenCalledTimes(1);
    });

    it('runs after failed earlier steps, also when the data-folder check throws', async () => {
      removeSupportData.mockImplementation(() => {
        throw new Error('step 1 failed');
      });
      emptyPhotoPipeline.mockImplementation(() => {
        throw new Error('step 1a failed');
      });
      markShown();

      const outcome = await runStartCleanup(
        options({
          normalStart: () => {
            throw new Error('no status');
          },
        }),
      );

      expect(outcome).toBe('failed');
      expect(excludeFromDeviceBackup).toHaveBeenCalledTimes(1);
    });

    it('runs after a failed leftover cleanup, which keeps its outcome', async () => {
      runLeftoverCleanup.mockImplementation(() => 'failed');
      markShown();

      await expect(runStartCleanup(options())).resolves.toBe('failed');

      expect(excludeFromDeviceBackup).toHaveBeenCalledTimes(1);
    });

    it('is not done when the guard skips the run', async () => {
      guardFile.text = JSON.stringify({ build: BUILD, attempts: 2 });
      markShown();

      await expect(runStartCleanup(options())).resolves.toBe('skipped-by-guard');

      expect(excludeFromDeviceBackup).not.toHaveBeenCalled();
    });

    it('reports each of its reports as a step error with fixed identifiers only', async () => {
      excludeFromDeviceBackup.mockImplementation((report) => {
        report({
          name: 'BackupExclusionFailedError',
          code: 'error',
          step: 'device-backup-backups',
        });
        report({
          name: 'DeviceBackupExclusion',
          code: 'data-exclusion-cleared',
          step: 'device-backup-data',
        });
      });
      markShown();

      await expect(runStartCleanup(options())).resolves.toBe('done');

      const described = reportError.mock.calls.map(([error]) => describeStartCleanupError(error));
      expect(described).toEqual([
        { name: 'DeviceBackupExclusionAtStartError', code: 'error', step: 'device-backup-backups' },
        {
          name: 'DeviceBackupExclusionAtStartError',
          code: 'data-exclusion-cleared',
          step: 'device-backup-data',
        },
      ]);
    });

    it('reports its own failure and leaves the outcome alone', async () => {
      excludeFromDeviceBackup.mockImplementation(() => {
        throw new Error(`${SECRET}: no file URI`);
      });
      markShown();

      await expect(runStartCleanup(options())).resolves.toBe('done');

      expect(reportError).toHaveBeenCalledTimes(1);
      const [error] = reportError.mock.calls[0] ?? [];
      expect(error).toBeInstanceOf(DeviceBackupExclusionAtStartError);
      expect(describeStartCleanupError(error)).toEqual({
        name: 'DeviceBackupExclusionAtStartError',
        code: 'error',
        step: 'device-backup-start',
      });
      expect(guardFile.text).toBeNull();
    });
  });

  describe('the crash guard', () => {
    it('skips the whole run after two unfinished runs of this build, and keeps the file', async () => {
      const kept = JSON.stringify({ build: BUILD, attempts: 2 });
      guardFile.text = kept;
      markShown();

      await expect(runStartCleanup(options())).resolves.toBe('skipped-by-guard');

      expect(runLeftoverCleanup).not.toHaveBeenCalled();
      expect(guardFile.text).toBe(kept);
    });

    it('skips the run when the guard file cannot be written', async () => {
      guardFile.create = () => {
        throw new Error(`${SECRET}: ENOSPC`);
      };
      markShown();

      await expect(runStartCleanup(options())).resolves.toBe('skipped-by-guard');

      expect(runLeftoverCleanup).not.toHaveBeenCalled();
      expect(reportError).toHaveBeenCalledWith(expect.any(StartCleanupGuardError));
    });

    it('skips the whole run when the guard file cannot be read back (#312)', async () => {
      guardFile.read = () => {
        throw new Error(`${SECRET}: EIO`);
      };
      markShown();

      await expect(runStartCleanup(options())).resolves.toBe('skipped-by-guard');

      expect(removeSupportData).not.toHaveBeenCalled();
      expect(runLeftoverCleanup).not.toHaveBeenCalled();
      expect(reportError).toHaveBeenLastCalledWith(
        expect.objectContaining({ name: 'StartCleanupGuardError', step: 'guard-read-back' }),
      );
    });

    it.each<[string, () => LeftoverCleanupResult, StartCleanupOutcome]>([
      ['done', () => 'done', 'done'],
      ['failed', () => 'failed', 'failed'],
      ['restart-required', () => 'restart-required', 'restart-required'],
      [
        'a thrown error',
        () => {
          throw new Error(`${SECRET}: cannot load`);
        },
        'failed',
      ],
    ])('deletes the guard file when the cleanup ends with %s', async (_label, cleanup, outcome) => {
      runLeftoverCleanup.mockImplementation(cleanup);
      markShown();

      await expect(runStartCleanup(options())).resolves.toBe(outcome);

      expect(guardFile.text).toBeNull();
    });

    it('reports a failed delete of the guard file and still ends normally', async () => {
      guardFile.remove = () => {
        throw new Error(`${SECRET}: EACCES`);
      };
      markShown();

      await expect(runStartCleanup(options())).resolves.toBe('done');

      expect(reportError).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'StartCleanupGuardError', step: 'guard-delete' }),
      );
    });
  });

  describe('when something throws', () => {
    it('ends as failed and reports a throwing cleanup, and the start goes on', async () => {
      const error = new Error(`${SECRET}: FileStat unavailable`);
      runLeftoverCleanup.mockImplementation(() => {
        throw error;
      });
      markShown();

      await expect(runStartCleanup(options())).resolves.toBe('failed');

      expect(reportError).toHaveBeenCalledWith(error);
      expect(lock.isBusy()).toBe(false);
    });

    it('ends as failed without touching the guard when the build cannot be read', async () => {
      const error = new Error('no config');
      markShown();

      const outcome = await runStartCleanup(
        options({
          build: () => {
            throw error;
          },
        }),
      );

      expect(outcome).toBe('failed');
      expect(reportError).toHaveBeenCalledWith(error);
      expect(guardFile.text).toBeNull();
      expect(runLeftoverCleanup).not.toHaveBeenCalled();
    });

    it('ends as failed and deletes the guard when the data-folder check cannot be read', async () => {
      markShown();

      const outcome = await runStartCleanup(
        options({
          normalStart: () => {
            throw new Error('no status');
          },
        }),
      );

      expect(outcome).toBe('failed');
      expect(guardFile.text).toBeNull();
      expect(runLeftoverCleanup).not.toHaveBeenCalled();
    });

    it('never rejects when reportError itself throws, in the run, the guard or the setup', async () => {
      const throwingReporter = jest.fn<(error: unknown) => void>(() => {
        throw new Error('logger broken');
      });
      runLeftoverCleanup.mockImplementation(() => {
        throw new Error('FileStat unavailable');
      });
      guardFile.remove = () => {
        throw new Error('EACCES');
      };
      markShown();

      await expect(runStartCleanup(options({ reportError: throwingReporter }))).resolves.toBe(
        'failed',
      );

      // The cleanup error and the failed guard delete both reached the reporter.
      expect(throwingReporter).toHaveBeenCalledTimes(2);
      expect(lock.isBusy()).toBe(false);
    });

    it('hands the cleanup a reporter that reaches reportError but never throws', async () => {
      const throwingReporter = jest.fn<(error: unknown) => void>(() => {
        throw new Error('logger broken');
      });
      const reported: unknown[] = [];
      runLeftoverCleanup.mockImplementation((report) => {
        report('first');
        report('second');
        reported.push('both reported');
        return 'failed';
      });
      markShown();

      await expect(runStartCleanup(options({ reportError: throwingReporter }))).resolves.toBe(
        'failed',
      );

      expect(reported).toEqual(['both reported']);
      expect(throwingReporter.mock.calls).toEqual([['first'], ['second']]);
    });

    it('never rejects when reportError throws for an error before the guard', async () => {
      const throwingReporter = jest.fn<(error: unknown) => void>(() => {
        throw new Error('logger broken');
      });
      markShown();

      const outcome = runStartCleanup(
        options({
          build: () => {
            throw new Error('no config');
          },
          reportError: throwingReporter,
        }),
      );

      await expect(outcome).resolves.toBe('failed');
      expect(throwingReporter).toHaveBeenCalledTimes(1);
      expect(lock.isBusy()).toBe(false);
    });
  });
});

describe('startCleanupOnce', () => {
  it('starts one run per runtime, also when the root layout runs again', async () => {
    const scope: StartCleanupScope = {};
    const start = jest.fn((_firstScreen: FirstScreenSignal) =>
      Promise.resolve<StartCleanupOutcome>('done'),
    );

    const first = startCleanupOnce(start, scope);
    const second = startCleanupOnce(start, scope);

    expect(second).toBe(first);
    expect(start).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledWith(firstScreenSignal(scope));
    await expect(first).resolves.toBe('done');
  });

  it('hands the run the signal of this runtime, which settles once marked', async () => {
    const scope: StartCleanupScope = {};
    let seen: Promise<void> | undefined;
    startCleanupOnce((firstScreen) => {
      seen = firstScreen.shown;
      return Promise.resolve('done');
    }, scope);
    const signal = firstScreenSignal(scope);

    expect(seen).toBe(signal.shown);
    signal.markShown();
    signal.markShown();
    await expect(signal.shown).resolves.toBeUndefined();
  });

  it('keeps its state in globalThis by default', () => {
    expect(firstScreenSignal()).toBe(firstScreenSignal());
    expect(globalThis.__nordbriseHeimroStartCleanup?.firstScreen).toBe(firstScreenSignal());
  });
});

describe('startCleanupEnded', () => {
  it('waits for the run of this runtime', async () => {
    const scope: StartCleanupScope = {};
    const order: string[] = [];
    let end: (outcome: StartCleanupOutcome) => void = () => undefined;
    void startCleanupOnce(
      () =>
        new Promise<StartCleanupOutcome>((resolve) => {
          end = resolve;
        }),
      scope,
    );
    const ended = startCleanupEnded(scope).then(() => order.push('ended'));
    await settle();
    expect(order).toEqual([]);

    end('failed');
    await ended;

    expect(order).toEqual(['ended']);
  });

  it('settles at once when no run was requested, and requests none', async () => {
    const scope: StartCleanupScope = {};

    await expect(startCleanupEnded(scope)).resolves.toBeUndefined();

    firstScreenSignal(scope);
    await expect(startCleanupEnded(scope)).resolves.toBeUndefined();
    expect(scope.__nordbriseHeimroStartCleanup?.run).toBeNull();
  });
});

describe('describeStartCleanupError', () => {
  it('logs only the name, code and step of a cleanup error, never its cause', () => {
    const error = new LeftoverCleanupFailedError('data-discard', new Error(`${SECRET}: EIO`));

    const described = describeStartCleanupError(error);

    expect(described).toEqual({
      name: 'LeftoverCleanupFailedError',
      code: 'leftoverCleanupFailed',
      step: 'data-discard',
    });
    expect(JSON.stringify(described)).not.toContain('/');
  });

  it('logs only the name, code and step of a support data error, never its cause', () => {
    const error = new SupportDataAtStartError(new Error(`${SECRET}: EIO`));

    const described = describeStartCleanupError(error);

    expect(described).toEqual({
      name: 'SupportDataAtStartError',
      code: 'supportDataAtStartFailed',
      step: 'support-data',
    });
    expect(JSON.stringify(described)).not.toContain('/');
  });

  it('logs only the name, code and step of a photo pipeline error, never its cause', () => {
    const error = new PhotoPipelineCleanupFailedError(new Error(`${SECRET}: EIO`));

    const described = describeStartCleanupError(error);

    expect(described).toEqual({
      name: 'PhotoPipelineCleanupFailedError',
      code: 'photoPipelineCleanupFailed',
      step: 'photo-pipeline',
    });
    expect(JSON.stringify(described)).not.toContain('/');
  });

  it('logs only the name, code and step of a guard error', () => {
    const error = new StartCleanupGuardError('guard-read', new Error(`${SECRET}: EIO`));

    expect(describeStartCleanupError(error)).toEqual({
      name: 'StartCleanupGuardError',
      code: 'startCleanupGuardFailed',
      step: 'guard-read',
    });
  });

  it('logs only the name of any other error, never its message, code or stack', () => {
    const error = Object.assign(new Error(`${SECRET}: native diagnostic`), {
      code: `ERR ${SECRET}`,
      step: SECRET,
    });

    expect(describeStartCleanupError(error)).toEqual({ name: 'Error' });
  });

  it('logs the fixed name Error for any other error class, never its own name', () => {
    class NativeFailure extends Error {
      override readonly name = `NativeFailure at ${SECRET}`;
    }

    expect(describeStartCleanupError(new NativeFailure('x'))).toEqual({ name: 'Error' });
    expect(describeStartCleanupError(new TypeError('x'))).toEqual({ name: 'Error' });
  });

  it('logs only the type of a thrown value that is no error', () => {
    expect(describeStartCleanupError(SECRET)).toEqual({ name: 'string' });
  });
});
