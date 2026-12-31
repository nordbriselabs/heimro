import { describe, expect, it } from '@jest/globals';

import type { BackupReport } from '../../../services/backup/backup-service';
import { createDataLock } from '../../../services/backup/data-lock';
import { EntryTypeRefusedError } from '../../../services/backup/entry-errors';
import {
  deleteFurtherCopy,
  deleteShownBackup,
  InvalidBackupDeleteRequestError,
  type DeleteFurtherCopyOptions,
  type DeletionConfirmation,
  type ShownManualBackups,
} from '../../../services/backup/shown-backup-deletion';
import { RESTORE_MARKERS } from '../../../services/database/data-folder';
import { restoreRecoveryFailedStart } from '../../../services/database/hold-restore-recovery-failed';
import { UNEXPECTED_START } from '../../../services/database/retry-database-start';
import type { StartedDatabase } from '../../../services/database/start-database';
import { failedStart } from '../../../test-support/failed-start';
import {
  createFakeLeftoverFiles,
  FAKE_DOCUMENT_DIRECTORY,
  type FakeLeftoverFiles,
} from '../../../test-support/fake-leftover-files';
import { cutShortZip, storedZip } from '../../../test-support/stored-zip';

// Synthetic data only. The backup screen's delete of a shown backup and of a further copy
// (ADR-0034 §4, §7 "Tests that prove it"); the screen itself is #104.

const MANUAL = `${FAKE_DOCUMENT_DIRECTORY}/backups/manual`;
const ZIP = 'Wallory-Backup.zip';
const MARKER = 'normal-mode.mark';

function folder(takenAt: number): string {
  return `${MANUAL}/${takenAt}`;
}

function intact(files: FakeLeftoverFiles, takenAt: number): void {
  files.addFile(`${folder(takenAt)}/${ZIP}`, storedZip());
}

function mark(files: FakeLeftoverFiles, takenAt: number): void {
  files.addFile(`${folder(takenAt)}/${MARKER}`);
}

/** A further copy: a folder with a regular ZIP whose marker is a link, so it is unjudged. */
function furtherCopy(files: FakeLeftoverFiles, takenAt: number): void {
  intact(files, takenAt);
  files.addLink(`${folder(takenAt)}/${MARKER}`);
}

/** A marked and an unmarked backup, as the screen shows them after the safe mode. */
function twoBackups(): FakeLeftoverFiles {
  const files = createFakeLeftoverFiles();
  intact(files, 1000);
  mark(files, 1000);
  intact(files, 2000);
  return files;
}

interface Reports {
  readonly reports: BackupReport[];
  readonly report: (report: BackupReport) => void;
}

function collectReports(): Reports {
  const reports: BackupReport[] = [];
  return { reports, report: (report) => reports.push(report) };
}

/** The user still wants the delete, and what was said is still true. */
const CONFIRMED: DeletionConfirmation = {
  stillHolds: () => Promise.resolve(true),
  isCancelled: () => false,
};

/** A start that locks no delete and tolerates no rest of a restore. */
const heldStart = (): StartedDatabase => failedStart('unexpected');

function deleteShown(
  files: FakeLeftoverFiles,
  takenAt: number,
  shown: ShownManualBackups,
  { report }: Reports = collectReports(),
) {
  const lock = createDataLock();
  const confirmation = CONFIRMED;
  return deleteShownBackup({ lock, heldStart, files, takenAt, shown, confirmation, report });
}

function deleteCopy(files: FakeLeftoverFiles, takenAt: number, { report } = collectReports()) {
  const lock = createDataLock();
  return deleteFurtherCopy({ lock, heldStart, files, takenAt, confirmation: CONFIRMED, report });
}

/** The `<ms>` entries left in `backups/manual/`, sorted by name. */
function manualEntries(files: FakeLeftoverFiles): string[] {
  return files
    .entries()
    .filter((entry) => /^backups\/manual\/[0-9]+$/.test(entry))
    .map((entry) => entry.slice('backups/manual/'.length));
}

