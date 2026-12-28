// The copies of picked files in `<cache>/DocumentPicker/`: guard 7 of ADR-0044 and guard 8 of ADR-0060
// ("a second pick spares a copy that is in the set, for both owners"), and the link-safe deletes.
import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import {
  createPickedCopies,
  type PickedCopies,
  type PickedCopy,
} from '../../../services/files/picked-copies';
import {
  createFakePipelineFolderFiles,
  type FakePipelineFolderFiles,
} from '../../../test-support/fake-pipeline-folder-files';

const CACHE = '/app/Caches';
const FOLDER = `${CACHE}/DocumentPicker`;
const uuid = (digit: string): string => `3b241101-e2bb-4255-8caf-4136c566a96${digit}`;
const BACKUP = `${FOLDER}/${uuid('1')}.bin`;
const PDF = `${FOLDER}/${uuid('2')}.bin`;
const LEFT_OVER = `${FOLDER}/${uuid('3')}.bin`;

let files: FakePipelineFolderFiles;
let report: jest.Mock<(error: unknown) => void>;
let copies: PickedCopies;

/** A pick whose copy lies at `path` once it returns. */
async function picked(path: string): Promise<PickedCopy> {
  const copy = await copies.pick(async () => {
    files.addFile(path);
    return path;
  });
  if (copy === null) throw new Error('expected a copy');
  return copy;
}

/** A promise and the function that settles it. */
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

beforeEach(() => {
  files = createFakePipelineFolderFiles(CACHE);
  report = jest.fn<(error: unknown) => void>();
  copies = createPickedCopies({ files: () => files, reportError: report });
});

describe('the picked copies', () => {
  it('are deleted when their owner releases them, once', async () => {
    const copy = await picked(BACKUP);
    expect(copy.path).toBe(BACKUP);
    expect(files.has(BACKUP)).toBe(true);

    copy.release();
    copy.release();

    expect(files.has(BACKUP)).toBe(false);
    expect(files.calls.filter((call) => call.startsWith('removeFile'))).toHaveLength(1);
    expect(report).not.toHaveBeenCalled();
  });

  it.each([
    ['backup', BACKUP, PDF],
    ['PDF', PDF, BACKUP],
  ])('of the %s owner outlive the pick and the release of the other', async (_n, first, second) => {
    const mine = await picked(first);
    const other = await picked(second);
    expect(files.has(first)).toBe(true);

    other.release();
    expect(files.has(second)).toBe(false);
    copies.empty();
    expect(files.has(first)).toBe(true);

    mine.release();
    expect(files.has(first)).toBe(false);
  });

  it('spare the set whatever way to the cache the native path takes', async () => {
    const copy = await copies.pick(async () => {
      files.addFile(BACKUP);
      return `/private${BACKUP}`;
    });

    copies.empty();
    expect(files.has(BACKUP)).toBe(true);

    copy?.release();
    expect(files.has(BACKUP)).toBe(false);
  });

  it('left behind, whole or cut off, go before a dialog opens and after it closed', async () => {
    files.addFile(LEFT_OVER);

    const copy = await copies.pick(async () => {
      expect(files.has(LEFT_OVER)).toBe(false);
      files.addFile(LEFT_OVER);
      return null;
    });

    expect(copy).toBeNull();
    expect(files.has(LEFT_OVER)).toBe(false);
  });

  it('go after a failed pick, whose error reaches the caller', async () => {
    const failure = new Error('unreadable');

    await expect(
      copies.pick(async () => {
        files.addFile(LEFT_OVER);
        throw failure;
      }),
    ).rejects.toBe(failure);

    expect(files.has(LEFT_OVER)).toBe(false);
  });

  it('are not swept while another copy is being made, whose name nobody knows yet', async () => {
    const mine = await picked(BACKUP);
    const slow = deferred<string>();
    const pick = copies.pick(() => slow.promise);
    files.addFile(PDF);

    copies.empty();
    mine.release();

    // Only the released one, by its known name.
    expect(files.has(BACKUP)).toBe(false);
    expect(files.has(PDF)).toBe(true);

    slow.resolve(PDF);
    await pick;
    expect(files.has(PDF)).toBe(true);
  });

  it('are never deleted while they are read, and at once when that ends', async () => {
    const copy = await picked(BACKUP);
    const one = deferred<string>();
    const two = deferred<string>();
    const first = copy.whileReading(() => one.promise);
    const second = copy.whileReading(() => two.promise);

    copy.release();
    copies.empty();
    expect(files.has(BACKUP)).toBe(true);

    one.resolve('read');
    await expect(first).resolves.toBe('read');
    expect(files.has(BACKUP)).toBe(true);

    two.resolve('read');
    await second;
    expect(files.has(BACKUP)).toBe(false);
  });

  it('stay after a failed read that nobody released, and go after one that was', async () => {
    const copy = await picked(BACKUP);
    const read = (): Promise<never> => Promise.reject(new Error('EIO'));

    await expect(copy.whileReading(read)).rejects.toThrow('EIO');
    expect(files.has(BACKUP)).toBe(true);

    await expect(
      copy.whileReading(() => {
        copy.release();
        return read();
      }),
    ).rejects.toThrow('EIO');
    expect(files.has(BACKUP)).toBe(false);
  });

  it('that could not be deleted are only reported, and go with the next sweep', async () => {
    const copy = await picked(BACKUP);
    const remove = jest.spyOn(files, 'removeFile').mockImplementationOnce(() => {
      throw new Error(`${BACKUP}: EIO`);
    });

    expect(() => copy.release()).not.toThrow();
    expect(report).toHaveBeenCalledTimes(1);
    expect(files.has(BACKUP)).toBe(true);

    remove.mockRestore();
    copies.empty();
    expect(files.has(BACKUP)).toBe(false);
  });

  it('do not stop a pick when the folder cannot be emptied', async () => {
    copies = createPickedCopies({
      files: () => {
        throw new Error('no FileStat');
      },
      reportError: () => {
        throw new Error('broken logger');
      },
    });

    await expect(copies.pick(async () => null)).resolves.toBeNull();
  });
});

