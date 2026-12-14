/**
 * An in-memory `BackupExclusion` for Jest (ADR-0039), so the services run without the native
 * module. It keeps the attribute per path, records every call in order – into a log the test may
 * share with other fakes, to check the order of steps – and makes calls on one path fail.
 * Outside `__tests__/`, because Jest runs every file there as a test file. Import it from tests
 * only.
 */
import type { BackupExclusion } from '../services/files/backup-exclusion';
import type { EntryKind } from '../services/database/data-folder';
import type { EntryStat, FileStat } from '../services/files/file-stat';

/** A `BackupExclusion` call of the fake. */
export type FakeBackupExclusionOperation = 'set' | 'read';

/** A `BackupExclusion` whose attributes and calls tests read and whose calls they make fail. */
export interface FakeBackupExclusion extends BackupExclusion {
  /** The paths whose attribute is `true`. Tests may add to it to start with an excluded entry. */
  readonly excluded: Set<string>;
  /** Every call so far, as `set <path> <true|false>` or `read <path>`, in order. */
  readonly calls: string[];
  /** Makes `operation` on exactly `path` throw `error` from now on. */
  failOn(operation: FakeBackupExclusionOperation, path: string, error: unknown): void;
  /** Makes `read` on exactly `path` return `value` from now on, whatever was set. */
  readAs(path: string, value: boolean): void;
}

/**
 * A fake with no attribute set.
 *
 * @param log where calls are recorded; pass the log of another fake to see the order of both.
 */
export function createFakeBackupExclusion(log: string[] = []): FakeBackupExclusion {
  const excluded = new Set<string>();
  const failures = new Map<string, unknown>();
  const forcedReads = new Map<string, boolean>();
  const failIfAsked = (operation: FakeBackupExclusionOperation, path: string): void => {
    const key = `${operation} ${path}`;
    if (failures.has(key)) throw failures.get(key);
  };
  return {
    excluded,
    calls: log,
    failOn: (operation, path, error) => {
      failures.set(`${operation} ${path}`, error);
    },
    readAs: (path, value) => {
      forcedReads.set(path, value);
    },
    setExcluded: (path, value) => {
      log.push(`set ${path} ${String(value)}`);
      failIfAsked('set', path);
      if (value) excluded.add(path);
      else excluded.delete(path);
    },
    isExcluded: (path) => {
      log.push(`read ${path}`);
      failIfAsked('read', path);
      return forcedReads.get(path) ?? excluded.has(path);
    },
  };
}

/**
 * A `FileStat` over a fake's `kind` (`missing`, `file`, `directory`), for services whose fake files
 * have no `FileStat` of their own. `realpath` returns the path unchanged.
 */
export function fileStatOverKind(kind: (path: string) => EntryKind): FileStat {
  return {
    lstat: (path): EntryStat | null => {
      const found = kind(path);
      if (found === 'missing') return null;
      return found === 'file' ? { type: 'file', size: 0 } : { type: 'directory' };
    },
    realpath: (path) => path,
  };
}
