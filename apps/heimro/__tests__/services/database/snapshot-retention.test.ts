import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import { databaseLayout, parseSnapshotName } from '../../../services/database/paths';
import {
  pruneSnapshots,
  removeUndoneSnapshot,
  SNAPSHOT_MAX_AGE_MS,
  SNAPSHOTS_KEPT,
  SnapshotRemovalFailedError,
  snapshotsToDelete,
} from '../../../services/database/snapshot-retention';
import {
  createFakeDatabaseFiles,
  FAKE_DOCUMENT_DIRECTORY,
  type FakeDatabaseFiles,
} from '../../../test-support/fake-database-files';

const NOW = 1795107600000;
const DAY = 86_400_000;
const SNAPSHOTS_DIRECTORY = `${FAKE_DOCUMENT_DIRECTORY}/snapshots`;

/** The name of a copy from version 1 to 2, taken at `takenAt`. */
function copy(takenAt: number, fromVersion = 1, toVersion = 2): string {
  return `pre-migration-${fromVersion}-${toVersion}-${takenAt}.db`;
}

const NEWEST = copy(NOW, 4, 5);

describe('the retention constants', () => {
  it('keep three copies and allow 180 days', () => {
    expect(SNAPSHOTS_KEPT).toBe(3);
    expect(SNAPSHOT_MAX_AGE_MS).toBe(180 * DAY);
  });
});

describe('removeUndoneSnapshot', () => {
  const layout = databaseLayout(FAKE_DOCUMENT_DIRECTORY);
  const inDocuments = (path: string): string => `${FAKE_DOCUMENT_DIRECTORY}/${path}`;
  const path = inDocuments(`snapshots/${NEWEST}`);
  let files: FakeDatabaseFiles;
  let reportError: jest.Mock<(error: unknown) => void>;

  beforeEach(() => {
    files = createFakeDatabaseFiles();
    files.addFile(inDocuments('data/home.db'));
    files.addFile(path);
    files.addFile(inDocuments(`snapshots/${copy(NOW - 900 * DAY)}`));
    files.addFile(`${path}.partial`);
    reportError = jest.fn<(error: unknown) => void>();
  });

  it('deletes the named copy and nothing else', () => {
    const before = files.entries();

    removeUndoneSnapshot(files, layout, path, reportError);

    expect(files.entries()).toEqual(before.filter((entry) => entry !== `snapshots/${NEWEST}`));
    expect(reportError).not.toHaveBeenCalled();
  });

  it.each([
    'restore.json',
    'restore-rollback.json',
    'data.previous/home.db',
    'data.failed/home.db',
  ])('deletes nothing while %s shows an unfinished rollback', (entry) => {
    files.addFile(inDocuments(entry));
    const before = files.entries();

    removeUndoneSnapshot(files, layout, path, reportError);

    expect(files.entries()).toEqual(before);
  });

  it.each(['no data/', 'an empty data/'])('deletes and creates nothing with %s', (label) => {
    files = createFakeDatabaseFiles();
    files.addFile(path);
    if (label !== 'no data/') files.addDirectory(inDocuments('data'));
    const before = files.entries();

    removeUndoneSnapshot(files, layout, path, reportError);

    expect(files.entries()).toEqual(before);
  });

  it.each([
    'data/home.db',
    `data/${NEWEST}`,
    `snapshots/old/${NEWEST}`,
    `snapshots/${NEWEST}.partial`,
    'snapshots/notes.txt',
  ])('never deletes %s, which is no copy in snapshots/', (entry) => {
    files.addFile(inDocuments(entry));
    const before = files.entries();

    removeUndoneSnapshot(files, layout, inDocuments(entry), reportError);

    expect(files.entries()).toEqual(before);
  });

  it.each(['kind', 'list', 'remove'] as const)('only reports it if %s fails', (operation) => {
    const cause = new Error('/private/secret/path');
    const failing = {
      ...files,
      [operation]: () => {
        throw cause;
      },
    };

    removeUndoneSnapshot(failing, layout, path, reportError);

    expect(files.exists(path)).toBe(true);
    expect(reportError.mock.calls).toEqual([[expect.any(SnapshotRemovalFailedError)]]);
    const reported = reportError.mock.calls[0]?.[0];
    expect(reported).toMatchObject({ cause });
    expect(String(reported)).not.toContain('/private');
  });
});

