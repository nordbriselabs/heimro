import { describe, expect, it } from '@jest/globals';

import { EntryTypeRefusedError } from '../../../services/backup/entry-errors';
import {
  deletePreviousManualBackups,
  PreviousBackupNotDeletedError,
  type PreviousBackupDeletionMode,
  type ReplaceableFolder,
} from '../../../services/backup/previous-backup-deletion';
import {
  createFakeLeftoverFiles,
  FAKE_DOCUMENT_DIRECTORY,
  type FakeLeftoverFiles,
} from '../../../test-support/fake-leftover-files';
import { cutShortZip, storedZip } from '../../../test-support/stored-zip';

// Synthetic data only. B8's deletion on its own (ADR-0034 §2); the golden layouts
// (`manual-backup-golden-layouts.test.ts`) run it against the named layouts of ADR-0034 §5, and
// `backup-service.test.ts` covers its place after the rename and its warning.

const MANUAL = `${FAKE_DOCUMENT_DIRECTORY}/backups/manual`;
const ZIP = 'Wallory-Backup.zip';
const MARKER = 'normal-mode.mark';
const NEW_MS = 9000;
const NEW_FOLDER = `${MANUAL}/${NEW_MS}`;

function intact(files: FakeLeftoverFiles, takenAt: number): void {
  files.addFile(`${MANUAL}/${takenAt}/${ZIP}`, storedZip());
}

function mark(files: FakeLeftoverFiles, takenAt: number): void {
  files.addFile(`${MANUAL}/${takenAt}/${MARKER}`);
}

/** `backups/manual/` with the new, verified backup in it. */
function withNewBackup(mode: PreviousBackupDeletionMode): FakeLeftoverFiles {
  const files = createFakeLeftoverFiles();
  intact(files, NEW_MS);
  if (mode === 'normal') mark(files, NEW_MS);
  return files;
}

interface Run {
  readonly thrown: unknown;
  readonly reported: unknown[];
}

/** A list with every previous folder, as if the plan had confirmed each one. */
function allConfirmed(files: FakeLeftoverFiles): ReplaceableFolder[] {
  return previousFolders(files).map((name) => ({
    path: `${MANUAL}/${name}`,
    confirmed: true,
    mayHoldBackup: true,
  }));
}

function run(
  files: FakeLeftoverFiles,
  mode: PreviousBackupDeletionMode,
  replaceable: readonly ReplaceableFolder[] = allConfirmed(files),
): Run {
  const reported: unknown[] = [];
  let thrown: unknown = null;
  try {
    deletePreviousManualBackups({
      files,
      manualFolder: MANUAL,
      newFolder: NEW_FOLDER,
      mode,
      replaceable,
      reportError: (error) => reported.push(error),
    });
  } catch (error) {
    thrown = error;
  }
  return { thrown, reported };
}

/** The `<ms>` folders left in `backups/manual/` besides the new one, sorted. */
function previousFolders(files: FakeLeftoverFiles): string[] {
  return files
    .entries()
    .filter((entry) => /^backups\/manual\/[0-9]+$/.test(entry))
    .map((entry) => entry.slice('backups/manual/'.length))
    .filter((name) => name !== String(NEW_MS));
}

