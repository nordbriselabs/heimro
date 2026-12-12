/**
 * Test-only: `BackupSnapshotFiles` over `node:fs`, the stand-in for the app's expo-file-system
 * adapter, and a recording variant of any `BackupSnapshotFiles`. Runs on Node only; import it from
 * `*.test.ts`, never from source.
 */
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import type { BackupSnapshotFiles } from '../backup/working-copy';
import { nodeSnapshotFiles } from './node-snapshot-files';

/** How `nodeBackupFiles` answers. */
export interface NodeBackupFilesOptions {
  /** The folder stored paths are relative to: the test's `data/files/`. */
  readonly filesDir: string;
  /**
   * What `availableBytes()` returns; by default `Number.MAX_SAFE_INTEGER`, more than any test
   * needs.
   */
  readonly availableBytes?: number;
}

/**
 * `nodeSnapshotFiles`, plus `availableBytes` as configured and `storedFileSize` over `lstatSync`:
 * the size of a regular file, null for nothing there or anything else (a directory, a symbolic
 * link, a path through a file). As `BackupSnapshotFiles.storedFileSize` asks of the app's adapter,
 * it follows no symbolic link below `filesDir`, also not a linked folder on the way.
 */
export function nodeBackupFiles(options: NodeBackupFilesOptions): BackupSnapshotFiles {
  const { filesDir, availableBytes = Number.MAX_SAFE_INTEGER } = options;
  return {
    ...nodeSnapshotFiles,
    availableBytes: () => availableBytes,
    storedFileSize: (storedPath) => regularFileSize(filesDir, storedPath),
  };
}

/**
 * The size of the regular file at `storedPath` below `filesDir`, or null if there is none. Checks
 * every component on its own with `lstatSync`, which follows a link in every component but the
 * last: each folder on the way must be a real folder, not a link or a file. Other errors throw.
 */
function regularFileSize(filesDir: string, storedPath: string): number | null {
  const lastSlash = storedPath.lastIndexOf('/');
  const folders = lastSlash === -1 ? [] : storedPath.slice(0, lastSlash).split('/');
  let path = filesDir;
  for (const folder of folders) {
    path = join(path, folder);
    if (lstatSync(path, { throwIfNoEntry: false })?.isDirectory() !== true) return null;
  }
  const stats = lstatSync(join(path, storedPath.slice(lastSlash + 1)), { throwIfNoEntry: false });
  return stats?.isFile() === true ? stats.size : null;
}

/** One call of a port, with its arguments. */
export interface PortCall {
  readonly port: keyof BackupSnapshotFiles;
  readonly args: readonly string[];
}

/** What `recordingBackupFiles` returns. */
export interface RecordingBackupFiles {
  /** `inner`, recording every call before it runs. */
  readonly files: BackupSnapshotFiles;
  /** Every call so far, in order, also those that threw. */
  readonly calls: readonly PortCall[];
}

/**
 * Wraps `inner` so a test can assert what was asked of the ports: that nothing was renamed or
 * removed, and which paths `storedFileSize` got.
 */
export function recordingBackupFiles(inner: BackupSnapshotFiles): RecordingBackupFiles {
  const calls: PortCall[] = [];
  const record = (port: keyof BackupSnapshotFiles, ...args: string[]): void => {
    calls.push({ port, args });
  };
  return {
    calls,
    files: {
      exists: (path) => {
        record('exists', path);
        return inner.exists(path);
      },
      rename: (from, to) => {
        record('rename', from, to);
        inner.rename(from, to);
      },
      remove: (path) => {
        record('remove', path);
        inner.remove(path);
      },
      availableBytes: () => {
        record('availableBytes');
        return inner.availableBytes();
      },
      storedFileSize: (storedPath) => {
        record('storedFileSize', storedPath);
        return inner.storedFileSize(storedPath);
      },
    },
  };
}
