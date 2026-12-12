import { lstatSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BackupSnapshotFiles } from '../backup/working-copy';
import { nodeBackupFiles, recordingBackupFiles } from './node-backup-files';

// Synthetic files only.

let directory: string;
let filesDir: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'home-core-backup-files-'));
  filesDir = join(directory, 'files');
  mkdirSync(join(filesDir, 'photo'), { recursive: true });
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

describe('nodeBackupFiles', () => {
  it('reports the size of a regular file below the files folder', () => {
    writeFileSync(join(filesDir, 'photo', 'a.jpg'), Buffer.alloc(1234));

    expect(nodeBackupFiles({ filesDir }).storedFileSize('photo/a.jpg')).toBe(1234);
  });

  it('reports null for nothing there, a folder, a symbolic link and a path through a file', () => {
    writeFileSync(join(filesDir, 'photo', 'a.jpg'), 'synthetic');
    mkdirSync(join(filesDir, 'photo', 'folder.jpg'));
    symlinkSync(join(filesDir, 'photo', 'a.jpg'), join(filesDir, 'photo', 'link.jpg'));
    const files = nodeBackupFiles({ filesDir });

    expect(
      ['photo/missing.jpg', 'photo/folder.jpg', 'photo/link.jpg', 'photo/a.jpg/b.jpg'].map(
        (storedPath) => files.storedFileSize(storedPath),
      ),
    ).toEqual([null, null, null, null]);
  });

  it('reports null for a file below a linked folder, and for a missing folder on the way', () => {
    const outside = join(directory, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'a.jpg'), Buffer.alloc(99));
    rmSync(join(filesDir, 'photo'), { recursive: true });
    symlinkSync(outside, join(filesDir, 'photo'));
    const files = nodeBackupFiles({ filesDir });

    // lstat on the whole path follows the linked folder and finds the file outside `filesDir`.
    expect(lstatSync(join(filesDir, 'photo', 'a.jpg')).isFile()).toBe(true);
    expect(files.storedFileSize('photo/a.jpg')).toBeNull();
    expect(files.storedFileSize('document/2026/a.pdf')).toBeNull();
  });

  it('reports the size of a file several folders deep, and of one in the files folder', () => {
    mkdirSync(join(filesDir, 'document', '2026'), { recursive: true });
    writeFileSync(join(filesDir, 'document', '2026', 'a.pdf'), Buffer.alloc(321));
    writeFileSync(join(filesDir, 'top.pdf'), Buffer.alloc(12));
    const files = nodeBackupFiles({ filesDir });

    expect(files.storedFileSize('document/2026/a.pdf')).toBe(321);
    expect(files.storedFileSize('top.pdf')).toBe(12);
  });

  // A name longer than the file system allows (255 bytes) fails whoever asks, root included.
  it('throws any other error of the file system', () => {
    const files = nodeBackupFiles({ filesDir });

    expect(() => files.storedFileSize(`photo/${'a'.repeat(300)}`)).toThrow(/ENAMETOOLONG/);
  });

  it('returns the configured free storage, or plenty by default', () => {
    expect(nodeBackupFiles({ filesDir, availableBytes: 42 }).availableBytes()).toBe(42);
    expect(nodeBackupFiles({ filesDir }).availableBytes()).toBe(Number.MAX_SAFE_INTEGER);
  });

  it('keeps the copy ports of nodeSnapshotFiles', () => {
    const files = nodeBackupFiles({ filesDir });
    const from = join(directory, 'a');
    writeFileSync(from, 'synthetic');

    files.rename(from, join(directory, 'b'));
    expect([files.exists(from), files.exists(join(directory, 'b'))]).toEqual([false, true]);
    files.remove(join(directory, 'b'));
    expect(files.exists(join(directory, 'b'))).toBe(false);
  });
});

describe('recordingBackupFiles', () => {
  it('records every call with its arguments, in order, and passes each through', () => {
    writeFileSync(join(filesDir, 'photo', 'a.jpg'), Buffer.alloc(7));
    const from = join(directory, 'a');
    const to = join(directory, 'b');
    writeFileSync(from, 'synthetic');
    const { files, calls } = recordingBackupFiles(nodeBackupFiles({ filesDir, availableBytes: 9 }));

    const results = [
      files.exists(from),
      files.availableBytes(),
      files.storedFileSize('photo/a.jpg'),
      files.rename(from, to),
      files.remove(to),
      files.exists(to),
    ];

    expect(results).toEqual([true, 9, 7, undefined, undefined, false]);
    expect(calls).toEqual([
      { port: 'exists', args: [from] },
      { port: 'availableBytes', args: [] },
      { port: 'storedFileSize', args: ['photo/a.jpg'] },
      { port: 'rename', args: [from, to] },
      { port: 'remove', args: [to] },
      { port: 'exists', args: [to] },
    ]);
  });

  it('records a call that throws, and rethrows its error', () => {
    const failure = new Error('synthetic port failure');
    const throwing: BackupSnapshotFiles = {
      ...nodeBackupFiles({ filesDir }),
      storedFileSize: () => {
        throw failure;
      },
    };
    const { files, calls } = recordingBackupFiles(throwing);

    expect(() => files.storedFileSize('photo/a.jpg')).toThrow(failure);
    expect(calls).toEqual([{ port: 'storedFileSize', args: ['photo/a.jpg'] }]);
  });
});
