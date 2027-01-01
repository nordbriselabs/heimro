// How long the copy of a chosen backup file lives: guard 7 of ADR-0044, part file dialog.
import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import type { ReadableFile } from '../../../services/backup/backup-archive';
import {
  createBackupFileChoice,
  PickedBackupUnreadableError,
  type BackupFileChoice,
  type ChosenBackupFile,
} from '../../../services/backup/backup-file-choice';
import type { PickedBackupFile } from '../../../services/backup/restore-staging';
import type { FilePick } from '../../../services/files/expo-document-picker';
import { createPickedCopies, type PickedCopies } from '../../../services/files/picked-copies';
import {
  createFakePipelineFolderFiles,
  type FakePipelineFolderFiles,
} from '../../../test-support/fake-pipeline-folder-files';

const CACHE = '/app/Caches';
const FIRST = `${CACHE}/DocumentPicker/3b241101-e2bb-4255-8caf-4136c566a961.bin`;
const SECOND = `${CACHE}/DocumentPicker/3b241101-e2bb-4255-8caf-4136c566a962.bin`;

type Outcome = 'restored' | 'cancelled' | 'failed-for-good' | 'failed-with-retry';
const offersRetry = (outcome: Outcome): boolean => outcome === 'failed-with-retry';

let files: FakePipelineFolderFiles;
let copies: PickedCopies;
let openForReading: jest.Mock<(path: string) => ReadableFile>;
let pickFile: jest.Mock<(isWanted: () => boolean) => Promise<FilePick>>;
let choice: BackupFileChoice;

/** What `pickFile` gives for a file whose copy lies at `path`. */
async function pickOf(path: string): Promise<FilePick> {
  const copy = await copies.pick(async () => {
    files.addFile(path);
    return path;
  });
  return copy === null ? { kind: 'cancelled' } : { kind: 'picked', copy };
}

async function choose(path: string): Promise<ChosenBackupFile> {
  pickFile.mockImplementationOnce(() => pickOf(path));
  const result = await choice.choose();
  if (result.kind !== 'chosen') throw new Error('expected a file');
  return result.file;
}

/** A restore that ends when the test says so. */
function restoreOf(file: ChosenBackupFile) {
  let end: (outcome: Outcome) => void = () => undefined;
  const result = file.restore(
    () =>
      new Promise<Outcome>((resolve) => {
        end = resolve;
      }),
    offersRetry,
  );
  return { result, end: (outcome: Outcome) => end(outcome) };
}

beforeEach(() => {
  files = createFakePipelineFolderFiles(CACHE);
  copies = createPickedCopies({ files: () => files, reportError: () => undefined });
  openForReading = jest.fn<(path: string) => ReadableFile>();
  pickFile = jest.fn<(isWanted: () => boolean) => Promise<FilePick>>();
  choice = createBackupFileChoice({ pickFile, openForReading });
});

