import { beforeEach, describe, expect, it } from '@jest/globals';

import {
  applyDeviceBackupExclusionAtStart,
  EXCLUDED_FOLDERS,
  excludeFromDeviceBackup,
  includeStagingInDeviceBackup,
  readDeviceBackupStates,
  StagingInclusionError,
  type DeviceBackupDeps,
  type DeviceBackupReport,
} from '../../../services/files/backup-exclusion';
import {
  createFakeBackupExclusion,
  type FakeBackupExclusion,
} from '../../../test-support/fake-backup-exclusion';
import { createFakeFileStat, type FakeFileStat } from '../../../test-support/fake-file-stat';

// Synthetic paths only. The port is a recording fake; the native module has its own tests
// (`__tests__/modules/backup-exclusion.test.ts`).

const DOCUMENTS = '/var/mobile/Documents';
const BACKUPS = `${DOCUMENTS}/backups`;
const BACKUP_WORK = `${DOCUMENTS}/backup-work`;
const STAGING = `${DOCUMENTS}/restore-staging`;
const SNAPSHOTS = `${DOCUMENTS}/snapshots`;
const DATA = `${DOCUMENTS}/data`;

/** An error whose message names a path, as a platform error might. */
class PathError extends Error {
  override readonly name = 'PathError';

  constructor() {
    super(`failed at ${DOCUMENTS}/backups`);
  }
}

/** Marks errors the wiring would take for "module not loaded". */
class UnavailableError extends Error {
  override readonly name = 'UnavailableError';
}

const isUnavailable = (error: unknown): boolean => error instanceof UnavailableError;

let stat: FakeFileStat;
let exclusion: FakeBackupExclusion;
let deps: DeviceBackupDeps;
let reports: DeviceBackupReport[];
const report = (entry: DeviceBackupReport): void => {
  reports.push(entry);
};

beforeEach(() => {
  stat = createFakeFileStat();
  stat.addDirectory(DOCUMENTS);
  exclusion = createFakeBackupExclusion();
  deps = { documentDirectory: DOCUMENTS, fileStat: stat, exclusion };
  reports = [];
});

/** No report holds a path or more than its three fields. */
function expectNoPathInReports(): void {
  for (const entry of reports) {
    expect(Object.keys(entry).sort()).toEqual(['code', 'name', 'step']);
    expect(JSON.stringify(entry)).not.toContain('/');
  }
}

