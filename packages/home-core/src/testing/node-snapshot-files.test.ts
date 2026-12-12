import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { nodeSnapshotFiles } from './node-snapshot-files';

let directory: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'home-core-files-'));
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

describe('nodeSnapshotFiles', () => {
  it('tells whether a file exists, renames and removes it', () => {
    const from = join(directory, 'a');
    const to = join(directory, 'b');
    writeFileSync(from, 'synthetic');

    expect(nodeSnapshotFiles.exists(from)).toBe(true);
    nodeSnapshotFiles.rename(from, to);
    expect([existsSync(from), readFileSync(to, 'utf8')]).toEqual([false, 'synthetic']);
    nodeSnapshotFiles.remove(to);
    expect(nodeSnapshotFiles.exists(to)).toBe(false);
  });

  it('refuses to rename onto an existing file and leaves both as they were', () => {
    const from = join(directory, 'a');
    const to = join(directory, 'b');
    writeFileSync(from, 'new');
    writeFileSync(to, 'old');

    expect(() => nodeSnapshotFiles.rename(from, to)).toThrow('rename target exists');
    expect([readFileSync(from, 'utf8'), readFileSync(to, 'utf8')]).toEqual(['new', 'old']);
  });

  it('counts a symbolic link as an entry without following it, also a dangling one', () => {
    const link = join(directory, 'link');
    symlinkSync(join(directory, 'missing'), link);

    expect(existsSync(link)).toBe(false);
    expect(nodeSnapshotFiles.exists(link)).toBe(true);
    expect(nodeSnapshotFiles.exists(join(directory, 'missing'))).toBe(false);
  });

  it('refuses to rename onto a dangling symbolic link', () => {
    const from = join(directory, 'a');
    const link = join(directory, 'link');
    writeFileSync(from, 'new');
    symlinkSync(join(directory, 'missing'), link);

    expect(() => nodeSnapshotFiles.rename(from, link)).toThrow('rename target exists');
    expect(readFileSync(from, 'utf8')).toBe('new');
  });

  it('refuses to remove a directory and deletes nothing in it', () => {
    const folder = join(directory, 'folder');
    mkdirSync(folder);
    writeFileSync(join(folder, 'inner'), 'synthetic');

    expect(() => nodeSnapshotFiles.remove(folder)).toThrow();
    expect(readFileSync(join(folder, 'inner'), 'utf8')).toBe('synthetic');
  });
});
