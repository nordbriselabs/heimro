/**
 * Proxy: a `FileStat` that loads the native module (ADR-0015 §4) on its first call, never when it
 * is created, so a load error fails the step that needs file facts and is mapped there.
 */
import type { FileStat } from './file-stat';

/** A `FileStat` that calls `load` on its first use and keeps what it returned. */
export function lazyFileStat(load: () => FileStat): FileStat {
  let loaded: FileStat | null = null;
  const fileStat = (): FileStat => {
    loaded ??= load();
    return loaded;
  };
  return {
    lstat: (path) => fileStat().lstat(path),
    realpath: (path) => fileStat().realpath(path),
  };
}
