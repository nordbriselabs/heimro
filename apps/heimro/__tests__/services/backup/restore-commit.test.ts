import { describe, expect, it } from '@jest/globals';

import type { WritableFile } from '../../../services/backup/backup-archive';
import type { BackupReport } from '../../../services/backup/backup-service';
import { commitRestore, type CommitRestoreOptions } from '../../../services/backup/restore-commit';
import type { RestoreMarkerFiles } from '../../../services/backup/restore-marker';
import { createFakeBackupExclusion } from '../../../test-support/fake-backup-exclusion';
import { markerText } from '../../../test-support/fake-restore-device';
import { createFakeRestoreLatchProcess } from '../../../test-support/fake-restore-latch';
import {
  createFakeSwapFiles,
  CREATED_AT,
  DOCUMENT,
  MARKER,
  markerFor,
  real,
  ROLLBACK,
  setUpRestore,
  STAGING,
} from '../../../test-support/fake-restore-swap';

const PARTIAL = `${MARKER}.partial`;
const NOT_WRITTEN = { status: 'not-written', restartRequired: false };
const RESTART = { status: 'not-written', restartRequired: true };
const MAY_EXIST = { status: 'marker-may-exist', restartRequired: true };

class ModuleMissing extends Error {}

/** Which call of the marker's files fails, and when. */
type FileFailure = 'create' | 'write' | 'close' | 'rename' | 'rename-landed';

/** A restore after R8: staged data still excluded from the device backup, no marker, free latch. */
function setUp(changes: Partial<CommitRestoreOptions> = {}) {
  const log: string[] = [];
  const disk = createFakeSwapFiles();
  const { fileStat } = disk;
  setUpRestore(disk);
  fileStat.remove(real(MARKER));
  const exclusion = createFakeBackupExclusion(log);
  exclusion.excluded.add(STAGING);
  const latch = createFakeRestoreLatchProcess(log);
  const failures = new Set<FileFailure>();
  const reports: BackupReport[] = [];

  const call = (failure: FileFailure): void => {
    log.push(`${failure} marker`);
    if (failures.has(failure)) throw new Error(`fake: ${failure} at ${MARKER}`);
  };
  const markerFiles: RestoreMarkerFiles = {
    documentDirectory: DOCUMENT,
    fileStat,
    createNew: (path): WritableFile => {
      call('create');
      fileStat.addTextFile(real(path), '');
      return {
        writeBytes: async (bytes) => {
          call('write');
          fileStat.addTextFile(real(path), String.fromCharCode(...bytes));
        },
        close: () => call('close'),
      };
    },
    openForReading: () => {
      throw new Error('fake: R9 never reads the marker');
    },
    rename: (from, to) => {
      call('rename');
      disk.rename(from, to);
      if (failures.has('rename-landed')) throw new Error('fake: rename failed after landing');
    },
    removeFile: disk.removeFile,
  };
  const { files, missingFiles } = markerFor('zip');
  const options: CommitRestoreOptions = {
    prepared: { files, missingFiles },
    safety: 'zip',
    now: () => CREATED_AT,
    backupExclusion: exclusion,
    isExclusionUnavailable: (error) => error instanceof ModuleMissing,
    loadLatch: latch.load,
    markerFiles,
    report: (entry) => reports.push(entry),
    ...changes,
  };
  const before = fileStat.snapshot();
  return {
    log,
    fileStat,
    exclusion,
    latch,
    failures,
    reports,
    steps: () => reports.map(({ step }) => step),
    run: () => commitRestore(options),
    /** Nothing in the document directory differs from before R9. */
    expectUntouched: () => expect(fileStat.snapshot()).toEqual(before),
  };
}