describe('excludeFromDeviceBackup', () => {
  it.each([BACKUPS, BACKUP_WORK, STAGING, SNAPSHOTS])('excludes the folder %s', (path) => {
    stat.addDirectory(path);

    excludeFromDeviceBackup(deps, path, report);

    expect(exclusion.calls).toEqual([`set ${path} true`]);
    expect(reports).toEqual([]);
  });

  it('names exactly the four folders', () => {
    expect(EXCLUDED_FOLDERS).toEqual(['backups', 'backup-work', 'restore-staging', 'snapshots']);
  });

  it.each([
    ['data/', DATA],
    ['a data.damaged-* folder', `${DOCUMENTS}/data.damaged-1798761600000`],
    ['data.previous/', `${DOCUMENTS}/data.previous`],
    ['the document directory', DOCUMENTS],
    ['a parent of the document directory', '/var/mobile'],
    ['a folder inside backups/', `${BACKUPS}/manual`],
    ['a folder of the same name elsewhere', '/var/mobile/backups'],
    ['a path with a trailing slash', `${BACKUPS}/`],
  ])('refuses %s before the port is called', (_case, path) => {
    stat.addDirectory(path.replace(/\/$/, ''));

    excludeFromDeviceBackup(deps, path, report);

    expect(exclusion.calls).toEqual([]);
    expect(stat.calls).toEqual([]);
    expect(reports).toEqual([
      { name: 'DeviceBackupExclusion', code: 'path-refused', step: 'device-backup-refused' },
    ]);
  });

  it.each([
    ['a relative path', 'backups'],
    ['an empty path', ''],
  ])('refuses %s without throwing', (_case, path) => {
    expect(() => excludeFromDeviceBackup(deps, path, report)).not.toThrow();

    expect(exclusion.calls).toEqual([]);
    expect(reports).toEqual([
      { name: 'DeviceBackupExclusion', code: 'path-refused', step: 'device-backup-refused' },
    ]);
  });

  it('leaves a missing folder alone', () => {
    excludeFromDeviceBackup(deps, BACKUPS, report);

    expect(exclusion.calls).toEqual([]);
    expect(reports).toEqual([]);
  });

  it('leaves a file at the name alone', () => {
    stat.addFile(BACKUPS, 3);

    excludeFromDeviceBackup(deps, BACKUPS, report);

    expect(exclusion.calls).toEqual([]);
  });

  it('never sets the attribute through a link, even one to a folder', () => {
    stat.addDirectory(DATA);
    stat.addSymlink(BACKUPS, DATA);

    excludeFromDeviceBackup(deps, BACKUPS, report);

    expect(exclusion.calls).toEqual([]);
    expect(reports).toEqual([]);
  });

  it('reports a failing set by name, folder and code, and never throws', () => {
    stat.addDirectory(BACKUP_WORK);
    exclusion.failOn('set', BACKUP_WORK, new PathError());

    expect(() => excludeFromDeviceBackup(deps, BACKUP_WORK, report)).not.toThrow();

    expect(reports).toEqual([
      { name: 'PathError', code: 'error', step: 'device-backup-backup-work' },
    ]);
    expectNoPathInReports();
  });

  it('reports a failing lstat and does not set the attribute', () => {
    stat.failOn('lstat', SNAPSHOTS, new PathError());

    excludeFromDeviceBackup(deps, SNAPSHOTS, report);

    expect(exclusion.calls).toEqual([]);
    expect(reports).toEqual([
      { name: 'PathError', code: 'error', step: 'device-backup-snapshots' },
    ]);
  });

  it('reports a thrown value that is no Error by its type', () => {
    stat.addDirectory(BACKUPS);
    exclusion.failOn('set', BACKUPS, 'not an error');

    excludeFromDeviceBackup(deps, BACKUPS, report);

    expect(reports).toEqual([{ name: 'string', code: 'error', step: 'device-backup-backups' }]);
  });
});