describe('snapshotsToDelete', () => {
  it('deletes the oldest of four copies', () => {
    const names = [copy(NOW - 3 * DAY), NEWEST, copy(NOW - DAY), copy(NOW - 2 * DAY)];

    expect(snapshotsToDelete(names, NEWEST)).toEqual([copy(NOW - 3 * DAY)]);
  });

  it('deletes every copy beyond the newest three, oldest last', () => {
    const names = [NEWEST, ...[1, 2, 3, 4, 5].map((days) => copy(NOW - days * DAY))];

    expect(snapshotsToDelete(names, NEWEST)).toEqual([
      copy(NOW - 3 * DAY),
      copy(NOW - 4 * DAY),
      copy(NOW - 5 * DAY),
    ]);
  });

  it.each([
    ['one copy', [NEWEST]],
    ['two copies', [NEWEST, copy(NOW - DAY)]],
    ['three copies', [copy(NOW - 2 * DAY), NEWEST, copy(NOW - DAY)]],
  ])('deletes nothing with %s', (_label, names) => {
    expect(snapshotsToDelete(names, NEWEST)).toEqual([]);
  });

  it('deletes the second-newest copy one millisecond past 180 days', () => {
    const tooOld = copy(NOW - SNAPSHOT_MAX_AGE_MS - 1);

    expect(snapshotsToDelete([NEWEST, tooOld], NEWEST)).toEqual([tooOld]);
  });

  it('keeps a copy exactly 180 days older than the new one', () => {
    expect(snapshotsToDelete([NEWEST, copy(NOW - SNAPSHOT_MAX_AGE_MS)], NEWEST)).toEqual([]);
  });

  it('keeps a recent second copy but deletes a third past 180 days', () => {
    const tooOld = copy(NOW - 200 * DAY);

    expect(snapshotsToDelete([NEWEST, copy(NOW - DAY), tooOld], NEWEST)).toEqual([tooOld]);
  });

  it('deletes every old copy when all are past 180 days, but never the new one', () => {
    const old = [copy(NOW - 181 * DAY), copy(NOW - 400 * DAY), copy(NOW - 900 * DAY)];

    expect(snapshotsToDelete([...old, NEWEST], NEWEST)).toEqual(old);
  });

  it('keeps the new copy and the two highest others when the clock went backwards', () => {
    const backwards = copy(NOW - 10 * DAY, 4, 5);
    const names = [backwards, copy(NOW), copy(NOW - DAY), copy(NOW - 2 * DAY)];

    expect(snapshotsToDelete(names, backwards)).toEqual([copy(NOW - 2 * DAY)]);
  });

  it('keeps a future-dated copy and counts it among the three', () => {
    const future = copy(NOW + 1000 * DAY);
    const names = [NEWEST, future, copy(NOW - DAY), copy(NOW - 2 * DAY)];

    expect(snapshotsToDelete(names, NEWEST)).toEqual([copy(NOW - 2 * DAY)]);
  });

  it('breaks a tie of equal ms by name, whatever the listing order', () => {
    const tied = [copy(NOW - DAY, 1, 2), copy(NOW - DAY, 2, 3), copy(NOW - DAY, 3, 4)];

    expect(snapshotsToDelete([NEWEST, ...tied], NEWEST)).toEqual([tied[0]]);
    expect(snapshotsToDelete([...tied].reverse().concat(NEWEST), NEWEST)).toEqual([tied[0]]);
  });

  it('handles a name listed twice without deleting what it keeps', () => {
    const second = copy(NOW - DAY);

    expect(snapshotsToDelete([NEWEST, second, second], NEWEST)).toEqual([]);
  });

  it('never returns a name that is no copy', () => {
    const unknown = [
      'home.db',
      `${copy(NOW - 900 * DAY)}.partial`,
      `${copy(NOW - 900 * DAY)}-wal`,
      `${copy(NOW - 900 * DAY)}-shm`,
      `${copy(NOW - 900 * DAY)}-journal`,
      'pre-migration-01-2-1.db',
      'notes.txt',
    ];
    const names = [NEWEST, ...unknown, copy(NOW - 900 * DAY)];

    expect(snapshotsToDelete(names, NEWEST)).toEqual([copy(NOW - 900 * DAY)]);
  });

  it.each([
    ['is no copy name', 'home.db'],
    ['is a partial copy', `${NEWEST}.partial`],
    ['is the empty string', ''],
  ])('deletes nothing when the new copy %s', (_label, newestName) => {
    const names = [newestName, ...[1, 2, 3, 4, 900].map((days) => copy(NOW - days * DAY))];

    expect(snapshotsToDelete(names, newestName)).toEqual([]);
  });

  it('deletes nothing when the new copy is missing from the listing', () => {
    const names = [1, 2, 3, 4, 900].map((days) => copy(NOW - days * DAY));

    expect(snapshotsToDelete(names, NEWEST)).toEqual([]);
  });

  it('returns only listed copy names, never the new copy', () => {
    const names = [
      NEWEST,
      'home.db',
      `${NEWEST}.partial`,
      copy(NOW + DAY),
      copy(NOW - 181 * DAY),
      ...[1, 2, 3, 50, 179, 180, 181, 365].map((days) => copy(NOW - days * DAY, 2, 3)),
    ];

    const result = snapshotsToDelete(names, NEWEST);

    expect(result.length).toBeGreaterThan(0);
    for (const name of result) {
      expect(names).toContain(name);
      expect(name).not.toBe(NEWEST);
      expect(parseSnapshotName(name)).not.toBeNull();
    }
    expect(names.length - result.length).toBeGreaterThanOrEqual(SNAPSHOTS_KEPT);
  });
});

