import { describe, expect, it, jest } from '@jest/globals';

import {
  isManualBackupFolderName,
  judgeManualBackupFolders,
  intactZipPathOf,
  type ManualBackupFolder,
  type ManualBackupFolderState,
} from '../../../services/backup/manual-backup-folders';
import {
  createFakeLeftoverFiles,
  FAKE_DOCUMENT_DIRECTORY,
  type FakeLeftoverFiles,
} from '../../../test-support/fake-leftover-files';
import { cutShortZip, storedZip } from '../../../test-support/stored-zip';

// Synthetic data only. The judgement only reads: every test checks that the entries stay as they
// were.

const MANUAL = `${FAKE_DOCUMENT_DIRECTORY}/backups/manual`;

/** Judges `backups/manual/`, checks that nothing changed and returns the folders and errors. */
function judge(files: FakeLeftoverFiles): { folders: ManualBackupFolder[]; errors: unknown[] } {
  const before = files.entries();
  const errors: unknown[] = [];
  const folders = judgeManualBackupFolders({
    files,
    manualFolder: MANUAL,
    reportReadError: (error) => errors.push(error),
  });
  expect(files.entries()).toEqual(before);
  return { folders, errors };
}

/** The state of a judged folder; fails the test for an unjudged one. */
function stateOf(folder: ManualBackupFolder): ManualBackupFolderState {
  if (folder.marking === 'unjudged') throw new Error('test: judged folder expected');
  return folder.state;
}

describe('isManualBackupFolderName', () => {
  it.each(['0', '5', '1798761600000', '9007199254740991'])('accepts %s', (name) => {
    expect(isManualBackupFolderName(name)).toBe(true);
  });

  it.each(['', '0100', '-5', '+5', '1.5', 'notes', '99999999999999999', '9007199254740993'])(
    'rejects "%s"',
    (name) => {
      expect(isManualBackupFolderName(name)).toBe(false);
    },
  );
});