describe('deleteShownBackup', () => {
  it('deletes only the chosen backup and leaves the other shown one intact', async () => {
    const files = twoBackups();

    await expect(
      deleteShown(files, 2000, { backups: [1000, 2000], furtherCopies: [] }),
    ).resolves.toEqual({ status: 'done', remains: 'nothing' });

    expect(manualEntries(files)).toEqual(['1000']);
    expect(files.bytesOf(`${folder(1000)}/${ZIP}`)).toEqual(storedZip());
    expect(files.kind(`${folder(1000)}/${MARKER}`)).toBe('file');
  });

  it("the user's choice holds: the kept backup stays when its marker cannot be judged", async () => {
    const files = twoBackups();
    // Only under the lock: the screen showed 1000 as the marked backup.
    files.failOn('kind', `${folder(1000)}/${MARKER}`);

    const result = await deleteShown(files, 2000, { backups: [1000, 2000], furtherCopies: [] });

    expect(result).toEqual({ status: 'done', remains: 'nothing' });
    expect(manualEntries(files)).toEqual(['1000']);
    expect(files.bytesOf(`${folder(1000)}/${ZIP}`)).toEqual(storedZip());
  });

  it('never deletes a shown backup that fell outside the kept sets under the lock', async () => {
    const files = twoBackups();
    // Cut short, with a newer marked backup the screen did not show: 1000 is not in keepMarked.
    files.addFile(`${folder(1000)}/${ZIP}`, cutShortZip());
    intact(files, 5000);
    mark(files, 5000);

    const result = await deleteShown(files, 2000, { backups: [1000, 2000], furtherCopies: [] });

    expect(result).toEqual({ status: 'done', remains: 'nothing' });
    expect(manualEntries(files)).toEqual(['1000', '5000']);
  });

  // ADR-0054, addendum point 2: a leftover is only what nothing can be restored from.
  it('keeps every unshown folder that may be restorable and deletes the other leftovers', async () => {
    const files = twoBackups();
    intact(files, 300);
    intact(files, 400);
    mark(files, 400);
    intact(files, 500);
    files.failOn('readEnd', `${folder(500)}/${ZIP}`);
    files.addFile(`${folder(600)}/${ZIP}`, cutShortZip());
    files.addDirectory(folder(700));

    const result = await deleteShown(files, 2000, { backups: [1000, 2000], furtherCopies: [] });

    expect(result).toEqual({ status: 'done', remains: 'nothing' });
    expect(manualEntries(files)).toEqual(['1000', '300', '400', '500']);
  });

  it('erases the chosen backup even when its own marker cannot be judged under the lock', async () => {
    const files = twoBackups();
    files.failOn('kind', `${folder(1000)}/${MARKER}`);

    const result = await deleteShown(files, 1000, { backups: [1000, 2000], furtherCopies: [] });

    expect(result).toEqual({ status: 'done', remains: 'nothing' });
    expect(manualEntries(files)).toEqual(['2000']);
  });

  it("leaves a further copy's ZIP intact and deletes only unshown leftovers", async () => {
    const files = createFakeLeftoverFiles();
    intact(files, 3000);
    // Shown as a further copy; under the lock it is judged unmarked and cut short, outside the
    // kept sets next to the newer intact 3000.
    files.addFile(`${folder(2000)}/${ZIP}`, cutShortZip());
    // A leftover nobody was shown: unfinished, so outside every kept set.
    files.addFile(`${folder(500)}/${ZIP}.partial`);
    mark(files, 500);
    // An unjudged folder the screen did not show (only a `*.partial`): kept, so untouched.
    files.addFile(`${folder(700)}/${ZIP}.partial`);
    files.addLink(`${folder(700)}/${MARKER}`);

    const result = await deleteShown(files, 3000, { backups: [3000], furtherCopies: [2000] });

    expect(result).toEqual({ status: 'done', remains: 'nothing' });
    expect(manualEntries(files)).toEqual(['2000', '700']);
    expect(files.bytesOf(`${folder(2000)}/${ZIP}`)).toEqual(cutShortZip());
    expect(files.entries()).toContain(`backups/manual/700/${MARKER}`);
  });

  it('keeps an unshown protected backup and deletes a chosen protected one (ADR-0048 §2)', async () => {
    const files = twoBackups();
    for (const takenAt of [500, 600]) {
      intact(files, takenAt);
      files.addFile(`${folder(takenAt)}/keep.mark`);
    }

    // 600 is protected but was not shown.
    await deleteShown(files, 2000, { backups: [500, 1000, 2000], furtherCopies: [] });
    expect(manualEntries(files)).toEqual(['1000', '500', '600']);

    await deleteShown(files, 500, { backups: [500, 1000], furtherCopies: [] });
    expect(manualEntries(files)).toEqual(['1000', '600']);
  });

  it('leaves an unjudged further copy intact', async () => {
    const files = twoBackups();
    furtherCopy(files, 3000);

    await deleteShown(files, 2000, { backups: [1000, 2000], furtherCopies: [3000] });

    expect(manualEntries(files)).toEqual(['1000', '3000']);
    expect(files.bytesOf(`${folder(3000)}/${ZIP}`)).toEqual(storedZip());
  });

  it('under an unreadable judgement deletes only the chosen folder, no leftover or copy', async () => {
    const files = twoBackups();
    furtherCopy(files, 3000);
    files.addFile(`${folder(500)}/${ZIP}.partial`);
    files.failOn('list', MANUAL);
    const reports = collectReports();

    const result = await deleteShown(
      files,
      2000,
      { backups: [1000, 2000], furtherCopies: [3000] },
      reports,
    );

    expect(result).toEqual({ status: 'done', remains: 'nothing' });
    expect(manualEntries(files)).toEqual(['1000', '3000', '500']);
    expect(reports.reports).toEqual([
      { name: 'Error', code: 'error', step: 'delete-shown-backup' },
    ]);
  });

  it('clears the chosen folder on refusal: its ZIP and partials go, a linked zip stays', async () => {
    const files = twoBackups();
    files.addLink(`${folder(2000)}/x.zip`);
    files.addFile(`${folder(2000)}/foo.zip.partial`);
    const reports = collectReports();

    const result = await deleteShown(
      files,
      2000,
      { backups: [1000, 2000], furtherCopies: [] },
      reports,
    );

    expect(result).toEqual({ status: 'done', remains: 'refused-entries' });
    expect(files.entries().filter((entry) => entry.startsWith('backups/manual/2000'))).toEqual([
      'backups/manual/2000',
      'backups/manual/2000/x.zip',
    ]);
    expect(() => files.kind(`${folder(2000)}/x.zip`)).toThrow(EntryTypeRefusedError);
    expect(manualEntries(files)).toEqual(['1000', '2000']);
    expect(reports.reports.every((report) => report.code === 'entryTypeRefused')).toBe(true);
    expect(reports.reports.length).toBeGreaterThan(0);
  });

  it('never follows or deletes a chosen <ms> entry that became a link', async () => {
    const files = twoBackups();
    files.addLink(folder(3000));

    const result = await deleteShown(files, 3000, { backups: [1000, 3000], furtherCopies: [] });

    expect(result).toEqual({ status: 'done', remains: 'zip' });
    expect(files.kind(`${folder(1000)}/${ZIP}`)).toBe('file');
    expect(() => files.kind(folder(3000))).toThrow(EntryTypeRefusedError);
    expect(files.entries()).toContain('backups/manual/3000');
  });

  it('skips an unshown <ms> link next to real folders and leaves it untouched', async () => {
    const files = twoBackups();
    files.addLink(folder(400));

    const result = await deleteShown(files, 2000, { backups: [1000, 2000], furtherCopies: [] });

    expect(result).toEqual({ status: 'done', remains: 'nothing' });
    expect(files.entries()).toContain('backups/manual/400');
    expect(manualEntries(files)).toEqual(['1000', '400']);
  });

  it('says a ZIP may remain when erasing the chosen folder fails', async () => {
    const files = twoBackups();
    files.failOn('removeDirectory', folder(2000));

    const result = await deleteShown(files, 2000, { backups: [1000, 2000], furtherCopies: [] });

    expect(result).toEqual({ status: 'done', remains: 'zip' });
    expect(files.bytesOf(`${folder(2000)}/${ZIP}`)).toEqual(storedZip());
  });

  it('reports nothing left when the chosen folder is gone already', async () => {
    const files = twoBackups();

    const result = await deleteShown(files, 3000, { backups: [1000, 3000], furtherCopies: [] });

    expect(result).toEqual({ status: 'done', remains: 'nothing' });
    expect(manualEntries(files)).toEqual(['1000', '2000']);
  });

  it('reports a failed check of the chosen folder and still erases it by the shared rule', async () => {
    const files = twoBackups();
    files.failOn('kind', folder(2000));
    const reports = collectReports();

    const result = await deleteShown(
      files,
      2000,
      { backups: [1000, 2000], furtherCopies: [] },
      reports,
    );

    expect(result).toEqual({ status: 'done', remains: 'nothing' });
    expect(manualEntries(files)).toEqual(['1000']);
    expect(reports.reports.length).toBeGreaterThan(0);
  });

  it('goes on after a leftover that cannot be erased and reports it', async () => {
    const files = twoBackups();
    files.addFile(`${folder(300)}/${ZIP}.partial`);
    files.addFile(`${folder(400)}/${ZIP}.partial`);
    files.failOn('removeDirectory', folder(300));
    const reports = collectReports();

    const result = await deleteShown(
      files,
      2000,
      { backups: [1000, 2000], furtherCopies: [] },
      reports,
    );

    expect(result).toEqual({ status: 'done', remains: 'nothing' });
    expect(manualEntries(files)).toEqual(['1000', '300']);
    expect(reports.reports).toEqual([
      { name: 'Error', code: 'error', step: 'delete-shown-backup' },
    ]);
  });

  it('erases nothing while a restore marker exists', async () => {
    const files = twoBackups();
    files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/${RESTORE_MARKERS[0]}`);
    files.addFile(`${folder(500)}/${ZIP}.partial`);

    const result = await deleteShown(files, 2000, { backups: [1000, 2000], furtherCopies: [] });

    expect(result).toEqual({ status: 'restart-required' });
    expect(manualEntries(files)).toEqual(['1000', '2000', '500']);
  });

  it.each([
    ['a marker', RESTORE_MARKERS[0] ?? '', RESTORE_MARKERS[1] ?? ''],
    ['data.previous/', 'data.previous', RESTORE_MARKERS[0] ?? ''],
    ['a marker, not data.previous/', RESTORE_MARKERS[0] ?? '', 'data.previous'],
  ])('erases next to a tolerated rest only (#430): %s', async (_label, tolerated, other) => {
    const files = twoBackups();
    furtherCopy(files, 3000);
    files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/${tolerated}`);
    const options = {
      lock: createDataLock(),
      files,
      confirmation: CONFIRMED,
      report: () => undefined,
      heldStart: () => failedStart('unexpected', [tolerated]),
    };
    const shown = { backups: [1000, 2000], furtherCopies: [3000] };

    expect(await deleteShownBackup({ ...options, takenAt: 2000, shown })).toMatchObject({
      status: 'done',
    });
    expect(await deleteFurtherCopy({ ...options, takenAt: 3000 })).toMatchObject({
      status: 'done',
    });
    // The link in the further copy stays with its folder.
    expect(files.entries().filter((entry) => entry.endsWith('.zip'))).toEqual([
      `backups/manual/1000/${ZIP}`,
    ]);
    expect(files.entries()).toContain(tolerated);

    files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/${other}`);
    expect(await deleteShownBackup({ ...options, takenAt: 1000, shown })).toEqual({
      status: 'restart-required',
    });
    expect(manualEntries(files)).toContain('1000');
  });

  it('rejects, erasing nothing, when the document directory cannot be listed', async () => {
    const files = twoBackups();
    files.failOn('list', FAKE_DOCUMENT_DIRECTORY);

    await expect(
      deleteShown(files, 2000, { backups: [1000, 2000], furtherCopies: [] }),
    ).rejects.toThrow('fake: list failed');
    expect(manualEntries(files)).toEqual(['1000', '2000']);
  });

  it.each([
    ['a backup the screen did not show', 2000, { backups: [1000], furtherCopies: [2000] }],
    ['a negative <ms>', -1, { backups: [-1], furtherCopies: [] }],
    ['a fraction', 1.5, { backups: [1.5], furtherCopies: [] }],
    ['NaN', Number.NaN, { backups: [Number.NaN], furtherCopies: [] }],
  ])('rejects %s before taking the lock and erases nothing', async (_case, takenAt, shown) => {
    const files = twoBackups();
    furtherCopy(files, 2000);
    let lockTaken = false;
    const lock = {
      runExclusive: <T>(operation: () => Promise<T>) => {
        lockTaken = true;
        return operation();
      },
    };

    await expect(
      deleteShownBackup({
        lock,
        heldStart,
        files,
        takenAt,
        shown,
        confirmation: CONFIRMED,
        report: () => undefined,
      }),
    ).rejects.toBeInstanceOf(InvalidBackupDeleteRequestError);
    expect(lockTaken).toBe(false);
    expect(manualEntries(files)).toEqual(['1000', '2000']);
  });

  it('waits for the data lock: nothing is erased while a backup or restore holds it', async () => {
    const files = twoBackups();
    const lock = createDataLock();
    let release: () => void = () => undefined;
    const held = lock.runExclusive(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
      { blocksWrites: true },
    );

    const deletion = deleteShownBackup({
      lock,
      heldStart,
      files,
      takenAt: 2000,
      shown: { backups: [1000, 2000], furtherCopies: [] },
      confirmation: CONFIRMED,
      report: () => undefined,
    });
    await Promise.resolve();
    expect(manualEntries(files)).toEqual(['1000', '2000']);

    release();
    await held;
    await expect(deletion).resolves.toEqual({ status: 'done', remains: 'nothing' });
    expect(manualEntries(files)).toEqual(['1000']);
  });

  it('reports only name, code and step, never a path', async () => {
    const files = twoBackups();
    files.addLink(`${folder(2000)}/notes`);
    files.failOn('list', folder(1000));
    const reports = collectReports();

    await deleteShown(files, 2000, { backups: [1000, 2000], furtherCopies: [] }, reports);

    expect(reports.reports.length).toBeGreaterThan(1);
    for (const report of reports.reports) {
      expect(Object.keys(report).sort()).toEqual(['code', 'name', 'step']);
      expect(JSON.stringify(report)).not.toContain('/');
      expect(JSON.stringify(report)).not.toContain('2000');
    }
  });
});

describe('the confirmation under the data lock (#513)', () => {
  const shown = { backups: [1000, 2000], furtherCopies: [3000] };
  const deletes = [
    [
      'deleteShownBackup',
      (options: Omit<DeleteFurtherCopyOptions, 'takenAt'>) =>
        deleteShownBackup({ ...options, takenAt: 2000, shown }),
    ],
    [
      'deleteFurtherCopy',
      (options: Omit<DeleteFurtherCopyOptions, 'takenAt'>) =>
        deleteFurtherCopy({ ...options, takenAt: 3000 }),
    ],
  ] as const;

  /** Runs the delete and gives its outcome, or its error, once nothing was erased. */
  async function runUnerased(
    run: (typeof deletes)[number][1],
    confirmation: DeletionConfirmation,
    start = heldStart,
  ): Promise<unknown> {
    const files = twoBackups();
    furtherCopy(files, 3000);
    files.addFile(`${folder(500)}/${ZIP}.partial`);
    const before = files.entries();
    const outcome = await run({
      lock: createDataLock(),
      heldStart: start,
      files,
      confirmation,
      report: () => undefined,
    }).catch((error: unknown) => error);
    expect(files.entries()).toEqual(before);
    return outcome;
  }

  describe.each(deletes)('%s erases nothing', (_name, run) => {
    it('and asks to read again if what was said is no longer true', async () => {
      const stillHolds = () => Promise.resolve(false);
      const outcome = await runUnerased(run, { ...CONFIRMED, stillHolds });
      expect(outcome).toEqual({ status: 'reload' });
    });

    it('if that cannot be checked', async () => {
      const error = new Error('fake: no answer');
      const stillHolds = () => Promise.reject(error);
      expect(await runUnerased(run, { ...CONFIRMED, stillHolds })).toBe(error);
    });

    it('if it was called off before, also without asking what still holds', async () => {
      let asked = false;
      const stillHolds = () => {
        asked = true;
        return Promise.resolve(true);
      };
      const outcome = await runUnerased(run, { stillHolds, isCancelled: () => true });
      expect(outcome).toEqual({ status: 'cancelled' });
      expect(asked).toBe(false);
    });

    it('if it was called off, or the slot was locked, while the list was read again', async () => {
      let isCancelled = false;
      const cancelling = async () => {
        isCancelled = true;
        return true;
      };
      const outcome = await runUnerased(run, {
        stillHolds: cancelling,
        isCancelled: () => isCancelled,
      });
      expect(outcome).toEqual({ status: 'cancelled' });

      let held = heldStart();
      const locking = async () => {
        held = restoreRecoveryFailedStart(false, null);
        return true;
      };
      const locked = await runUnerased(run, { ...CONFIRMED, stillHolds: locking }, () => held);
      expect(locked).toEqual({ status: 'restart-required' });
    });
  });
});

describe('the database slot under the data lock (#494)', () => {
  type SharedOptions = Omit<DeleteFurtherCopyOptions, 'takenAt'>;
  const shown = { backups: [1000, 2000], furtherCopies: [3000] };
  const deletes = [
    [
      'deleteShownBackup',
      (options: SharedOptions) => deleteShownBackup({ ...options, takenAt: 2000, shown }),
    ],
    [
      'deleteFurtherCopy',
      (options: SharedOptions) => deleteFurtherCopy({ ...options, takenAt: 3000 }),
    ],
  ] as const;

  /** The device after a repair that failed without a marker: the backups may be the last copies. */
  function afterFailedRepair(): FakeLeftoverFiles {
    const files = twoBackups();
    furtherCopy(files, 3000);
    files.addFile(`${folder(500)}/${ZIP}.partial`);
    files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/data.failed/home.db`);
    return files;
  }

  it.each(deletes)('%s erases nothing after restore-recovery-failed', async (_name, run) => {
    const files = afterFailedRepair();
    const before = files.entries();
    const locked = () => restoreRecoveryFailedStart(false, null);

    await expect(
      run({
        lock: createDataLock(),
        heldStart: locked,
        files,
        confirmation: CONFIRMED,
        report: () => undefined,
      }),
    ).resolves.toEqual({ status: 'restart-required' });
    expect(files.entries()).toEqual(before);
  });

  describe.each(deletes)('%s after a start that could not check the data', (_name, run) => {
    it.each([
      'data.failed/home.db',
      'restore-check.started',
      'restore-staging/home.db',
      'data.discard/home.db',
    ])('erases nothing if there is no data/ but %s', async (rest) => {
      const files = twoBackups();
      furtherCopy(files, 3000);
      files.addFile(`${folder(500)}/${ZIP}.partial`);
      files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/${rest}`);
      const before = files.entries();
      const heldStart = () => UNEXPECTED_START;

      await expect(
        run({
          lock: createDataLock(),
          heldStart,
          files,
          confirmation: CONFIRMED,
          report: () => undefined,
        }),
      ).resolves.toEqual({ status: 'restart-required' });
      expect(files.entries()).toEqual(before);
    });
  });

  it.each(deletes)('%s looks at the slot only once it holds the lock', async (_name, run) => {
    const lock = createDataLock();
    const files = afterFailedRepair();
    const before = files.entries();
    let held = failedStart('unexpected');
    let looks = 0;
    let release: () => void = () => undefined;
    const running = lock.runExclusive(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
      { blocksWrites: true },
    );
    const lookAtSlot = () => {
      looks += 1;
      return held;
    };

    const deletion = run({
      lock,
      heldStart: lookAtSlot,
      files,
      confirmation: CONFIRMED,
      report: () => undefined,
    });
    await Promise.resolve();
    expect(looks).toBe(0);
    held = restoreRecoveryFailedStart(true, null);
    release();
    await running;

    await expect(deletion).resolves.toEqual({ status: 'restart-required' });
    expect(looks).toBe(1);
    expect(files.entries()).toEqual(before);
  });

  it.each(deletes)('%s counts only what the start tolerates by then', async (_name, run) => {
    const lock = createDataLock();
    const files = afterFailedRepair();
    files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/restore.json`);
    const before = files.entries();
    let held = failedStart('unexpected', ['restore.json']);
    const running = lock.runExclusive(
      async () => {
        held = failedStart('unexpected');
      },
      { blocksWrites: false },
    );

    const deletion = run({
      lock,
      heldStart: () => held,
      files,
      confirmation: CONFIRMED,
      report: () => undefined,
    });
    await running;

    await expect(deletion).resolves.toEqual({ status: 'restart-required' });
    expect(files.entries()).toEqual(before);
  });
});

