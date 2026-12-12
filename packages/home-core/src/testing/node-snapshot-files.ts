/**
 * Test-only: `SnapshotFiles` over `node:fs`, the stand-in for the app's expo-file-system adapter.
 * Runs on Node only; import it from `*.test.ts`, never from source.
 */
import { lstatSync, renameSync, rmSync } from 'node:fs';
import type { SnapshotFiles } from '../migrations/snapshot';

/**
 * True if any entry sits at `path`, a symbolic link included, without following it (`existsSync`
 * follows links and is false for a dangling one). Other errors than a missing entry still throw.
 */
const entryExists = (path: string): boolean =>
  lstatSync(path, { throwIfNoEntry: false }) !== undefined;

/**
 * Node's `renameSync` replaces an existing target; the port promises to fail instead.
 *
 * Test-only shortcut: `rename` checks that the target is free, then moves, which is not atomic. It
 * is good enough for single-threaded tests, but the app's adapter must use the platform's atomic
 * no-replace move (see `SnapshotFiles.rename`), never this pattern.
 */
export const nodeSnapshotFiles: SnapshotFiles = {
  exists: entryExists,
  rename: (from, to) => {
    if (entryExists(to)) throw new Error(`rename target exists: ${to}`);
    renameSync(from, to);
  },
  remove: (path) => rmSync(path),
};