describe('judgeManualBackupFolders', () => {
  it('finds nothing without backups/manual/', () => {
    expect(judge(createFakeLeftoverFiles())).toEqual({ folders: [], errors: [] });
  });

  it('finds nothing when backups/manual is a file', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(MANUAL);

    expect(judge(files)).toEqual({ folders: [], errors: [] });
  });

  it('judges each <ms> directory by its final-named ZIPs, in listing order', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(`${MANUAL}/1000/Wallory-Backup.zip`, storedZip());
    files.addFile(`${MANUAL}/2000/Wallory-Backup.zip`, cutShortZip());
    files.addFile(`${MANUAL}/2000/Wallory-Backup-2.zip.partial`, storedZip());
    files.addFile(`${MANUAL}/3000/Wallory-Backup.zip.partial`, storedZip());
    // A folder named `*.zip` is no finished backup.
    files.addDirectory(`${MANUAL}/4000/Wallory-Backup.zip`);
    // Not the app's: no `<ms>` name, or no directory.
    files.addFile(`${MANUAL}/0100/Wallory-Backup.zip`, storedZip());
    files.addFile(`${MANUAL}/5000`, storedZip());

    expect(judge(files)).toEqual({
      folders: [
        {
          path: `${MANUAL}/1000`,
          takenAt: 1000,
          marking: 'unmarked',
          state: { kind: 'intact', zipPath: `${MANUAL}/1000/Wallory-Backup.zip` },
        },
        {
          path: `${MANUAL}/2000`,
          takenAt: 2000,
          marking: 'unmarked',
          state: { kind: 'not-intact' },
        },
        {
          path: `${MANUAL}/3000`,
          takenAt: 3000,
          marking: 'unmarked',
          state: { kind: 'unfinished' },
        },
        {
          path: `${MANUAL}/4000`,
          takenAt: 4000,
          marking: 'unmarked',
          state: { kind: 'unfinished' },
        },
      ],
      errors: [],
    });
  });

  it('counts a folder as intact at its first intact ZIP and reads no further', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(`${MANUAL}/1000/a.zip`, cutShortZip());
    files.addFile(`${MANUAL}/1000/b.zip`, storedZip());
    files.addFile(`${MANUAL}/1000/c.zip`, storedZip());
    const readEnd = jest.spyOn(files, 'readEnd');

    const { folders, errors } = judge(files);

    expect(folders.map(stateOf)).toEqual([{ kind: 'intact', zipPath: `${MANUAL}/1000/b.zip` }]);
    expect(errors).toEqual([]);
    expect(readEnd.mock.calls.map(([path]) => path)).toEqual([
      `${MANUAL}/1000/a.zip`,
      `${MANUAL}/1000/b.zip`,
    ]);
  });

  it('counts a folder as unreadable, and reports it, when no ZIP is intact and one cannot be read', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(`${MANUAL}/1000/a.zip`, storedZip());
    files.addFile(`${MANUAL}/1000/b.zip`, cutShortZip());
    files.failOn('readEnd', `${MANUAL}/1000/a.zip`);

    const { folders, errors } = judge(files);

    expect(folders.map(stateOf)).toEqual([{ kind: 'unreadable' }]);
    expect(errors).toEqual([new Error('fake: readEnd failed')]);
  });

  it('still counts a folder as intact when another of its ZIPs cannot be read', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(`${MANUAL}/1000/a.zip`, storedZip());
    files.addFile(`${MANUAL}/1000/b.zip`, storedZip());
    files.failOn('readEnd', `${MANUAL}/1000/a.zip`);

    const { folders, errors } = judge(files);

    expect(folders.map(stateOf)).toEqual([{ kind: 'intact', zipPath: `${MANUAL}/1000/b.zip` }]);
    expect(errors).toHaveLength(1);
  });

  it.each([
    ['checking backups/manual/', 'kind', MANUAL],
    ['listing backups/manual/', 'list', MANUAL],
    ['listing a folder', 'list', `${MANUAL}/1000`],
  ] as const)('throws when %s fails', (_label, operation, path) => {
    const files = createFakeLeftoverFiles();
    files.addFile(`${MANUAL}/1000/a.zip`, storedZip());
    files.failOn(operation, path);

    expect(() =>
      judgeManualBackupFolders({ files, manualFolder: MANUAL, reportReadError: () => undefined }),
    ).toThrow(`fake: ${operation} failed`);
  });

  describe('the marker normal-mode.mark (ADR-0034 §1)', () => {
    it('counts a folder as marked when the marker is a regular file', () => {
      const files = createFakeLeftoverFiles();
      files.addFile(`${MANUAL}/1000/Wallory-Backup.zip`, storedZip());
      files.addFile(`${MANUAL}/1000/normal-mode.mark`);

      expect(judge(files)).toEqual({
        folders: [
          {
            path: `${MANUAL}/1000`,
            takenAt: 1000,
            marking: 'marked',
            state: { kind: 'intact', zipPath: `${MANUAL}/1000/Wallory-Backup.zip` },
          },
        ],
        errors: [],
      });
    });

    it('counts a folder as unmarked when the marker is missing', () => {
      const files = createFakeLeftoverFiles();
      files.addFile(`${MANUAL}/1000/Wallory-Backup.zip`, storedZip());

      expect(judge(files).folders.map((folder) => folder.marking)).toEqual(['unmarked']);
    });

    it('counts a folder as unmarked when a directory sits at the marker name', () => {
      const files = createFakeLeftoverFiles();
      files.addFile(`${MANUAL}/1000/Wallory-Backup.zip`, storedZip());
      files.addDirectory(`${MANUAL}/1000/normal-mode.mark`);

      expect(judge(files)).toEqual({
        folders: [
          {
            path: `${MANUAL}/1000`,
            takenAt: 1000,
            marking: 'unmarked',
            state: { kind: 'intact', zipPath: `${MANUAL}/1000/Wallory-Backup.zip` },
          },
        ],
        errors: [],
      });
    });

    it('counts a folder as unjudged, without a state, and reports it once when the marker cannot be checked', () => {
      const files = createFakeLeftoverFiles();
      files.addFile(`${MANUAL}/1000/Wallory-Backup.zip`, storedZip());
      files.addFile(`${MANUAL}/1000/normal-mode.mark`);
      files.failOn('kind', `${MANUAL}/1000/normal-mode.mark`);
      const readEnd = jest.spyOn(files, 'readEnd');

      expect(judge(files)).toEqual({
        folders: [{ path: `${MANUAL}/1000`, takenAt: 1000, marking: 'unjudged' }],
        errors: [new Error('fake: kind failed')],
      });
      // Its ZIP is not read: an unjudged folder is kept whatever its ZIP.
      expect(readEnd).not.toHaveBeenCalled();
    });
  });

  // This case used to be a row of "throws when … fails" above ("checking a ZIP"): a throwing
  // `kind` of one `*.zip` made the whole judgement throw, so the cleanup deleted nothing at all.
  // ADR-0034 §1 changes that on purpose: the read is caught per folder, so one foreign entry (a
  // link named `*.zip`) can no longer block the cleanup of every other folder for good. The folder
  // itself becomes unjudged, and every caller keeps it (see the cleanup and lookup tests).
  it('makes only the folder of a ZIP whose kind throws unjudged, judges the others and does not throw', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(`${MANUAL}/1000/a.zip`, storedZip());
    files.addFile(`${MANUAL}/1000/normal-mode.mark`);
    files.addFile(`${MANUAL}/1000/b.zip`, storedZip());
    files.addFile(`${MANUAL}/2000/Wallory-Backup.zip`, cutShortZip());
    files.failOn('kind', `${MANUAL}/1000/b.zip`);

    expect(judge(files)).toEqual({
      folders: [
        { path: `${MANUAL}/1000`, takenAt: 1000, marking: 'unjudged' },
        {
          path: `${MANUAL}/2000`,
          takenAt: 2000,
          marking: 'unmarked',
          state: { kind: 'not-intact' },
        },
      ],
      errors: [new Error('fake: kind failed')],
    });
  });

  it('reports an unjudged folder once even when its marker and a ZIP both fail', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(`${MANUAL}/1000/a.zip`, storedZip());
    files.failOn('kind', `${MANUAL}/1000/normal-mode.mark`);
    files.failOn('kind', `${MANUAL}/1000/a.zip`);

    expect(judge(files)).toEqual({
      folders: [{ path: `${MANUAL}/1000`, takenAt: 1000, marking: 'unjudged' }],
      errors: [new Error('fake: kind failed')],
    });
  });

  it('skips and reports a <ms> entry whose own kind throws, and judges the others as without it', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(`${MANUAL}/1000/Wallory-Backup.zip`, storedZip());
    files.addFile(`${MANUAL}/2000/Wallory-Backup.zip`, storedZip());
    files.failOn('kind', `${MANUAL}/2000`);
    const list = jest.spyOn(files, 'list');

    expect(judge(files)).toEqual({
      folders: [
        {
          path: `${MANUAL}/1000`,
          takenAt: 1000,
          marking: 'unmarked',
          state: { kind: 'intact', zipPath: `${MANUAL}/1000/Wallory-Backup.zip` },
        },
      ],
      errors: [new Error('fake: kind failed')],
    });
    // Never followed: the skipped entry is not listed.
    expect(list.mock.calls.map(([path]) => path)).not.toContain(`${MANUAL}/2000`);
  });
});

describe('intactZipPathOf', () => {
  const place = { path: `${MANUAL}/1000`, takenAt: 1000 };

  it('gives the ZIP of an intact judged folder', () => {
    const zipPath = `${MANUAL}/1000/a.zip`;
    expect(
      intactZipPathOf({ ...place, marking: 'marked', state: { kind: 'intact', zipPath } }),
    ).toBe(zipPath);
  });

  it.each([{ kind: 'unreadable' }, { kind: 'not-intact' }, { kind: 'unfinished' }] as const)(
    'gives null for a judged folder that is $kind',
    (state) => {
      expect(intactZipPathOf({ ...place, marking: 'unmarked', state })).toBeNull();
    },
  );

  it('gives null for an unjudged folder', () => {
    expect(intactZipPathOf({ ...place, marking: 'unjudged' })).toBeNull();
  });
});