describe('deletePreviousManualBackups', () => {
  // ADR-0054, addendum point 3: the judgement after the rename only takes folders off the list.
  describe.each(['normal', 'safe'] as const)('with the list of the plan, in %s mode', (mode) => {
    const listed = (takenAt: number, confirmed: boolean): ReplaceableFolder => ({
      path: `${MANUAL}/${takenAt}`,
      confirmed,
      mayHoldBackup: confirmed,
    });

    it('deletes only folders on the list, also if a keep.mark of the plan is gone', () => {
      const files = withNewBackup(mode);
      for (const takenAt of [1000, 2000]) intact(files, takenAt);
      files.addFile(`${MANUAL}/3000/${ZIP}`, cutShortZip());
      files.addDirectory(`${MANUAL}/4000`);

      expect(run(files, mode, [listed(2000, true)])).toEqual({ thrown: null, reported: [] });
      expect(previousFolders(files)).toEqual(['1000', '3000', '4000']);
    });

    it('deletes nothing if the list is empty', () => {
      const files = withNewBackup(mode);
      intact(files, 1000);

      run(files, mode, []);

      expect(previousFolders(files)).toEqual(['1000']);
    });

    it('keeps a listed folder that has a keep.mark now', () => {
      const files = withNewBackup(mode);
      intact(files, 1000);
      files.addFile(`${MANUAL}/1000/keep.mark`);

      run(files, mode, [listed(1000, true)]);

      expect(previousFolders(files)).toEqual(['1000']);
    });

    // The plan found nothing restorable in these folders, so it confirmed nothing about them.
    it('keeps an unconfirmed folder that may be restorable now or cannot be judged now', () => {
      const files = withNewBackup(mode);
      intact(files, 1000);
      intact(files, 2000);
      files.failOn('readEnd', `${MANUAL}/2000/${ZIP}`);
      files.addDirectory(`${MANUAL}/3000`);
      files.failOn('kind', `${MANUAL}/3000/${MARKER}`);
      files.addFile(`${MANUAL}/4000/${ZIP}`, cutShortZip());
      files.addDirectory(`${MANUAL}/5000`);

      const { thrown } = run(
        files,
        mode,
        [1000, 2000, 3000, 4000, 5000].map((takenAt) => listed(takenAt, false)),
      );

      expect(thrown).toBeNull();
      expect(previousFolders(files)).toEqual(['1000', '2000', '3000']);
    });
  });

  describe('in safe mode', () => {
    it('keeps every marked folder with an intact ZIP and deletes every unmarked folder', () => {
      const files = withNewBackup('safe');
      for (const takenAt of [1000, 3000]) {
        mark(files, takenAt);
        intact(files, takenAt);
      }
      intact(files, 2000);
      intact(files, 4000);

      expect(run(files, 'safe')).toEqual({ thrown: null, reported: [] });
      expect(previousFolders(files)).toEqual(['1000', '3000']);
      expect(files.kind(`${MANUAL}/1000/${ZIP}`)).toBe('file');
      expect(files.kind(`${MANUAL}/3000/${ZIP}`)).toBe('file');
      expect(files.kind(`${NEW_FOLDER}/${ZIP}`)).toBe('file');
    });

    it('keeps a marked folder cut short that is newer than the newest intact marked one', () => {
      const files = withNewBackup('safe');
      for (const takenAt of [1000, 2000]) mark(files, takenAt);
      intact(files, 1000);
      files.addFile(`${MANUAL}/2000/${ZIP}`, cutShortZip());

      run(files, 'safe');

      expect(previousFolders(files)).toEqual(['1000', '2000']);
    });

    it('neither deletes nor clears an unjudged folder, which displaces no marked one', () => {
      const files = withNewBackup('safe');
      mark(files, 1000);
      intact(files, 1000);
      intact(files, 2000);
      files.addLink(`${MANUAL}/2000/${MARKER}`);

      const { thrown, reported } = run(files, 'safe');

      expect(thrown).toBeNull();
      expect(reported).toHaveLength(1);
      expect(previousFolders(files)).toEqual(['1000', '2000']);
      expect(files.kind(`${MANUAL}/2000/${ZIP}`)).toBe('file');
    });

    it('deletes a newer unmarked folder too: the new backup replaces it whatever its <ms>', () => {
      const files = withNewBackup('safe');
      intact(files, 12000);

      run(files, 'safe');

      expect(previousFolders(files)).toEqual([]);
    });
  });

  describe('in normal mode', () => {
    it('deletes every other folder: marked, unmarked and unjudged', () => {
      const files = withNewBackup('normal');
      mark(files, 1000);
      intact(files, 1000);
      intact(files, 2000);
      intact(files, 3000);
      mark(files, 3000);
      files.failOn('kind', `${MANUAL}/3000/${MARKER}`);

      const { thrown, reported } = run(files, 'normal');

      expect(thrown).toBeNull();
      expect(reported).toHaveLength(1);
      expect(previousFolders(files)).toEqual([]);
      expect(files.kind(`${NEW_FOLDER}/${MARKER}`)).toBe('file');
    });

    it('only clears an unjudged folder with a linked marker: the link and the folder stay', () => {
      const files = withNewBackup('normal');
      intact(files, 1000);
      files.addLink(`${MANUAL}/1000/${MARKER}`);

      const { thrown, reported } = run(files, 'normal');

      expect(thrown).toBeNull();
      // The judgement, the refused delete, and the marker that clearing refused.
      expect(reported).toHaveLength(3);
      expect(files.kind(`${MANUAL}/1000/${ZIP}`)).toBe('missing');
      expect(files.entries()).toContain(`backups/manual/1000/${MARKER}`);
    });
  });

  it.each<PreviousBackupDeletionMode>(['normal', 'safe'])(
    '%s: never touches the new folder, entries without a <ms> name or a <ms> link',
    (mode) => {
      const files = withNewBackup(mode);
      intact(files, 1000);
      files.addFile(`${MANUAL}/notes/readme.txt`);
      files.addFile(`${MANUAL}/0123/old.zip`, storedZip());
      intact(files, 3000);
      files.failOn('kind', `${MANUAL}/3000`);

      const { thrown, reported } = run(files, mode);

      expect(thrown).toBeNull();
      expect(reported).toHaveLength(1);
      expect(files.kind(`${MANUAL}/1000`)).toBe('missing');
      expect(files.entries()).toEqual(
        expect.arrayContaining([
          `backups/manual/${NEW_MS}/${ZIP}`,
          'backups/manual/notes/readme.txt',
          'backups/manual/0123/old.zip',
          `backups/manual/3000/${ZIP}`,
        ]),
      );
    },
  );

  it.each<PreviousBackupDeletionMode>(['normal', 'safe'])(
    '%s: keeps and reports a folder that cannot be listed, and deletes the others',
    (mode) => {
      const files = withNewBackup(mode);
      intact(files, 1000);
      intact(files, 2000);
      files.failOn('list', `${MANUAL}/2000`);

      const { thrown, reported } = run(files, mode);

      expect(thrown).toBeNull();
      expect(reported).toHaveLength(1);
      expect(previousFolders(files)).toEqual(['2000']);
    },
  );

  // The plan compared no ZIP in it with the missing files, since it saw none.
  it('keeps a confirmed folder in which only the judgement here sees a ZIP', () => {
    const files = withNewBackup('normal');
    for (const takenAt of [1000, 2000, 3000]) files.addLink(`${MANUAL}/${takenAt}/${MARKER}`);
    intact(files, 1000);
    intact(files, 3000);
    const withoutZip = [1000, 2000].map((takenAt) => ({
      path: `${MANUAL}/${takenAt}`,
      confirmed: true,
      mayHoldBackup: false,
    }));
    const withZip = { path: `${MANUAL}/3000`, confirmed: true, mayHoldBackup: true };

    run(files, 'normal', [...withoutZip, withZip]);

    expect(files.bytesOf(`${MANUAL}/1000/${ZIP}`)).toEqual(storedZip());
    expect(files.bytesOf(`${MANUAL}/3000/${ZIP}`)).toBeUndefined();
  });

  it.each<PreviousBackupDeletionMode>(['normal', 'safe'])(
    '%s: deletes nothing when the judgement throws',
    (mode) => {
      const files = withNewBackup(mode);
      intact(files, 1000);
      intact(files, 2000);
      files.failOn('list', MANUAL);

      const { thrown, reported } = run(files, mode);

      expect(thrown).toBeInstanceOf(Error);
      expect(thrown).not.toBeInstanceOf(PreviousBackupNotDeletedError);
      expect(reported).toEqual([]);
      expect(previousFolders(files)).toEqual(['1000', '2000']);
    },
  );

  it('deletes nothing and throws nothing without backups/manual/ besides the new folder', () => {
    const files = createFakeLeftoverFiles();

    expect(run(files, 'safe')).toEqual({ thrown: null, reported: [] });
  });

  it.each<PreviousBackupDeletionMode>(['normal', 'safe'])(
    '%s: a folder whose delete fails does not stop the others and throws once after them',
    (mode) => {
      const files = withNewBackup(mode);
      for (const takenAt of [1000, 2000, 3000]) intact(files, takenAt);
      files.failOn('removeDirectory', `${MANUAL}/1000`);
      files.addLink(`${MANUAL}/2000/notes`);
      files.failOn('clearDirectory', `${MANUAL}/2000`);

      const { thrown, reported } = run(files, mode);

      expect(thrown).toBeInstanceOf(PreviousBackupNotDeletedError);
      // 1000's failed delete; 2000's refusal and its failed clearing.
      expect(reported).toHaveLength(3);
      expect(reported[1]).toBeInstanceOf(EntryTypeRefusedError);
      expect(previousFolders(files)).toEqual(['1000', '2000']);
      expect(files.kind(`${MANUAL}/1000/${ZIP}`)).toBe('file');
    },
  );

  it.each<PreviousBackupDeletionMode>(['normal', 'safe'])(
    '%s: a cleared folder whose regular ZIP survives counts as failed, the others still go',
    (mode) => {
      const files = withNewBackup(mode);
      for (const takenAt of [1000, 2000]) intact(files, takenAt);
      files.addLink(`${MANUAL}/1000/notes`);
      files.failOn('removeFile', `${MANUAL}/1000/${ZIP}`);

      const { thrown, reported } = run(files, mode);

      expect(thrown).toBeInstanceOf(PreviousBackupNotDeletedError);
      // The refused delete, the link clearing refused, and the failed delete of the ZIP.
      expect(reported).toHaveLength(3);
      expect(files.kind(`${MANUAL}/1000/${ZIP}`)).toBe('file');
      expect(previousFolders(files)).toEqual(['1000']);
    },
  );

  it('a cleared folder is no failure: nothing is thrown', () => {
    const files = withNewBackup('normal');
    intact(files, 1000);
    files.addLink(`${MANUAL}/1000/notes`);

    const { thrown } = run(files, 'normal');

    expect(thrown).toBeNull();
    expect(files.kind(`${MANUAL}/1000/${ZIP}`)).toBe('missing');
  });

  it('PreviousBackupNotDeletedError holds no path', () => {
    const error = new PreviousBackupNotDeletedError();

    expect(error.name).toBe('PreviousBackupNotDeletedError');
    expect(error.code).toBe('previousBackupNotDeleted');
    expect(error.message).not.toContain('/');
  });
});
