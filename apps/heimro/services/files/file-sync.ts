/**
 * The sync port of the `stored-file-stat` module (ADR-0035 §2, amends ADR-0015): flushes a stored
 * file and its folders to storage before the row that names it is created (ADR-0011 §8). Its own
 * small interface beside `FileStat`, so adapters that only read file facts stay untouched.
 *
 * The native function and its `index.ts` wrapper come with the module issue of ADR-0035 §5 point
 * 1; the file service (`stored-files.ts`) writes against this interface and is tested with the
 * fake in `test-support/fake-file-sync.ts` until then.
 */
export interface FileSync {
  /**
   * Flushes the regular file at `filePath`, whose size must be `expectedSize` bytes, then every
   * folder from its parent up to and including `topDirectory`, to storage. Resolves only when all
   * of it is synced; rejects on every error, a refused path included. No error holds the path.
   */
  syncToStorage(filePath: string, topDirectory: string, expectedSize: number): Promise<void>;
}