describe('pruneSnapshots', () => {
  let files: FakeDatabaseFiles;
  let reportError: jest.Mock<(error: unknown) => void>;
  const newestPath = `${SNAPSHOTS_DIRECTORY}/${NEWEST}`;

  beforeEach(() => {
    files = createFakeDatabaseFiles();
    reportError = jest.fn<(error: unknown) => void>();
    files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/data/home.db`);
    files.addFile(newestPath);
  });

  function addCopies(...names: string[]): void {
    for (const name of names) files.addFile(`${SNAPSHOTS_DIRECTORY}/${name}`);
  }

  it('deletes exactly the planned copies and leaves everything else alone', () => {
    addCopies(copy(NOW - DAY), copy(NOW - 2 * DAY), copy(NOW - 3 * DAY), copy(NOW - 4 * DAY));
    addCopies(`${copy(NOW - 900 * DAY)}.partial`, 'notes.txt');
    files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/data/files/photo.jpg`);

    pruneSnapshots(files, SNAPSHOTS_DIRECTORY, newestPath, reportError);

    expect(files.entries()).toEqual([
      'data',
      'data/files',
      'data/files/photo.jpg',
      'data/home.db',
      'snapshots',
      'snapshots/notes.txt',
      `snapshots/${copy(NOW - 900 * DAY)}.partial`,
      `snapshots/${copy(NOW - 2 * DAY)}`,
      `snapshots/${copy(NOW - DAY)}`,
      `snapshots/${NEWEST}`,
    ]);
    expect(reportError).not.toHaveBeenCalled();
  });

  it('reports a failing deletion, deletes the others and does not throw', () => {
    addCopies(copy(NOW - DAY), copy(NOW - 2 * DAY), copy(NOW - 3 * DAY), copy(NOW - 4 * DAY));
    const failing = `${SNAPSHOTS_DIRECTORY}/${copy(NOW - 3 * DAY)}`;
    const removeError = new Error(`cannot delete ${failing}`);
    const flaky = {
      ...files,
      remove: (path: string) => {
        if (path === failing) throw removeError;
        files.remove(path);
      },
    };

    expect(() => pruneSnapshots(flaky, SNAPSHOTS_DIRECTORY, newestPath, reportError)).not.toThrow();

    expect(files.exists(failing)).toBe(true);
    expect(files.exists(`${SNAPSHOTS_DIRECTORY}/${copy(NOW - 4 * DAY)}`)).toBe(false);
    expect(reportError).toHaveBeenCalledTimes(1);
    const reported = reportError.mock.calls[0]?.[0];
    expect(reported).toBeInstanceOf(SnapshotRemovalFailedError);
    expect(reported).toMatchObject({ code: 'snapshotRemovalFailed', cause: removeError });
  });

  it('reports a failing listing and deletes nothing', () => {
    addCopies(copy(NOW - DAY), copy(NOW - 2 * DAY), copy(NOW - 3 * DAY));
    const remove = jest.fn<(path: string) => void>();
    const listError = new Error('io');
    const unreadable = {
      remove,
      list: () => {
        throw listError;
      },
    };

    expect(() =>
      pruneSnapshots(unreadable, SNAPSHOTS_DIRECTORY, newestPath, reportError),
    ).not.toThrow();

    expect(remove).not.toHaveBeenCalled();
    expect(reportError).toHaveBeenCalledWith(expect.any(SnapshotRemovalFailedError));
    expect(reportError.mock.calls[0]?.[0]).toMatchObject({ cause: listError });
  });

  it.each([
    ['outside snapshots/', `${FAKE_DOCUMENT_DIRECTORY}/data/${NEWEST}`],
    ['in a folder below snapshots/', `${SNAPSHOTS_DIRECTORY}/old/${NEWEST}`],
  ])('deletes nothing when the new copy lies %s', (_label, path) => {
    files.addFile(path);
    addCopies(copy(NOW - DAY), copy(NOW - 2 * DAY), copy(NOW - 3 * DAY), copy(NOW - 900 * DAY));
    const before = files.entries();

    pruneSnapshots(files, SNAPSHOTS_DIRECTORY, path, reportError);

    expect(files.entries()).toEqual(before);
    expect(reportError).not.toHaveBeenCalled();
  });

  it('reports a malformed path of the new copy and deletes nothing', () => {
    addCopies(copy(NOW - DAY), copy(NOW - 2 * DAY), copy(NOW - 3 * DAY));
    const before = files.entries();

    pruneSnapshots(files, SNAPSHOTS_DIRECTORY, `${SNAPSHOTS_DIRECTORY}/`, reportError);

    expect(files.entries()).toEqual(before);
    expect(reportError).toHaveBeenCalledWith(expect.any(SnapshotRemovalFailedError));
  });

  it('reports a directory named like an old copy and leaves it in place', () => {
    const lookalike = `${SNAPSHOTS_DIRECTORY}/${copy(NOW - 900 * DAY)}`;
    files.addDirectory(lookalike);

    pruneSnapshots(files, SNAPSHOTS_DIRECTORY, newestPath, reportError);

    expect(files.kind(lookalike)).toBe('directory');
    expect(reportError).toHaveBeenCalledWith(expect.any(SnapshotRemovalFailedError));
  });

  it('reports errors whose message names no path', () => {
    addCopies(copy(NOW - DAY), copy(NOW - 2 * DAY), copy(NOW - 3 * DAY));
    const leaky = {
      list: () => files.list(SNAPSHOTS_DIRECTORY),
      remove: (path: string) => {
        throw new Error(`cannot delete ${path}`);
      },
    };

    pruneSnapshots(leaky, SNAPSHOTS_DIRECTORY, newestPath, reportError);

    expect(reportError).toHaveBeenCalledTimes(1);
    const reported = reportError.mock.calls[0]?.[0];
    expect(reported).toBeInstanceOf(Error);
    expect(String(reported)).not.toContain('/');
    expect(String(reported)).not.toContain('pre-migration');
  });
});
