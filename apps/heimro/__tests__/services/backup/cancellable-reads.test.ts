import { describe, expect, it, jest } from '@jest/globals';

import type { ReadableFile } from '../../../services/backup/backup-archive';
import { BackupCancelledError, cancellableReads } from '../../../services/backup/cancellable-reads';

/** A handle over `bytes` that records whether it was closed. */
function fakeHandle(bytes: Uint8Array) {
  const close = jest.fn<() => void>();
  const handle: ReadableFile = {
    offset: 0,
    size: bytes.length,
    readBytes: (length) => {
      const start = handle.offset ?? 0;
      handle.offset = start + length;
      return Promise.resolve(bytes.slice(start, start + length));
    },
    close,
  };
  return { handle, close };
}

describe('cancellableReads', () => {
  it('reads, seeks and closes like the handle it wraps', async () => {
    const { handle, close } = fakeHandle(Uint8Array.of(1, 2, 3, 4));
    const openForReading = jest.fn((_path: string) => handle);
    const files = cancellableReads({ openForReading }, { aborted: false });

    const opened = files.openForReading('/doc/a.jpg');

    expect(openForReading).toHaveBeenCalledWith('/doc/a.jpg');
    expect(opened.size).toBe(4);
    opened.offset = 1;
    expect(await opened.readBytes(2)).toEqual(Uint8Array.of(2, 3));
    expect(opened.offset).toBe(3);
    opened.close();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('refuses the next read once the signal is aborted, and still closes', async () => {
    const { handle, close } = fakeHandle(Uint8Array.of(1, 2, 3, 4));
    const signal = { aborted: false };
    const files = cancellableReads({ openForReading: (_path: string) => handle }, signal);
    const opened = files.openForReading('/doc/a.jpg');
    await opened.readBytes(1);

    signal.aborted = true;

    await expect(opened.readBytes(1)).rejects.toBeInstanceOf(BackupCancelledError);
    expect(handle.offset).toBe(1);
    opened.close();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('keeps the other file operations', () => {
    const { handle } = fakeHandle(new Uint8Array());
    const createNew = jest.fn();

    const files = cancellableReads({ openForReading: () => handle, createNew }, { aborted: false });

    expect(files.createNew).toBe(createNew);
  });
});
