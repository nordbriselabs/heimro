// The adapter of the file dialog: guards 6 and 7 of ADR-0044 for the picker. The module and the sweep
// have their own tests.
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

import {
  DocumentPickerError,
  pickDocument,
  type PickDocumentResult,
} from '../../../modules/document-picker';
import { createExpoSupportDataFiles } from '../../../services/backup/expo-support-data';
import { startCleanupOnce, type StartCleanupOutcome } from '../../../services/backup/start-cleanup';
import { pickFile } from '../../../services/files/expo-document-picker';
import { livePickedCopies } from '../../../services/files/expo-picked-copies';
import {
  createFakePipelineFolderFiles,
  type FakePipelineFolderFiles,
} from '../../../test-support/fake-pipeline-folder-files';

jest.mock('../../../modules/document-picker', () => {
  class DocumentPickerError extends Error {
    readonly code: string;
    constructor(failure: string) {
      super(`document picker: ${failure}`);
      this.code = failure;
    }
  }
  return { DocumentPickerError, pickDocument: jest.fn() };
});
jest.mock('../../../services/backup/expo-support-data', () => ({
  createExpoSupportDataFiles: jest.fn(),
}));

const dialog = jest.mocked(pickDocument);
const createFiles = jest.mocked<() => unknown>(createExpoSupportDataFiles);

const CACHE = '/app/Caches';
const COPY = `${CACHE}/DocumentPicker/3b241101-e2bb-4255-8caf-4136c566a961.bin`;
const LEFT_OVER = `${CACHE}/DocumentPicker/3b241101-e2bb-4255-8caf-4136c566a962.bin`;
const SECRET = 'content://cloud.provider/Mein%20Haus.zip';

const onTheScreen = (): boolean => true;

let files: FakePipelineFolderFiles;
let consoleError: jest.SpiedFunction<typeof console.error>;

beforeEach(() => {
  jest.clearAllMocks();
  files = createFakePipelineFolderFiles(CACHE);
  createFiles.mockImplementation(() => files);
  dialog.mockImplementation(async () => {
    files.addFile(COPY);
    return { kind: 'picked', path: COPY };
  });
  consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  delete globalThis.__nordbriseHeimroStartCleanup;
  delete globalThis.__nordbriseHeimroPickedCopies;
  consoleError.mockRestore();
});

describe('pickFile', () => {
  it('hands over the copy, which stays until it is released', async () => {
    const pick = await pickFile(onTheScreen);

    if (pick.kind !== 'picked') throw new Error('expected a file');
    expect(pick.copy.path).toBe(COPY);
    livePickedCopies().empty();
    expect(files.has(COPY)).toBe(true);

    pick.copy.release();
    expect(files.has(COPY)).toBe(false);
    expect(consoleError).not.toHaveBeenCalled();
  });

  it('opens the dialog only after the start cleanup has ended, if still wanted', async () => {
    let end: (outcome: StartCleanupOutcome) => void = () => undefined;
    void startCleanupOnce(
      () =>
        new Promise<StartCleanupOutcome>((resolve) => {
          end = resolve;
        }),
    );
    let isWanted = true;
    const wanted = pickFile(onTheScreen);
    const left = pickFile(() => isWanted);
    for (let round = 0; round < 10; round += 1) await Promise.resolve();
    expect(dialog).not.toHaveBeenCalled();

    isWanted = false;
    end('failed');

    await expect(left).resolves.toEqual({ kind: 'cancelled' });
    await expect(wanted).resolves.toMatchObject({ kind: 'picked' });
    expect(dialog).toHaveBeenCalledTimes(1);
  });

  it('takes closing the dialog as no error', async () => {
    dialog.mockResolvedValue({ kind: 'cancelled' });

    await expect(pickFile(onTheScreen)).resolves.toEqual({ kind: 'cancelled' });
  });

  it('deletes a copy at once that arrives after the user left', async () => {
    let arrive: (result: PickDocumentResult) => void = () => undefined;
    dialog.mockImplementation(
      () =>
        new Promise<PickDocumentResult>((resolve) => {
          arrive = resolve;
        }),
    );
    let isWanted = true;
    const pick = pickFile(() => isWanted);
    for (let round = 0; round < 10; round += 1) await Promise.resolve();

    isWanted = false;
    files.addFile(COPY);
    arrive({ kind: 'picked', path: COPY });

    await expect(pick).resolves.toEqual({ kind: 'cancelled' });
    expect(files.has(COPY)).toBe(false);
  });

  it.each(['no-picker', 'busy', 'unreadable', 'storage-full', 'failed'] as const)(
    'passes on the code %s and nothing else',
    async (code) => {
      dialog.mockRejectedValue(new DocumentPickerError(code));

      await expect(pickFile(onTheScreen)).resolves.toEqual({ kind: 'failed', failure: code });
    },
  );

  it('lets no text of another error out, also not into the log (guard 6)', async () => {
    dialog.mockRejectedValue(new Error(SECRET, { cause: new Error(COPY) }));

    const pick = await pickFile(onTheScreen);

    expect(pick).toEqual({ kind: 'failed', failure: 'failed' });
    expect(consoleError).not.toHaveBeenCalled();
  });

  it('tells no failure to a user who left', async () => {
    dialog.mockRejectedValue(new DocumentPickerError('unreadable'));
    const isWanted = jest.fn<() => boolean>().mockReturnValueOnce(true).mockReturnValue(false);

    await expect(pickFile(isWanted)).resolves.toEqual({ kind: 'cancelled' });
  });

  it('works although the folder cannot be swept, and the log names no path', async () => {
    files.addFile(LEFT_OVER);
    files.stat.failOn('lstat', LEFT_OVER, new Error(`${LEFT_OVER}: EIO`));

    await expect(pickFile(onTheScreen)).resolves.toMatchObject({ kind: 'picked' });

    expect(consoleError.mock.calls).toEqual([
      ['A picked file could not be deleted from the cache'],
      ['A picked file could not be deleted from the cache'],
    ]);
  });

  it('logs nothing in a release build', async () => {
    const scope = globalThis as unknown as { __DEV__: boolean };
    files.stat.failOn('lstat', `${CACHE}/DocumentPicker`, new Error(`${COPY}: EIO`));
    scope.__DEV__ = false;
    try {
      await expect(pickFile(onTheScreen)).resolves.toMatchObject({ kind: 'picked' });
    } finally {
      scope.__DEV__ = true;
    }

    expect(consoleError).not.toHaveBeenCalled();
  });
});