describe('deleteFurtherCopy', () => {
  it('clears a still unjudged copy: its ZIPs go, the linked marker and the folder stay', async () => {
    const files = twoBackups();
    furtherCopy(files, 3000);
    files.addFile(`${folder(3000)}/foo.zip.partial`);
    files.addLink(`${folder(3000)}/y.zip`);
    files.addDirectory(`${folder(3000)}/z.zip`);
    const reports = collectReports();

    const result = await deleteCopy(files, 3000, reports);

    expect(result).toEqual({ status: 'done', remains: 'refused-entries' });
    expect(files.entries().filter((entry) => entry.startsWith('backups/manual/3000'))).toEqual([
      'backups/manual/3000',
      `backups/manual/3000/${MARKER}`,
      'backups/manual/3000/y.zip',
      'backups/manual/3000/z.zip',
    ]);
    expect(manualEntries(files)).toEqual(['1000', '2000', '3000']);
    expect(files.bytesOf(`${folder(1000)}/${ZIP}`)).toEqual(storedZip());
    expect(files.bytesOf(`${folder(2000)}/${ZIP}`)).toEqual(storedZip());
    expect(JSON.stringify(reports.reports)).not.toContain('/');
    expect(reports.reports.every((report) => report.step === 'delete-further-copy')).toBe(true);
  });

  it('deletes the whole folder when nothing in it refuses the delete', async () => {
    const files = twoBackups();
    intact(files, 3000);
    mark(files, 3000);
    files.failOn('kind', `${folder(3000)}/${MARKER}`);

    await expect(deleteCopy(files, 3000)).resolves.toEqual({ status: 'done', remains: 'nothing' });
    expect(manualEntries(files)).toEqual(['1000', '2000']);
  });

  it('says a ZIP may remain when clearing the copy fails', async () => {
    const files = twoBackups();
    furtherCopy(files, 3000);
    files.failOn('clearDirectory', folder(3000));

    await expect(deleteCopy(files, 3000)).resolves.toEqual({ status: 'done', remains: 'zip' });
    expect(files.bytesOf(`${folder(3000)}/${ZIP}`)).toEqual(storedZip());
  });

  it.each([
    ['judged marked under the lock', (files: FakeLeftoverFiles) => mark(files, 3000)],
    ['judged unmarked under the lock', () => undefined],
  ])('re-checks: a copy %s is not erased and the screen reloads', async (_case, arrange) => {
    const files = twoBackups();
    intact(files, 3000);
    arrange(files);

    await expect(deleteCopy(files, 3000)).resolves.toEqual({ status: 'reload' });
    expect(files.bytesOf(`${folder(3000)}/${ZIP}`)).toEqual(storedZip());
    expect(manualEntries(files)).toEqual(['1000', '2000', '3000']);
  });

  describe('a folder kept only because of a *.partial (ADR-0054, addendum point 6)', () => {
    const PARTIAL = `${folder(3000)}/other.partial`;

    it('deletes only that folder', async () => {
      const files = twoBackups();
      files.addFile(PARTIAL, storedZip());
      files.addFile(`${folder(4000)}/other.partial`, storedZip());

      await expect(deleteCopy(files, 3000)).resolves.toEqual({
        status: 'done',
        remains: 'nothing',
      });
      expect(manualEntries(files)).toEqual(['1000', '2000', '4000']);
    });

    it('deletes it next to a cut-short ZIP that a newer backup replaces', async () => {
      const files = twoBackups();
      files.addFile(`${folder(500)}/${ZIP}`, cutShortZip());
      files.addFile(`${folder(500)}/${ZIP}.partial`, storedZip());

      await expect(deleteCopy(files, 500)).resolves.toEqual({ status: 'done', remains: 'nothing' });
      expect(manualEntries(files)).toEqual(['1000', '2000']);
    });

    it('clears it next to a link', async () => {
      const files = twoBackups();
      files.addFile(PARTIAL, storedZip());
      files.addLink(`${folder(3000)}/notes`);

      await expect(deleteCopy(files, 3000)).resolves.toEqual({
        status: 'done',
        remains: 'refused-entries',
      });
      expect(files.entries()).toContain('backups/manual/3000/notes');
      expect(files.entries()).not.toContain('backups/manual/3000/other.partial');
    });

    it('deletes one that is unjudged and has no *.zip', async () => {
      const files = twoBackups();
      files.addFile(PARTIAL, storedZip());
      mark(files, 3000);
      files.failOn('kind', `${folder(3000)}/${MARKER}`);

      await expect(deleteCopy(files, 3000)).resolves.toEqual({
        status: 'done',
        remains: 'nothing',
      });
      expect(manualEntries(files)).toEqual(['1000', '2000']);
    });

    it('erases nothing and reloads once it is a finished backup or is cut short', async () => {
      const files = twoBackups();
      // The cleanup gave this one its final name since the screen showed it.
      intact(files, 3000);
      files.addFile(PARTIAL, storedZip());
      files.addFile(`${folder(4000)}/other.partial`, cutShortZip());

      await expect(deleteCopy(files, 3000)).resolves.toEqual({ status: 'reload' });
      await expect(deleteCopy(files, 4000)).resolves.toEqual({ status: 'reload' });
      expect(files.bytesOf(`${folder(3000)}/${ZIP}`)).toEqual(storedZip());
      expect(manualEntries(files)).toEqual(['1000', '2000', '3000', '4000']);
    });

    it('stays when another backup is deleted, shown or not', async () => {
      const files = twoBackups();
      files.addFile(PARTIAL, storedZip());
      files.addFile(`${folder(4000)}/${ZIP}.partial`, storedZip());

      await deleteShown(files, 2000, { backups: [1000, 2000], furtherCopies: [3000] });

      expect(manualEntries(files)).toEqual(['1000', '3000', '4000']);
    });
  });

  it('erases nothing and reloads when the judgement under the lock throws', async () => {
    const files = twoBackups();
    furtherCopy(files, 3000);
    files.failOn('list', MANUAL);
    const reports = collectReports();

    await expect(deleteCopy(files, 3000, reports)).resolves.toEqual({ status: 'reload' });
    expect(files.bytesOf(`${folder(3000)}/${ZIP}`)).toEqual(storedZip());
    expect(reports.reports).toEqual([
      { name: 'Error', code: 'error', step: 'delete-further-copy' },
    ]);
  });

  it('erases nothing and reloads when the copy itself cannot be listed', async () => {
    const files = twoBackups();
    furtherCopy(files, 3000);
    files.failOn('list', folder(3000));

    await expect(deleteCopy(files, 3000)).resolves.toEqual({ status: 'reload' });
    expect(files.bytesOf(`${folder(3000)}/${ZIP}`)).toEqual(storedZip());
  });

  it('reloads when the copy is gone, or its <ms> entry became a link', async () => {
    const files = twoBackups();
    files.addLink(folder(4000));

    await expect(deleteCopy(files, 3000)).resolves.toEqual({ status: 'reload' });
    await expect(deleteCopy(files, 4000)).resolves.toEqual({ status: 'reload' });
    expect(files.entries()).toContain('backups/manual/4000');
    expect(manualEntries(files)).toEqual(['1000', '2000', '4000']);
  });

  it('erases nothing while a restore marker exists', async () => {
    const files = twoBackups();
    furtherCopy(files, 3000);
    files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/${RESTORE_MARKERS[1]}`);

    await expect(deleteCopy(files, 3000)).resolves.toEqual({ status: 'restart-required' });
    expect(files.bytesOf(`${folder(3000)}/${ZIP}`)).toEqual(storedZip());
  });

  it('rejects an invalid <ms> before taking the lock', async () => {
    const files = twoBackups();

    await expect(deleteCopy(files, -5)).rejects.toBeInstanceOf(InvalidBackupDeleteRequestError);
    expect(manualEntries(files)).toEqual(['1000', '2000']);
  });

  it('InvalidBackupDeleteRequestError holds no path', () => {
    const error = new InvalidBackupDeleteRequestError();

    expect(error.message).not.toContain('/');
    expect(error.code).toBe('invalidBackupDeleteRequest');
  });
});
