/**
 * The native `list`, `unlink` and `removeEmptyDirectory` for tests whose `expo-file-system` is a fake: they
 * work on what the fake holds, so a delete through the fake shows up in the next listing. Unlike the real
 * ones `list` does not model links or types; the adapters under test read only the names and `lstat` each
 * of them. `unlink` refuses every folder, also an empty one, by the `lstat` of `stat`.
 *
 * The fake records an `unlink` as `NativeUnlink.delete`, so a test sees a wrong `File.delete()`, and a
 * `removeEmptyDirectory` as `Directory.delete`. Neither recurses.
 *
 * Outside `__tests__/`, because Jest runs every file there as a test file. Import it from tests
 * only.
 */
import { Directory, File } from 'expo-file-system';

import { pathToFileUri } from '../services/database/paths';
import type { FileStat, FileTree } from '../services/files/file-stat';

/** The fakes record a call under the name of its class, which tells it from `File.delete()`. */
class NativeUnlink extends File {}

/** `stat` with the listing and the deletes over the mocked `expo-file-system`. */
export function withExpoListing(stat: FileStat): FileTree {
  return {
    lstat: (path) => stat.lstat(path),
    realpath: (path) => stat.realpath(path),
    list: (path) =>
      new Directory(pathToFileUri(path))
        .list()
        .map((entry) => ({ name: entry.name, type: 'other' })),
    unlink: (path) => {
      const entry = stat.lstat(path);
      if (entry === null) throw new Error('fake: ENOENT');
      if (entry.type === 'directory') throw new Error('fake: EISDIR');
      new NativeUnlink(pathToFileUri(path)).delete();
    },
    removeEmptyDirectory: (path) => {
      const directory = new Directory(pathToFileUri(path));
      if (directory.list().length > 0) throw new Error('fake: ENOTEMPTY');
      directory.delete();
    },
  };
}
