/**
 * The look at the document directory of a restore without existing data (ADR-0057 §1): it runs only in
 * the one state in which `snapshots/` shows that there was data and nothing else does. Only reads.
 *
 * Every name is asked twice, in the native `list` and with `lstat`, and what either shows counts as
 * there. Both throw on every error, so what cannot be read never looks missing.
 */
import { joinPath, nameOf, SNAPSHOTS_FOLDER } from '../database/paths';
import type { RestoreRecoveryFiles } from './restore-recovery';
import { confirmingEntries, restorePaths, RestoreSwapPathRefusedError } from './restore-steps';

/**
 * Whether the device shows exactly that state:
 * - `snapshots/` is a folder at its own path;
 * - nothing sits at `data/`, `data.previous/`, `data.failed/`, `data.discard/`, `restore.json` and
 *   `restore-rollback.json`;
 * - at `restore-staging/` there is nothing (`staging` `none`), or a folder at its own path (`own`, once
 *   this run made it).
 *
 * `data.damaged-*` folders are allowed, with every suffix. Whatever sits at a name counts, a link too.
 *
 * @throws whatever `list`, `lstat` and `realpath` throw; the state is unknown then.
 */
export function isDataMissing(files: RestoreRecoveryFiles, staging: 'none' | 'own'): boolean {
  const { documentDirectory } = files;
  const paths = restorePaths(documentDirectory);
  const entries = confirmingEntries(files);
  const names = files.list(documentDirectory);
  const isThere = (path: string): boolean => names.includes(nameOf(path)) || !entries.isFree(path);
  const isOwnFolder = (path: string): boolean => {
    if (!names.includes(nameOf(path))) return false;
    try {
      entries.confirm(path, 'directory');
      return true;
    } catch (error) {
      // Missing, a link or another entry; every other error says nothing about the state.
      if (error instanceof RestoreSwapPathRefusedError) return false;
      throw error;
    }
  };
  const { data, previous, failed, discard, marker, rollbackMarker } = paths;
  if ([data, previous, failed, discard, marker, rollbackMarker].some(isThere)) return false;
  if (!isOwnFolder(joinPath(documentDirectory, SNAPSHOTS_FOLDER))) return false;
  return staging === 'own' ? isOwnFolder(paths.staging) : !isThere(paths.staging);
}
