import { describe, expect, it, jest } from '@jest/globals';

import {
  isManualBackupFolderName,
  judgeManualBackupFolders,
  type ManualBackupFolder,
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
          state: { kind: 'intact', zipPath: `${MANUAL}/1000/Wallory-Backup.zip` },
        },
        { path: `${MANUAL}/2000`, takenAt: 2000, state: { kind: 'not-intact' } },
        { path: `${MANUAL}/3000`, takenAt: 3000, state: { kind: 'unfinished' } },
        { path: `${MANUAL}/4000`, takenAt: 4000, state: { kind: 'unfinished' } },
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

    expect(folders.map((folder) => folder.state)).toEqual([
      { kind: 'intact', zipPath: `${MANUAL}/1000/b.zip` },
    ]);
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

    expect(folders.map((folder) => folder.state)).toEqual([{ kind: 'unreadable' }]);
    expect(errors).toEqual([new Error('fake: readEnd failed')]);
  });

  it('still counts a folder as intact when another of its ZIPs cannot be read', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(`${MANUAL}/1000/a.zip`, storedZip());
    files.addFile(`${MANUAL}/1000/b.zip`, storedZip());
    files.failOn('readEnd', `${MANUAL}/1000/a.zip`);

    const { folders, errors } = judge(files);

    expect(folders.map((folder) => folder.state)).toEqual([
      { kind: 'intact', zipPath: `${MANUAL}/1000/b.zip` },
    ]);
    expect(errors).toHaveLength(1);
  });

  it.each([
    ['listing backups/manual/', 'list', MANUAL],
    ['listing a folder', 'list', `${MANUAL}/1000`],
    ['checking a ZIP', 'kind', `${MANUAL}/1000/a.zip`],
  ] as const)('throws when %s fails', (_label, operation, path) => {
    const files = createFakeLeftoverFiles();
    files.addFile(`${MANUAL}/1000/a.zip`, storedZip());
    files.failOn(operation, path);

    expect(() =>
      judgeManualBackupFolders({ files, manualFolder: MANUAL, reportReadError: () => undefined }),
    ).toThrow(`fake: ${operation} failed`);
  });
});
