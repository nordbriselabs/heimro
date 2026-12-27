/**
 * Wiring: the live `StoredFileWrites` port of the file service (ADR-0040). It runs over the
 * writing functions of the local Expo module `modules/stored-file-stat` – `createDirectory`,
 * `writeNewFile` and `copyNewFile` (ADR-0060 §3), an exclusive create that never follows a link –
 * not over expo-file-system, which cannot promise that (ADR-0040, "Context").
 *
 * The module loads on the port's first call, never when this file is imported or the port is
 * created, as the `FileSync` port loads (ADR-0035 §2, ADR-0015 §4). A successful load is kept for
 * the port's lifetime; a failed one is tried again on the next call. A load failure is the port's
 * load error, `FileStatUnavailableError`: `createDirectory` throws it, `writeNewFile` and
 * `copyNewFile` reject with it. Its message holds no path and no platform text, whatever the load
 * threw.
 */
import { FileStatUnavailableError, loadStoredFileWrites } from '../../modules/stored-file-stat';
import type { StoredFileWrites } from './stored-files';

/**
 * The live port. The photo save (#35) passes it as `StoredFilesDeps.writes`.
 *
 * @param load loads the port, `loadStoredFileWrites` on the device.
 */
export function createDeviceStoredFileWrites(
  load: () => StoredFileWrites = loadStoredFileWrites,
): StoredFileWrites {
  let loaded: StoredFileWrites | null = null;
  const port = (): StoredFileWrites => {
    if (loaded === null) {
      try {
        loaded = load();
      } catch {
        // What `load` threw may name a path or hold a platform message (#10 rule 7).
        throw new FileStatUnavailableError();
      }
    }
    return loaded;
  };
  return {
    createDirectory: (path) => {
      port().createDirectory(path);
    },
    // `async`, so a load failure is a rejection, never a synchronous throw.
    writeNewFile: async (path, bytes) => port().writeNewFile(path, bytes),
    copyNewFile: async (sourcePath, destinationPath, expectedSize) =>
      port().copyNewFile(sourcePath, destinationPath, expectedSize),
  };
}
