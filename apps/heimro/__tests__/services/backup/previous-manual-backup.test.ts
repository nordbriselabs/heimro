import { describe, expect, it, jest } from '@jest/globals';

import type { BackupReport } from '../../../services/backup/backup-service';
import { findPreviousManualBackup } from '../../../services/backup/previous-manual-backup';
import {
  createFakeLeftoverFiles,
  FAKE_DOCUMENT_DIRECTORY,
  type FakeLeftoverFiles,
} from '../../../test-support/fake-leftover-files';
import { cutShortZip, storedZip } from '../../../test-support/stored-zip';

// Synthetic data only. The lookup only reads: every test checks that the entries stay as they were.

const MANUAL = `${FAKE_DOCUMENT_DIRECTORY}/backups/manual`;
const OLDER_MS = 1_796_083_200_000;
const NEWER_MS = 1_798_761_600_000;
const OLDER_ZIP = `${MANUAL}/${OLDER_MS}/Heimro-Backup-2026-12-01.zip`;
const NEWER_ZIP = `${MANUAL}/${NEWER_MS}/Heimro-Backup-2027-01-01.zip`;

/** Runs the lookup and checks that it changed nothing. */
function find(files: FakeLeftoverFiles) {
  const before = files.entries();
  const reports: BackupReport[] = [];
  const previous = findPreviousManualBackup({ files, report: (report) => reports.push(report) });
  expect(files.entries()).toEqual(before);
  return { previous, reports };
}