describe('emptying the folder', () => {
  it('does nothing without the folder', () => {
    copies.empty();
    expect(files.calls).toEqual([]);
  });

  it('deletes only regular files with a UUID name, directly in the folder', () => {
    const elsewhere = '/app/Documents/data/home.db';
    const link = `${FOLDER}/${uuid('4')}.bin`;
    const nested = `${FOLDER}/${uuid('5')}/${uuid('6')}.bin`;
    const foreign = `${FOLDER}/notes.bin`;
    const socket = `${FOLDER}/${uuid('7')}`;
    files.addFile(elsewhere);
    files.addSymlink(link, elsewhere);
    files.addFile(nested);
    files.addFile(foreign);
    files.addOther(socket);
    files.addFile(LEFT_OVER);

    expect(() => copies.empty()).toThrow('the folder of picked files is unexpected: unknown-entry');

    expect(files.has(LEFT_OVER)).toBe(false);
    for (const kept of [elsewhere, link, nested, foreign, socket]) {
      expect(files.has(kept)).toBe(true);
    }
  });

  it.each(['link', 'file', 'link above'])('deletes nothing if the folder is a %s', (kind) => {
    const target = '/app/Documents/files';
    const file = `${target}/${uuid('1')}.bin`;
    files.addFile(file);
    if (kind === 'link') files.addSymlink(FOLDER, target);
    if (kind === 'file') files.addFile(FOLDER);
    if (kind === 'link above') {
      files.addFile(LEFT_OVER);
      jest.spyOn(files.stat, 'realpath').mockImplementation((path) => {
        return path === FOLDER ? target : path;
      });
    }

    expect(() => copies.empty()).toThrow('the folder of picked files is unexpected: not-a-folder');

    expect(files.calls).toEqual([]);
    expect(files.has(file)).toBe(true);
  });

  it('goes on after an entry that fails, then throws its error', () => {
    const failure = new Error('EIO');
    files.addFile(BACKUP);
    files.addFile(PDF);
    files.stat.failOn('lstat', BACKUP, failure);

    expect(() => copies.empty()).toThrow(failure);

    expect(files.has(BACKUP)).toBe(true);
    expect(files.has(PDF)).toBe(false);
  });

  it('takes an entry that is gone since the listing as deleted', () => {
    files.addDirectory(FOLDER);
    jest.spyOn(files, 'list').mockReturnValue([`${uuid('1')}.bin`]);

    expect(() => copies.empty()).not.toThrow();
  });
});