describe('includeStagingInDeviceBackup', () => {
  const include = (): unknown => includeStagingInDeviceBackup(deps, isUnavailable, report);

  it('clears the attribute and confirms it by a read-back', () => {
    exclusion.excluded.add(STAGING);

    expect(include()).toBe('cleared');

    expect(exclusion.calls).toEqual([`set ${STAGING} false`, `read ${STAGING}`]);
    expect(exclusion.excluded.has(STAGING)).toBe(false);
    expect(reports).toEqual([]);
    // R2 created the folder in this run, so nothing is judged by `lstat` here.
    expect(stat.calls).toEqual([]);
  });

  it('fails with still-excluded when the read-back is true', () => {
    exclusion.readAs(STAGING, true);

    expect(include).toThrow(StagingInclusionError);
    expect(include).toThrow(
      expect.objectContaining({ code: 'stagingInclusionFailed', reason: 'still-excluded' }),
    );
  });

  it('goes on and reports when the clear throws but the read-back is false', () => {
    exclusion.failOn('set', STAGING, new PathError());

    expect(include()).toBe('cleared');

    expect(exclusion.calls).toEqual([`set ${STAGING} false`, `read ${STAGING}`]);
    // `name`, `code` and `step` only: the error's message names a path and is not reported.
    expect(reports).toEqual([
      { name: 'PathError', code: 'error', step: 'device-backup-include-restore-staging' },
    ]);
  });

  it('fails with still-excluded when the clear throws and the read-back is true', () => {
    exclusion.excluded.add(STAGING);
    exclusion.failOn('set', STAGING, new PathError());

    expect(include).toThrow(expect.objectContaining({ reason: 'still-excluded' }));
    expect(reports).toContainEqual({
      name: 'PathError',
      code: 'error',
      step: 'device-backup-include-restore-staging',
    });
  });

  it('fails with error when the read-back throws, keeping the error only as a hidden cause', () => {
    const cause = new PathError();
    exclusion.failOn('read', STAGING, cause);

    let thrown: unknown = null;
    try {
      include();
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(StagingInclusionError);
    const error = thrown as StagingInclusionError;
    expect(error).toMatchObject({ code: 'stagingInclusionFailed', reason: 'error' });
    expect(error.cause).toBe(cause);
    expect(error.message).not.toContain('/');
    expect(JSON.stringify(error)).not.toContain('/');
    expect(exclusion.calls).toEqual([`set ${STAGING} false`, `read ${STAGING}`]);
  });

  it('skips the clear without a read or a report when the module could not be loaded', () => {
    exclusion.failOn('set', STAGING, new UnavailableError());

    expect(include()).toBe('skipped');
    expect(exclusion.calls).toEqual([`set ${STAGING} false`]);
    expect(reports).toEqual([]);
  });
});

describe('applyDeviceBackupExclusionAtStart', () => {
  it('excludes backups/ and snapshots/ and leaves an included data/ as it is', () => {
    stat.addDirectory(BACKUPS);
    stat.addDirectory(SNAPSHOTS);
    stat.addDirectory(DATA);

    applyDeviceBackupExclusionAtStart(deps, report);

    expect(exclusion.calls).toEqual([
      `set ${BACKUPS} true`,
      `set ${SNAPSHOTS} true`,
      `read ${DATA}`,
    ]);
    expect(reports).toEqual([]);
  });

  it('clears an excluded data/ and reports that it did', () => {
    stat.addDirectory(DATA);
    exclusion.excluded.add(DATA);

    applyDeviceBackupExclusionAtStart(deps, report);

    expect(exclusion.calls).toEqual([`read ${DATA}`, `set ${DATA} false`]);
    expect(exclusion.excluded.has(DATA)).toBe(false);
    expect(reports).toEqual([
      { name: 'DeviceBackupExclusion', code: 'data-exclusion-cleared', step: 'device-backup-data' },
    ]);
  });

  it('never sets true on data/, also not when data/ is a link or missing', () => {
    stat.addDirectory(`${DOCUMENTS}/elsewhere`);
    stat.addSymlink(DATA, `${DOCUMENTS}/elsewhere`);

    applyDeviceBackupExclusionAtStart(deps, report);

    expect(exclusion.calls).toEqual([]);
  });

  it('skips missing folders, restore-staging/ and backup-work/', () => {
    stat.addDirectory(STAGING);
    stat.addDirectory(BACKUP_WORK);

    applyDeviceBackupExclusionAtStart(deps, report);

    expect(exclusion.calls).toEqual([]);
  });

  it('goes on after a failure and reports each one', () => {
    stat.addDirectory(BACKUPS);
    stat.addDirectory(SNAPSHOTS);
    stat.addDirectory(DATA);
    exclusion.failOn('set', BACKUPS, new PathError());
    exclusion.failOn('read', DATA, new PathError());

    expect(() => applyDeviceBackupExclusionAtStart(deps, report)).not.toThrow();

    expect(exclusion.excluded.has(SNAPSHOTS)).toBe(true);
    expect(reports).toEqual([
      { name: 'PathError', code: 'error', step: 'device-backup-backups' },
      { name: 'PathError', code: 'error', step: 'device-backup-data' },
    ]);
    expectNoPathInReports();
  });

  it('reports a failed clear of data/', () => {
    stat.addDirectory(DATA);
    exclusion.excluded.add(DATA);
    exclusion.failOn('set', DATA, new PathError());

    applyDeviceBackupExclusionAtStart(deps, report);

    expect(reports).toEqual([{ name: 'PathError', code: 'error', step: 'device-backup-data' }]);
  });
});

describe('readDeviceBackupStates', () => {
  it('reads each of the four folders and data/', () => {
    stat.addDirectory(BACKUPS);
    stat.addDirectory(SNAPSHOTS);
    stat.addFile(BACKUP_WORK, 1);
    stat.addDirectory(DATA);
    exclusion.excluded.add(BACKUPS);

    expect(readDeviceBackupStates(deps)).toEqual([
      { folder: 'backups', state: 'excluded' },
      { folder: 'backup-work', state: 'not-a-folder' },
      { folder: 'restore-staging', state: 'missing' },
      { folder: 'snapshots', state: 'included' },
      { folder: 'data', state: 'included' },
    ]);
    // Only reads: the check never changes an attribute.
    expect(exclusion.calls.every((call) => call.startsWith('read '))).toBe(true);
  });

  it('shows an error as a state and keeps nothing of it', () => {
    stat.addDirectory(BACKUPS);
    exclusion.failOn('read', BACKUPS, new PathError());

    expect(readDeviceBackupStates(deps)[0]).toEqual({ folder: 'backups', state: 'error' });
  });
});
