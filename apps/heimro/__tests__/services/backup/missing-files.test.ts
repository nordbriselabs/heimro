import { describe, expect, it, jest } from '@jest/globals';

import { findMissingFiles } from '../../../services/backup/missing-files';

// Synthetic paths only.

const pathsOf = (count: number): readonly string[] =>
  Array.from({ length: count }, (_, index) => `photo/${index}.jpg`);

const GO_ON = { aborted: false };

/** A clock on which each checked file takes `msPerFile`, and how many files each pause came after. */
function search(storedPaths: readonly string[], missing: readonly string[], msPerFile: number) {
  let now = 0;
  let checked = 0;
  const pausedAfter: number[] = [];
  const result = findMissingFiles({
    storedPaths,
    signal: GO_ON,
    isMissing: (path) => {
      now += msPerFile;
      checked += 1;
      return missing.includes(path);
    },
    now: () => now,
    pause: () => {
      pausedAfter.push(checked);
      return Promise.resolve();
    },
  });
  return { result, pausedAfter };
}

describe('findMissingFiles', () => {
  it('gives the missing ones in their order, and none for none', async () => {
    const paths = pathsOf(5);

    await expect(search(paths, ['photo/3.jpg', 'photo/1.jpg'], 0).result).resolves.toEqual([
      'photo/1.jpg',
      'photo/3.jpg',
    ]);
    await expect(search(paths, [], 0).result).resolves.toEqual([]);
    await expect(search([], [], 0).result).resolves.toEqual([]);
  });

  it('checks every file once and pauses after each 16 ms of work', async () => {
    const { result, pausedAfter } = search(pathsOf(20), ['photo/19.jpg'], 4);

    await expect(result).resolves.toEqual(['photo/19.jpg']);
    expect(pausedAfter).toEqual([4, 8, 12, 16]);
  });

  it('never pauses for a few files', async () => {
    const { result, pausedAfter } = search(pathsOf(3), [], 4);

    await result;
    expect(pausedAfter).toEqual([]);
  });

  it('counts the time of a pause as no work', async () => {
    let now = 0;
    const pause = jest.fn(() => {
      now += 1000;
      return Promise.resolve();
    });

    await findMissingFiles({
      storedPaths: pathsOf(8),
      signal: GO_ON,
      isMissing: () => {
        now += 4;
        return false;
      },
      now: () => now,
      pause,
    });

    expect(pause).toHaveBeenCalledTimes(1);
  });

  it('rejects if a file cannot be checked, so none is wrongly called there', async () => {
    const failing = findMissingFiles({
      storedPaths: pathsOf(2),
      signal: GO_ON,
      isMissing: () => {
        throw new Error('fake: EIO');
      },
      now: () => 0,
      pause: () => Promise.resolve(),
    });

    await expect(failing).rejects.toThrow('fake: EIO');
  });

  // #698
  it('checks no further file once it was called off in a pause, and gives no result', async () => {
    const signal = { aborted: false };
    let now = 0;
    const isMissing = jest.fn(() => {
      now += 16;
      return true;
    });

    const result = findMissingFiles({
      storedPaths: pathsOf(3),
      signal,
      isMissing,
      now: () => now,
      pause: () => {
        signal.aborted = true;
        return Promise.resolve();
      },
    });

    await expect(result).resolves.toBeNull();
    expect(isMissing).toHaveBeenCalledTimes(1);
  });

  it.each([0, 2])('gives no result if it was called off before, with %i files', async (count) => {
    const isMissing = jest.fn(() => false);

    const result = findMissingFiles({
      storedPaths: pathsOf(count),
      signal: { aborted: true },
      isMissing,
      now: () => 0,
      pause: () => Promise.resolve(),
    });

    await expect(result).resolves.toBeNull();
    expect(isMissing).not.toHaveBeenCalled();
  });
});
