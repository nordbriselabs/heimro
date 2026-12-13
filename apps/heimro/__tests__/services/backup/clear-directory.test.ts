import { describe, expect, it } from '@jest/globals';

import { clearDirectoryEntries } from '../../../services/backup/clear-directory';
import { EntryNotAFileError } from '../../../services/backup/leftover-cleanup';
import {
  createFakeLeftoverFiles,
  FAKE_DOCUMENT_DIRECTORY,
} from '../../../test-support/fake-leftover-files';

// Synthetic data only. The fake models no links; the adapter's tests
// (`expo-leftover-files.test.ts`) cover links and other entry types.

const FOLDER = `${FAKE_DOCUMENT_DIRECTORY}/backups/manual/1798761600000`;
const OTHER_FOLDER = `${FAKE_DOCUMENT_DIRECTORY}/backups/manual/1798761500000`;

describe('clearDirectoryEntries', () => {
  it('removes only the regular *.zip and *.partial files directly in the folder', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(`${FOLDER}/heimro-backup.zip`);
    files.addFile(`${FOLDER}/heimro-backup.zip.partial`);
    files.addFile(`${FOLDER}/normal-mode.mark`);
    files.addFile(`${FOLDER}/notes.zip.txt`);
    files.addFile(`${FOLDER}/sub/inner.zip`);
    files.addFile(`${OTHER_FOLDER}/heimro-backup.zip`);

    const cleared = clearDirectoryEntries(files, FOLDER);

    expect(cleared).toEqual({ keptByName: 3, refused: [] });
    expect(files.entries()).toEqual([
      'backups',
      'backups/manual',
      'backups/manual/1798761500000',
      'backups/manual/1798761500000/heimro-backup.zip',
      'backups/manual/1798761600000',
      'backups/manual/1798761600000/normal-mode.mark',
      'backups/manual/1798761600000/notes.zip.txt',
      'backups/manual/1798761600000/sub',
      'backups/manual/1798761600000/sub/inner.zip',
    ]);
  });

  it('keeps and reports a folder named *.zip or *.partial, without looking inside', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(`${FOLDER}/folder.zip/inner.zip`);
    files.addDirectory(`${FOLDER}/folder.partial`);

    const cleared = clearDirectoryEntries(files, FOLDER);

    expect(cleared.keptByName).toBe(0);
    expect(cleared.refused).toEqual([
      expect.any(EntryNotAFileError),
      expect.any(EntryNotAFileError),
    ]);
    expect(files.kind(`${FOLDER}/folder.zip/inner.zip`)).toBe('file');
    expect(files.kind(`${FOLDER}/folder.partial`)).toBe('directory');
  });

  it('reports an entry whose kind throws, under any name, and goes on', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(`${FOLDER}/a.zip`);
    files.addFile(`${FOLDER}/b.zip`);
    files.addFile(`${FOLDER}/foreign`);
    files.failOn('kind', `${FOLDER}/a.zip`);
    files.failOn('kind', `${FOLDER}/foreign`);

    const cleared = clearDirectoryEntries(files, FOLDER);

    expect(cleared.keptByName).toBe(0);
    expect(cleared.refused).toEqual([expect.any(Error), expect.any(Error)]);
    expect(files.kind(`${FOLDER}/b.zip`)).toBe('missing');
    expect(files.bytesOf(`${FOLDER}/a.zip`)).toBeDefined();
    expect(files.bytesOf(`${FOLDER}/foreign`)).toBeDefined();
  });

  it('keeps a file whose delete throws, removes the others and reports the error', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(`${FOLDER}/a.zip`);
    files.addFile(`${FOLDER}/b.partial`);
    files.addFile(`${FOLDER}/c.zip`);
    files.failOn('removeFile', `${FOLDER}/b.partial`);

    const cleared = clearDirectoryEntries(files, FOLDER);

    expect(cleared.refused).toEqual([new Error('fake: removeFile failed')]);
    expect(
      files.entries().filter((entry) => entry.startsWith('backups/manual/1798761600000/')),
    ).toEqual(['backups/manual/1798761600000/b.partial']);
  });

  it('skips an entry gone since the listing without reporting it', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(`${FOLDER}/a.zip`);
    const listingWithGone = { ...files, list: () => ['a.zip', 'gone.zip'] };

    expect(clearDirectoryEntries(listingWithGone, FOLDER)).toEqual({ keptByName: 0, refused: [] });
    expect(files.kind(`${FOLDER}/a.zip`)).toBe('missing');
  });

  it('removes nothing when the listing throws', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(`${FOLDER}/a.zip`);
    files.failOn('list', FOLDER);

    expect(() => clearDirectoryEntries(files, FOLDER)).toThrow('fake: list failed');
    expect(files.kind(`${FOLDER}/a.zip`)).toBe('file');
  });
});

describe('the fake clearDirectory', () => {
  it('clears through the shared rule', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(`${FOLDER}/a.zip`);
    files.addFile(`${FOLDER}/normal-mode.mark`);

    expect(files.clearDirectory(FOLDER)).toEqual({ keptByName: 1, refused: [] });
    expect(files.kind(`${FOLDER}/a.zip`)).toBe('missing');
    expect(files.kind(FOLDER)).toBe('directory');
  });

  it('throws for a path that is no directory, or when told to fail, and removes nothing', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(`${FOLDER}/a.zip`);

    expect(() => files.clearDirectory(`${FOLDER}/a.zip`)).toThrow('fake: no directory');
    files.failOn('clearDirectory', FOLDER);
    expect(() => files.clearDirectory(FOLDER)).toThrow('fake: clearDirectory failed');
    expect(files.kind(`${FOLDER}/a.zip`)).toBe('file');
  });
});
