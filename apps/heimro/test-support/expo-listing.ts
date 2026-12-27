/**
 * The native `list` and `removeEmptyDirectory` for tests whose `expo-file-system` is a fake: they work
 * on what the fake holds, so a delete through the fake shows up in the next listing. Unlike the real
 * ones they do not model links or types; the adapters under test read only the names and `lstat` each
 * of them. The delete is recorded by the fake as `Directory.delete`, but recurses into nothing.
 *
 * Outside `__tests__/`, because Jest runs every file there as a test file. Import it from tests
 * only.
 */
import { Directory } from 'expo-file-system';

import { pathToFileUri } from '../services/database/paths';
import type { FileStat, ListingFileStat } from '../services/files/file-stat';

/** `stat` with a `list` and a `removeEmptyDirectory` over the mocked `expo-file-system`. */
export function withExpoListing(stat: FileStat): ListingFileStat {
  return {
    lstat: (path) => stat.lstat(path),
    realpath: (path) => stat.realpath(path),
    list: (path) =>
      new Directory(pathToFileUri(path))
        .list()
        .map((entry) => ({ name: entry.name, type: 'other' })),
    removeEmptyDirectory: (path) => {
      const directory = new Directory(pathToFileUri(path));
      if (directory.list().length > 0) throw new Error('fake: ENOTEMPTY');
      directory.delete();
    },
  };
}
