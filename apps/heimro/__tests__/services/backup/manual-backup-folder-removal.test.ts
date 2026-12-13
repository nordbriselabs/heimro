import { describe, expect, it } from '@jest/globals';

import { EntryTypeRefusedError } from '../../../services/backup/entry-errors';
import { EntryNotAFileError } from '../../../services/backup/leftover-cleanup';
import { removeOrClearFolder } from '../../../services/backup/manual-backup-folder-removal';
import {
  createFakeLeftoverFiles,
  FAKE_DOCUMENT_DIRECTORY,
  type FakeLeftoverFiles,
} from '../../../test-support/fake-leftover-files';
import { storedZip } from '../../../test-support/stored-zip';

// Synthetic data only. A link is the fake's `addLink`, which `removeDirectory`, `kind` and
// `removeFile` refuse like the file adapter does (#175).

const FOLDER = `${FAKE_DOCUMENT_DIRECTORY}/backups/manual/1000`;
const ZIP = `${FOLDER}/Wallory-Backup.zip`;
const PARTIAL = `${FOLDER}/foo.zip.partial`;
const MARKER = `${FOLDER}/normal-mode.mark`;
const LINK = `${FOLDER}/notes`;

function folderWithBackup(): FakeLeftoverFiles {
  const files = createFakeLeftoverFiles();
  files.addFile(ZIP, storedZip());
  files.addFile(PARTIAL);
  files.addFile(MARKER);
  return files;
}

function erase(files: FakeLeftoverFiles): { outcome: string; reported: unknown[] } {
  const reported: unknown[] = [];
  const outcome = removeOrClearFolder(files, FOLDER, (error) => reported.push(error));
  return { outcome, reported };
}

describe('removeOrClearFolder (ADR-0034 §2)', () => {
  it('deletes the whole folder and reports nothing', () => {
    const files = folderWithBackup();

    expect(erase(files)).toEqual({ outcome: 'removed', reported: [] });
    expect(files.kind(FOLDER)).toBe('missing');
  });

  it('clears a refused folder by its regular ZIP and partial files and reports each refusal', () => {
    const files = folderWithBackup();
    files.addLink(LINK);

    const { outcome, reported } = erase(files);

    expect(outcome).toBe('cleared');
    expect(reported).toHaveLength(2);
    expect(reported[0]).toBeInstanceOf(EntryTypeRefusedError);
    expect(reported[1]).toBeInstanceOf(EntryTypeRefusedError);
    expect(files.entries()).toEqual([
      'backups',
      'backups/manual',
      'backups/manual/1000',
      'backups/manual/1000/normal-mode.mark',
      'backups/manual/1000/notes',
    ]);
  });

  it('reports a folder named *.zip that clearing refuses, and still clears the rest', () => {
    const files = folderWithBackup();
    files.addLink(LINK);
    files.addDirectory(`${FOLDER}/z.zip`);

    const { outcome, reported } = erase(files);

    expect(outcome).toBe('cleared');
    expect(reported.filter((error) => error instanceof EntryNotAFileError)).toHaveLength(1);
    expect(files.kind(ZIP)).toBe('missing');
    expect(files.kind(`${FOLDER}/z.zip`)).toBe('directory');
  });

  it('counts a cleared folder as failed when a regular ZIP survives a removeFile that threw', () => {
    const files = folderWithBackup();
    files.addLink(LINK);
    files.failOn('removeFile', ZIP);

    const { outcome, reported } = erase(files);

    expect(outcome).toBe('failed');
    // The refused delete, the link clearing refused, and the failed delete of the ZIP.
    expect(reported).toHaveLength(3);
    expect(files.kind(ZIP)).toBe('file');
    expect(files.kind(PARTIAL)).toBe('missing');
  });

  it('counts a cleared folder as failed when the lstat of an entry threw', () => {
    const files = folderWithBackup();
    files.addLink(LINK);
    files.failOn('kind', ZIP);

    expect(erase(files).outcome).toBe('failed');
    expect(files.kind(PARTIAL)).toBe('missing');
  });

  it('does not clear after a failure that is no refusal, and counts it as failed', () => {
    const files = folderWithBackup();
    files.failOn('removeDirectory', FOLDER);

    const { outcome, reported } = erase(files);

    expect(outcome).toBe('failed');
    expect(reported).toHaveLength(1);
    expect(reported[0]).not.toBeInstanceOf(EntryTypeRefusedError);
    expect(files.kind(ZIP)).toBe('file');
    expect(files.kind(PARTIAL)).toBe('file');
  });

  it('counts a clearing that throws as failed and reports the refusal and the failure', () => {
    const files = folderWithBackup();
    files.addLink(LINK);
    files.failOn('clearDirectory', FOLDER);

    const { outcome, reported } = erase(files);

    expect(outcome).toBe('failed');
    expect(reported).toHaveLength(2);
    expect(reported[0]).toBeInstanceOf(EntryTypeRefusedError);
    expect(files.kind(ZIP)).toBe('file');
  });
});