describe('the copy of a chosen backup file', () => {
  it.each(['restored', 'cancelled', 'failed-for-good'] as const)(
    'is gone after a restore that ended as %s',
    async (outcome) => {
      const file = await choose(FIRST);
      const restore = restoreOf(file);
      expect(files.has(FIRST)).toBe(true);

      restore.end(outcome);

      await expect(restore.result).resolves.toBe(outcome);
      expect(files.has(FIRST)).toBe(false);
    },
  );

  it('survives a failure that offers "Erneut versuchen", then goes with the retry', async () => {
    const file = await choose(FIRST);
    const failing = restoreOf(file);
    failing.end('failed-with-retry');
    await failing.result;
    expect(files.has(FIRST)).toBe(true);

    const retry = restoreOf(file);
    retry.end('restored');
    await retry.result;

    expect(files.has(FIRST)).toBe(false);
  });

  it('goes after a restore that rejects, whose error reaches the caller', async () => {
    const file = await choose(FIRST);
    const failure = new Error('wiring');

    await expect(file.restore<Outcome>(() => Promise.reject(failure), offersRetry)).rejects.toBe(
      failure,
    );

    expect(files.has(FIRST)).toBe(false);
  });

  it('stays if no restore was started', async () => {
    const file = await choose(FIRST);

    expect(file.restore<Outcome>(() => null, offersRetry)).toBeNull();

    expect(files.has(FIRST)).toBe(true);

    // And it can still be restored, or go.
    const later = restoreOf(file);
    later.end('failed-with-retry');
    await later.result;
    expect(files.has(FIRST)).toBe(true);
    choice.leave();
    expect(files.has(FIRST)).toBe(false);
  });

  // `startLiveRestore` tells its listeners before it returns, and one of them may take the screen away.
  it('is not deleted if the user leaves while the restore starts', async () => {
    const file = await choose(FIRST);
    let end: (outcome: Outcome) => void = () => undefined;

    const result = file.restore(() => {
      choice.leave();
      expect(files.has(FIRST)).toBe(true);
      return new Promise<Outcome>((resolve) => {
        end = resolve;
      });
    }, offersRetry);

    expect(files.has(FIRST)).toBe(true);
    end('restored');
    await result;
    expect(files.has(FIRST)).toBe(false);
  });

  it('goes if the user leaves while a restore starts that then does not', async () => {
    const file = await choose(FIRST);

    const result = file.restore<Outcome>(() => {
      choice.leave();
      return null;
    }, offersRetry);

    expect(result).toBeNull();
    for (let round = 0; round < 10; round += 1) await Promise.resolve();
    expect(files.has(FIRST)).toBe(false);
  });

  it('stays if starting throws, whose error reaches the caller, and goes with the screen', async () => {
    const file = await choose(FIRST);
    const failure = new Error('wiring');

    expect(() =>
      file.restore<Outcome>(() => {
        throw failure;
      }, offersRetry),
    ).toThrow(failure);

    for (let round = 0; round < 10; round += 1) await Promise.resolve();
    expect(files.has(FIRST)).toBe(true);
    choice.leave();
    expect(files.has(FIRST)).toBe(false);
  });

  it.each<[string, (file: ChosenBackupFile) => Promise<unknown>]>([
    ['the user left', async () => choice.leave()],
    ['another file was chosen', () => choose(SECOND)],
    [
      'a restore from it ended without a retry',
      async (file) => {
        const restore = restoreOf(file);
        restore.end('restored');
        await restore.result;
      },
    ],
  ])('starts no restore once %s', async (_, giveUp) => {
    const file = await choose(FIRST);
    await giveUp(file);
    const run = jest.fn(() => Promise.resolve<Outcome>('restored'));

    expect(file.restore(run, offersRetry)).toBeNull();

    expect(run).not.toHaveBeenCalled();
  });

  it('goes when the user leaves the screen', async () => {
    await choose(FIRST);

    choice.leave();
    choice.leave();

    expect(files.has(FIRST)).toBe(false);
  });

  it('goes when it is given up, and another file can still be chosen', async () => {
    choice.giveUp();
    const file = await choose(FIRST);

    choice.giveUp();

    expect(files.has(FIRST)).toBe(false);
    expect(file.restore<Outcome>(() => Promise.resolve('restored'), offersRetry)).toBeNull();
    const next = restoreOf(await choose(SECOND));
    expect(files.has(SECOND)).toBe(true);
    next.end('restored');
    await expect(next.result).resolves.toBe('restored');
  });

  it('goes only once a restore that reads it has ended, if it is given up meanwhile', async () => {
    const restore = restoreOf(await choose(FIRST));

    choice.giveUp();
    copies.empty();
    expect(files.has(FIRST)).toBe(true);

    restore.end('failed-with-retry');
    await restore.result;
    expect(files.has(FIRST)).toBe(false);
  });

  it.each(['restored', 'failed-with-retry'] as const)(
    'outlives the rebuild of the screens in a running restore, and goes when it ended as %s',
    async (outcome) => {
      const restore = restoreOf(await choose(FIRST));

      choice.leave();
      copies.empty();
      expect(files.has(FIRST)).toBe(true);

      restore.end(outcome);
      await restore.result;
      expect(files.has(FIRST)).toBe(false);
    },
  );

  it('goes once another file was chosen, but not while a restore reads it', async () => {
    const reading = restoreOf(await choose(FIRST));

    await choose(SECOND);
    expect(files.has(FIRST)).toBe(true);

    reading.end('failed-with-retry');
    await reading.result;
    expect(files.has(FIRST)).toBe(false);
    expect(files.has(SECOND)).toBe(true);
  });

  it.each([{ kind: 'cancelled' }, { kind: 'failed', failure: 'unreadable' }] as const)(
    'stays when the next choice ends as $kind',
    async (pick) => {
      await choose(FIRST);
      pickFile.mockResolvedValueOnce(pick);

      await expect(choice.choose()).resolves.toEqual(pick);

      expect(files.has(FIRST)).toBe(true);
    },
  );

  it('is deleted if it arrives after the user left', async () => {
    let arrive: () => void = () => undefined;
    pickFile.mockImplementationOnce(async () => {
      const pick = await pickOf(FIRST);
      await new Promise<void>((resolve) => {
        arrive = resolve;
      });
      return pick;
    });
    const chosen = choice.choose();
    for (let round = 0; round < 10; round += 1) await Promise.resolve();
    const [isWanted] = pickFile.mock.calls[0] ?? [];
    expect(isWanted?.()).toBe(true);

    choice.leave();
    expect(isWanted?.()).toBe(false);
    arrive();

    await expect(chosen).resolves.toEqual({ kind: 'cancelled' });
    expect(files.has(FIRST)).toBe(false);
  });

  it('never replaces a file the user chose later', async () => {
    let arrive: () => void = () => undefined;
    pickFile.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => {
        arrive = resolve;
      });
      return pickOf(FIRST);
    });
    const slow = choice.choose();
    await choose(SECOND);
    const [isWanted] = pickFile.mock.calls[0] ?? [];
    expect(isWanted?.()).toBe(false);

    arrive();

    await expect(slow).resolves.toEqual({ kind: 'cancelled' });
    expect(files.has(FIRST)).toBe(false);
    expect(files.has(SECOND)).toBe(true);
  });
});

describe('the file a restore gets', () => {
  it('opens the copy', async () => {
    const handle = {} as ReadableFile;
    openForReading.mockReturnValue(handle);
    const file = await choose(FIRST);
    const run = jest.fn((picked: PickedBackupFile) => {
      expect(picked.open()).toBe(handle);
      return null;
    });

    file.restore(run, () => false);

    expect(run).toHaveBeenCalledTimes(1);
    expect(openForReading.mock.calls).toEqual([[FIRST]]);
  });

  it('fails with a fixed text if the copy cannot be opened', async () => {
    openForReading.mockImplementation((path) => {
      throw new Error(`${path}: ENOENT`);
    });
    const file = await choose(FIRST);
    const errors: unknown[] = [];

    file.restore(
      (picked) => {
        try {
          picked.open();
        } catch (error) {
          errors.push(error);
        }
        return null;
      },
      () => false,
    );

    expect(errors).toEqual([new PickedBackupUnreadableError()]);
    expect((errors[0] as Error).cause).toBeUndefined();
  });
});