describe('findPreviousManualBackup', () => {
  it('finds nothing without backups/manual/', () => {
    const files = createFakeLeftoverFiles();

    expect(find(files)).toEqual({ previous: { kind: 'none' }, reports: [] });
  });

  it('finds nothing when backups/manual is a file', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(MANUAL);

    expect(find(files).previous).toEqual({ kind: 'none' });
  });

  it('finds the backup whose ZIP ends intact, with its date and path to share', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(OLDER_ZIP, storedZip());

    expect(find(files)).toEqual({
      previous: { kind: 'found', takenAt: OLDER_MS, shareablePath: OLDER_ZIP },
      reports: [],
    });
  });

  it('names the newest intact backup', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(OLDER_ZIP, storedZip());
    files.addFile(NEWER_ZIP, storedZip());

    expect(find(files).previous).toEqual({
      kind: 'found',
      takenAt: NEWER_MS,
      shareablePath: NEWER_ZIP,
    });
  });

  it('names an older intact backup over a newer one that was cut short', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(OLDER_ZIP, storedZip());
    files.addFile(NEWER_ZIP, cutShortZip());

    expect(find(files).previous).toEqual({
      kind: 'found',
      takenAt: OLDER_MS,
      shareablePath: OLDER_ZIP,
    });
  });

  it('finds nothing when every ZIP was cut short: none of them can be restored', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(OLDER_ZIP, cutShortZip());

    expect(find(files).previous).toEqual({ kind: 'none' });
  });

  it('counts a folder as intact if any of its ZIPs is', () => {
    const files = createFakeLeftoverFiles();
    const second = `${MANUAL}/${OLDER_MS}/Heimro-Backup-2026-12-01-2.zip`;
    files.addFile(OLDER_ZIP, cutShortZip());
    files.addFile(second, storedZip());

    expect(find(files).previous).toEqual({
      kind: 'found',
      takenAt: OLDER_MS,
      shareablePath: second,
    });
  });

  it('ignores unfinished folders, partial files, directories named .zip and foreign entries', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(`${MANUAL}/${NEWER_MS}/Heimro-Backup-2027-01-01.zip.partial`, storedZip());
    files.addDirectory(`${MANUAL}/${OLDER_MS}/folder.zip`);
    files.addFile(`${MANUAL}/notes/Heimro-Backup.zip`, storedZip());
    files.addFile(`${MANUAL}/0123/Heimro-Backup.zip`, storedZip());
    files.addFile(`${MANUAL}/42`, storedZip());

    expect(find(files).previous).toEqual({ kind: 'none' });
  });

  it('names a backup whose ZIP cannot be read, without a path to share, and reports it', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(OLDER_ZIP, storedZip());
    files.failOn('readEnd', OLDER_ZIP);

    expect(find(files)).toEqual({
      previous: { kind: 'found', takenAt: OLDER_MS, shareablePath: null },
      reports: [{ name: 'Error', code: 'error', step: 'previous-backup-lookup' }],
    });
  });

  it('prefers an older intact backup over a newer one that cannot be read', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(OLDER_ZIP, storedZip());
    files.addFile(NEWER_ZIP, storedZip());
    files.failOn('readEnd', NEWER_ZIP);

    expect(find(files).previous).toEqual({
      kind: 'found',
      takenAt: OLDER_MS,
      shareablePath: OLDER_ZIP,
    });
  });

  it('names the newest unreadable backup when no ZIP ends intact', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(OLDER_ZIP, storedZip());
    files.addFile(NEWER_ZIP, storedZip());
    files.failOn('readEnd', OLDER_ZIP);
    files.failOn('readEnd', NEWER_ZIP);

    const { previous, reports } = find(files);

    expect(previous).toEqual({ kind: 'found', takenAt: NEWER_MS, shareablePath: null });
    expect(reports).toHaveLength(2);
  });

  it('names an unjudged folder as a possible backup, without a path to share, and reports it', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(OLDER_ZIP, storedZip());
    files.failOn('kind', `${MANUAL}/${OLDER_MS}/normal-mode.mark`);

    expect(find(files)).toEqual({
      previous: { kind: 'found', takenAt: OLDER_MS, shareablePath: null },
      reports: [{ name: 'Error', code: 'error', step: 'previous-backup-lookup' }],
    });
  });

  it('names an unjudged folder without a final-named ZIP: it may still be a finished backup', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(`${MANUAL}/${OLDER_MS}/x.zip`);
    files.failOn('kind', `${MANUAL}/${OLDER_MS}/x.zip`);

    expect(find(files).previous).toEqual({
      kind: 'found',
      takenAt: OLDER_MS,
      shareablePath: null,
    });
  });

  it('names a newer unjudged folder over an older one whose ZIP cannot be read', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(OLDER_ZIP, storedZip());
    files.failOn('readEnd', OLDER_ZIP);
    files.addFile(NEWER_ZIP, storedZip());
    files.failOn('kind', NEWER_ZIP);

    expect(find(files).previous).toEqual({
      kind: 'found',
      takenAt: NEWER_MS,
      shareablePath: null,
    });
  });

  it('prefers an older intact backup over a newer unjudged folder', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(OLDER_ZIP, storedZip());
    files.addFile(NEWER_ZIP, storedZip());
    files.failOn('kind', `${MANUAL}/${NEWER_MS}/normal-mode.mark`);

    expect(find(files).previous).toEqual({
      kind: 'found',
      takenAt: OLDER_MS,
      shareablePath: OLDER_ZIP,
    });
  });

  it('gives unknown and reports it when backups/manual/ cannot be listed', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(OLDER_ZIP, storedZip());
    files.failOn('list', MANUAL);

    expect(find(files)).toEqual({
      previous: { kind: 'unknown' },
      reports: [{ name: 'Error', code: 'error', step: 'previous-backup-lookup' }],
    });
  });

  it('gives unknown when a backup folder cannot be listed', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(OLDER_ZIP, storedZip());
    files.failOn('list', `${MANUAL}/${OLDER_MS}`);

    expect(find(files).previous).toEqual({ kind: 'unknown' });
  });

  it('reports the type of a thrown value that is no Error', () => {
    const files = createFakeLeftoverFiles();
    const report = jest.fn<(report: BackupReport) => void>();
    const throwing: FakeLeftoverFiles = {
      ...files,
      kind: () => {
        throw 'no error object';
      },
    };

    expect(findPreviousManualBackup({ files: throwing, report })).toEqual({ kind: 'unknown' });
    expect(report).toHaveBeenCalledWith({
      name: 'string',
      code: 'error',
      step: 'previous-backup-lookup',
    });
  });
});
