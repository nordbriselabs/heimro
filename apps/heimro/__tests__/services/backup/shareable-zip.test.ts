import { describe, expect, it } from '@jest/globals';

import { ShareableZip, ZipNotShareableError } from '../../../services/backup/shareable-zip';
import { createFakeFileStat } from '../../../test-support/fake-file-stat';
import {
  createFakeLeftoverFiles,
  FAKE_DOCUMENT_DIRECTORY,
  type FakeLeftoverFiles,
} from '../../../test-support/fake-leftover-files';
import { cutShortZip, storedZip } from '../../../test-support/stored-zip';

const DOCUMENTS = FAKE_DOCUMENT_DIRECTORY;
const MANUAL = `${DOCUMENTS}/backups/manual`;
const FOLDER = `${MANUAL}/1798761600000`;
const ZIP = `${FOLDER}/Heimro-Backup-2027-01-01.zip`;

/** The files with `bytes` at `path`. */
function filesWith(path: string, bytes = storedZip()): FakeLeftoverFiles {
  const files = createFakeLeftoverFiles();
  files.addFile(path, bytes);
  return files;
}

describe('ShareableZip.ofSupportData', () => {
  const CACHE = '/app/Caches';
  const RANDOM = '5a'.repeat(16);
  const NAME = 'Heimro-Supportdaten-kein-Backup.zip';
  const SUPPORT_ZIP = `${CACHE}/support/${RANDOM}/${NAME}`;

  /** Support data files with `bytes` at `path`. */
  function supportFilesWith(path: string, bytes = storedZip()) {
    const fileStat = createFakeFileStat();
    fileStat.addDirectory(CACHE);
    fileStat.addFile(path, bytes.length);
    const readEnd = (_path: string, maxLength: number) => ({
      size: bytes.length,
      tail: bytes.slice(-maxLength),
    });
    return { cacheDirectory: CACHE, fileStat, readEnd };
  }

  it('accepts a finished support data ZIP with an intact end record', () => {
    expect(ShareableZip.ofSupportData(supportFilesWith(SUPPORT_ZIP), SUPPORT_ZIP).path).toBe(
      SUPPORT_ZIP,
    );
  });

  it.each([
    ['the live database', `${DOCUMENTS}/data/home.db`],
    ['a manual backup', ZIP],
    ['the safety backup', `${DOCUMENTS}/backups/safety/safety.zip`],
    ['a partial ZIP', `${SUPPORT_ZIP}.partial`],
    ['an unknown name', `${CACHE}/support/${RANDOM}/a.zip`],
    ['a folder that is not random', `${CACHE}/support/notes/${NAME}`],
    ['a ZIP elsewhere in the cache', `${CACHE}/other/${RANDOM}/${NAME}`],
  ])('refuses %s', (_case, path) => {
    expect(() => ShareableZip.ofSupportData(supportFilesWith(path), path)).toThrow(
      ZipNotShareableError,
    );
  });

  it('refuses a ZIP cut short, a deleted one and a failed read', () => {
    const deleted = supportFilesWith(`${CACHE}/other`);
    const unreadable = {
      ...supportFilesWith(SUPPORT_ZIP),
      readEnd: () => {
        throw new Error(SUPPORT_ZIP);
      },
    };

    for (const files of [supportFilesWith(SUPPORT_ZIP, cutShortZip()), deleted, unreadable]) {
      expect(() => ShareableZip.ofSupportData(files, SUPPORT_ZIP)).toThrow(ZipNotShareableError);
    }
  });

  it('refuses a link at the ZIP and one on the way to it', () => {
    const target = `${DOCUMENTS}/data/home.db`;
    const linkedZip = supportFilesWith(target);
    linkedZip.fileStat.addSymlink(SUPPORT_ZIP, target);
    const linkedFolder = supportFilesWith(`${DOCUMENTS}/data/${NAME}`);
    linkedFolder.fileStat.addSymlink(`${CACHE}/support/${RANDOM}`, `${DOCUMENTS}/data`);

    for (const files of [linkedZip, linkedFolder]) {
      expect(() => ShareableZip.ofSupportData(files, SUPPORT_ZIP)).toThrow(ZipNotShareableError);
    }
  });
});

describe('ShareableZip.ofManualBackup', () => {
  it('accepts a finished manual backup with an intact end record', () => {
    expect(ShareableZip.ofManualBackup(filesWith(ZIP), ZIP).path).toBe(ZIP);
  });

  it.each([
    ['the live database', `${DOCUMENTS}/data/home.db`],
    ['the working copy', `${DOCUMENTS}/backup-work/database.sqlite`],
    ['a ZIP outside the backups', `${DOCUMENTS}/data/files/a.zip`],
    // Shared only as a one-time copy (ADR-0044): these paths are written again later.
    ['the safety backup', `${DOCUMENTS}/backups/safety/safety.zip`],
    ['a pending safety backup', `${DOCUMENTS}/backups/safety/pending.zip`],
    ['a partial ZIP', `${ZIP}.partial`],
    ['a ZIP directly in the folder of the backups', `${MANUAL}/a.zip`],
    ['a ZIP deeper down', `${FOLDER}/more/a.zip`],
    ['a folder that is no backup', `${MANUAL}/notes/a.zip`],
  ])('refuses %s', (_case, path) => {
    expect(() => ShareableZip.ofManualBackup(filesWith(path), path)).toThrow(ZipNotShareableError);
  });

  it('refuses a ZIP cut short, an empty file, a folder and a missing file', () => {
    const folder = createFakeLeftoverFiles();
    folder.addDirectory(ZIP);

    for (const files of [
      filesWith(ZIP, cutShortZip()),
      filesWith(ZIP, new Uint8Array()),
      folder,
      createFakeLeftoverFiles(),
    ]) {
      expect(() => ShareableZip.ofManualBackup(files, ZIP)).toThrow(ZipNotShareableError);
    }
  });

  it.each([ZIP, FOLDER, MANUAL, `${DOCUMENTS}/backups`])('refuses a link at %s', (link) => {
    const files = filesWith(ZIP);
    files.addLink(link);

    expect(() => ShareableZip.ofManualBackup(files, ZIP)).toThrow(ZipNotShareableError);
  });

  it('hides why a read failed, since the reason can name the path', () => {
    const files = filesWith(ZIP);
    files.failOn('readEnd', ZIP);

    let thrown: unknown;
    try {
      ShareableZip.ofManualBackup(files, ZIP);
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toMatchObject({ code: 'zipNotShareable' });
    expect(String(thrown)).not.toContain('Documents');
    expect(thrown).not.toHaveProperty('cause');
  });
});