describe('commitRestore', () => {
  it('includes the staging, takes the latch and writes the marker, in this order', async () => {
    const restore = setUp();

    const outcome = await restore.run();

    expect(outcome.status).toBe('written');
    expect(restore.log).toEqual([
      `set ${STAGING} false`,
      `read ${STAGING}`,
      'load latch',
      'acquire latch',
      'create marker',
      'write marker',
      'close marker',
      'rename marker',
    ]);
    expect(restore.exclusion.excluded.has(STAGING)).toBe(false);
    expect(restore.reports).toEqual([]);
  });

  it.each(['zip', 'folder'] as const)('writes safety %s and created_at', async (safety) => {
    const restore = setUp({ safety });

    await restore.run();

    expect(restore.fileStat.textAt(real(MARKER))).toBe(markerText(markerFor(safety)));
    expect(restore.fileStat.lstat(PARTIAL)).toBeNull();
  });

  it('keeps the latch after the marker and hands it to the caller', async () => {
    const restore = setUp();

    const outcome = await restore.run();

    expect(restore.latch.held).toBe(true);
    if (outcome.status !== 'written') throw new Error('expected a marker');
    outcome.latch.release();
    expect(restore.latch.held).toBe(false);
  });

  describe('the device backup of the staging', () => {
    it.each([
      ['it still reads as excluded', 'still-excluded'],
      ['its state cannot be read', 'unreadable'],
    ])('ends before the latch and the marker if %s', async (_name, kind) => {
      const restore = setUp();
      if (kind === 'unreadable') restore.exclusion.failOn('read', STAGING, new Error(STAGING));
      else restore.exclusion.readAs(STAGING, true);

      expect(await restore.run()).toEqual(NOT_WRITTEN);

      expect(restore.log).toEqual([`set ${STAGING} false`, `read ${STAGING}`]);
      expect(restore.reports).toEqual([
        {
          name: 'RestoreMarkerWriteError',
          code: 'restoreMarkerWriteFailed',
          step: 'R9-include-staging',
        },
      ]);
      restore.expectUntouched();
    });

    it('goes on if the native module could not be loaded in this restore', async () => {
      const restore = setUp();
      restore.exclusion.failOn('set', STAGING, new ModuleMissing());

      expect((await restore.run()).status).toBe('written');
    });
  });

  describe('the latch', () => {
    it('writes nothing, asks for a restart and leaves a held latch alone', async () => {
      const restore = setUp();
      restore.latch.load().acquire();
      restore.latch.reload();

      expect(await restore.run()).toEqual(RESTART);

      expect(restore.latch.held).toBe(true);
      expect(restore.log).not.toContain('release latch');
      expect(restore.steps()).toEqual(['R9-latch-held']);
      restore.expectUntouched();
    });

    it.each([
      ['load', 'R9-load-latch'],
      ['acquire', 'R9-take-latch'],
    ] as const)('writes nothing if its state is not known (%s)', async (operation, step) => {
      const restore = setUp();
      restore.latch.failOn(operation, new Error('fake: native'));

      expect(await restore.run()).toEqual(NOT_WRITTEN);

      expect(restore.log).not.toContain('release latch');
      expect(restore.steps()).toEqual([step]);
      restore.expectUntouched();
    });
  });

  describe('a failed write', () => {
    it.each(['create', 'write', 'close', 'rename'] as const)(
      'releases the latch and leaves no trace after %s',
      async (failure) => {
        const restore = setUp();
        restore.failures.add(failure);

        expect(await restore.run()).toEqual(NOT_WRITTEN);

        expect(restore.latch.held).toBe(false);
        expect(restore.steps()).toEqual([`R9-${failure}`]);
        restore.expectUntouched();
      },
    );

    it('releases the latch if the marker is invalid', async () => {
      const restore = setUp({ now: () => -1 });

      expect(await restore.run()).toEqual(NOT_WRITTEN);

      expect(restore.latch.held).toBe(false);
      expect(restore.steps()).toEqual(['R9-invalid']);
      restore.expectUntouched();
    });

    it('releases the latch if a partial file is in the way, and leaves that file', async () => {
      const restore = setUp();
      restore.fileStat.addTextFile(real(PARTIAL), 'earlier');

      expect(await restore.run()).toEqual(NOT_WRITTEN);

      expect(restore.latch.held).toBe(false);
      expect(restore.fileStat.textAt(real(PARTIAL))).toBe('earlier');
    });

    it('only reports a failed release', async () => {
      const restore = setUp();
      restore.failures.add('write');
      restore.latch.failOn('release', new Error('fake: native'));

      expect(await restore.run()).toEqual(NOT_WRITTEN);

      expect(restore.latch.held).toBe(true);
      expect(restore.steps()).toEqual(['R9-write', 'R9-release-latch']);
    });

    it('never rejects because of the reporter', async () => {
      const restore = setUp({
        report: () => {
          throw new Error('fake: broken logger');
        },
      });
      restore.failures.add('write');

      expect(await restore.run()).toEqual(NOT_WRITTEN);
      expect(restore.latch.held).toBe(false);
    });
  });

  describe('a marker that may exist', () => {
    it('deletes nothing and keeps the latch if the rename landed before it failed', async () => {
      const restore = setUp();
      restore.failures.add('rename-landed');

      expect(await restore.run()).toEqual(MAY_EXIST);

      expect(restore.latch.held).toBe(true);
      expect(restore.steps()).toEqual(['R9-rename']);
      expect(restore.fileStat.textAt(real(MARKER))).toBe(markerText(markerFor('zip')));
      expect(restore.fileStat.lstat(STAGING)?.type).toBe('directory');
    });

    it('takes an error nobody planned for as a marker that may exist', async () => {
      const restore = setUp({
        now: () => {
          throw new Error('fake: clock');
        },
      });

      expect(await restore.run()).toEqual(MAY_EXIST);

      expect(restore.latch.held).toBe(true);
      expect(restore.steps()).toEqual(['R9-unexpected']);
    });
  });

  it.each([MARKER, ROLLBACK])(
    'never deletes the marker %s of an earlier run and asks for a restart, also over a reload',
    async (path) => {
      const restore = setUp();
      restore.fileStat.addTextFile(real(path), 'earlier');
      const before = restore.fileStat.snapshot();

      expect(await restore.run()).toEqual(RESTART);

      expect(restore.fileStat.snapshot()).toEqual(before);
      expect(restore.steps()).toEqual(['R9-marker-exists']);
      restore.latch.reload();
      expect(restore.latch.load().acquire()).toBe(false);
    },
  );

  // #363: a look that fails says nothing, so a marker of an earlier run may be there.
  it.each([MARKER, ROLLBACK])(
    'asks for a restart and keeps the latch if the look at %s fails',
    async (path) => {
      const restore = setUp();
      restore.fileStat.failOn('lstat', path, new Error(`fake: EIO at ${path}`));

      expect(await restore.run()).toEqual(RESTART);

      restore.expectUntouched();
      expect(restore.steps()).toEqual(['R9-check-unknown']);
      expect(restore.latch.held).toBe(true);
    },
  );

  it('gives the latch back if only its own partial file is in the way', async () => {
    const restore = setUp();
    restore.fileStat.addTextFile(real(PARTIAL), 'left over');
    const before = restore.fileStat.snapshot();

    expect(await restore.run()).toEqual(NOT_WRITTEN);

    expect(restore.fileStat.snapshot()).toEqual(before);
    expect(restore.steps()).toEqual(['R9-check']);
    expect(restore.latch.held).toBe(false);
  });
});
