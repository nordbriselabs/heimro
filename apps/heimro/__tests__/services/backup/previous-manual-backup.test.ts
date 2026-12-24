import { describe, expect, it, jest } from '@jest/globals';

import type { BackupReport } from '../../../services/backup/backup-service';
import {
  deletePreviousManualBackups,
  type ReplaceableFolder,
} from '../../../services/backup/previous-backup-deletion';
import {
  findPreviousManualBackup,
  findShareableManualBackups,
} from '../../../services/backup/previous-manual-backup';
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

/** Marks the folder `<ms>` as a backup from normal mode (ADR-0034 §1). */
function mark(files: FakeLeftoverFiles, takenAt: number): void {
  files.addFile(`${MANUAL}/${takenAt}/normal-mode.mark`);
}

/** The folder `<ms>` on the list of B8, as the plan confirms it. */
const confirmedFolder = (takenAt: number): ReplaceableFolder => ({
  path: `${MANUAL}/${takenAt}`,
  confirmed: true,
  mayHoldBackup: true,
});

/** Runs the lookup and checks that it changed nothing. */
function find(files: FakeLeftoverFiles) {
  const before = files.entries();
  const reports: BackupReport[] = [];
  const previous = findPreviousManualBackup({ files, report: (report) => reports.push(report) });
  expect(files.entries()).toEqual(before);
  return { previous, reports };
}

describe('findShareableManualBackups', () => {
  function shareable(files: FakeLeftoverFiles) {
    const before = files.entries();
    const reports: BackupReport[] = [];
    const backups = findShareableManualBackups({ files, report: (report) => reports.push(report) });
    expect(files.entries()).toEqual(before);
    return { backups, reports };
  }

  const OLDER = { takenAt: OLDER_MS, shareablePath: OLDER_ZIP };
  const NEWER = { takenAt: NEWER_MS, shareablePath: NEWER_ZIP };

  it('lists every intact backup, newest first, whatever its marks', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(OLDER_ZIP, storedZip());
    mark(files, OLDER_MS);
    files.addFile(NEWER_ZIP, storedZip());
    files.addFile(`${MANUAL}/${NEWER_MS}/keep.mark`);

    expect(shareable(files)).toEqual({ backups: [NEWER, OLDER], reports: [] });
  });

  it('leaves out what may not be shared: cut short, unfinished or behind a link', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(`${MANUAL}/1000/Heimro-Backup.zip`, cutShortZip());
    files.addFile(`${MANUAL}/2000/Heimro-Backup.zip.partial`, storedZip());
    files.addLink(`${MANUAL}/3000/Heimro-Backup.zip`);
    files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/backups/safety/safety.zip`, storedZip());

    expect(shareable(files).backups).toEqual([]);
  });

  it('still lists the others when one folder cannot be listed', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(OLDER_ZIP, storedZip());
    files.addFile(NEWER_ZIP, storedZip());
    files.failOn('list', `${MANUAL}/${NEWER_MS}`);

    expect(shareable(files)).toEqual({
      backups: [OLDER],
      reports: [{ name: 'Error', code: 'error', step: 'previous-backup-lookup' }],
    });
  });

  it('lists nothing when backups/manual/ cannot be checked', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(OLDER_ZIP, storedZip());
    files.failOn('kind', MANUAL);

    const { backups, reports } = shareable(files);
    expect(backups).toEqual([]);
    expect(reports).toHaveLength(1);
  });
});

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

  it('names the newest backup by <ms>, not by listing order', () => {
    const files = createFakeLeftoverFiles();
    // "1000" lists before "900": the newer folder comes first.
    files.addFile(`${MANUAL}/1000/Heimro-Backup.zip`, storedZip());
    files.addFile(`${MANUAL}/900/Heimro-Backup.zip`, storedZip());

    expect(find(files).previous).toEqual({
      kind: 'found',
      takenAt: 1000,
      shareablePath: `${MANUAL}/1000/Heimro-Backup.zip`,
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

  // ADR-0034 §4: the dialog names the newest backup that goes; if it cannot be read, the newest
  // intact one that goes too is offered for sharing instead (#124).
  it('names a newer backup that cannot be read and offers an older intact one to share', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(OLDER_ZIP, storedZip());
    files.addFile(NEWER_ZIP, storedZip());
    files.failOn('readEnd', NEWER_ZIP);

    expect(find(files).previous).toEqual({
      kind: 'found',
      takenAt: NEWER_MS,
      shareablePath: null,
      olderShareable: { takenAt: OLDER_MS, shareablePath: OLDER_ZIP },
    });
  });

  it('offers the newest of several older intact backups, by <ms>', () => {
    const files = createFakeLeftoverFiles();
    const oldest = `${MANUAL}/900/Heimro-Backup.zip`;
    // "1000" lists before "900": the newer intact folder comes first.
    files.addFile(`${MANUAL}/1000/Heimro-Backup.zip`, storedZip());
    files.addFile(oldest, storedZip());
    files.addFile(NEWER_ZIP, storedZip());
    files.failOn('readEnd', NEWER_ZIP);

    expect(find(files).previous).toEqual({
      kind: 'found',
      takenAt: NEWER_MS,
      shareablePath: null,
      olderShareable: { takenAt: 1000, shareablePath: `${MANUAL}/1000/Heimro-Backup.zip` },
    });
  });

  it('offers no older backup that was cut short next to a newer one that cannot be read', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(OLDER_ZIP, cutShortZip());
    files.addFile(NEWER_ZIP, storedZip());
    files.failOn('readEnd', NEWER_ZIP);

    expect(find(files).previous).toEqual({
      kind: 'found',
      takenAt: NEWER_MS,
      shareablePath: null,
    });
  });

  it('never offers the kept marked backup next to a newer one that cannot be read', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(OLDER_ZIP, storedZip());
    mark(files, OLDER_MS);
    files.addFile(NEWER_ZIP, storedZip());
    files.failOn('readEnd', NEWER_ZIP);

    expect(find(files).previous).toEqual({
      kind: 'found',
      takenAt: NEWER_MS,
      shareablePath: null,
    });
  });

  // The offered older backup is one B8 in safe mode then deletes: the dialog and B8 judge the
  // folders separately, but by one rule (`foldersReplacedInSafeMode`).
  it('offers an older intact backup that B8 in safe mode then deletes', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(OLDER_ZIP, storedZip());
    files.addFile(NEWER_ZIP, storedZip());
    files.failOn('readEnd', NEWER_ZIP);
    const named = find(files).previous;
    const newFolder = `${MANUAL}/${NEWER_MS + 1}`;
    files.addFile(`${newFolder}/Heimro-Backup-2027-01-02.zip`, storedZip());

    deletePreviousManualBackups({
      files,
      manualFolder: MANUAL,
      newFolder,
      mode: 'safe',
      replaceable: [OLDER_MS, NEWER_MS].map(confirmedFolder),
      reportError: () => undefined,
    });

    expect(named).toMatchObject({ olderShareable: { takenAt: OLDER_MS } });
    expect(files.kind(`${MANUAL}/${OLDER_MS}`)).toBe('missing');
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

  // B8 in safe mode keeps every unjudged folder (`keepUnjudged`, ADR-0034 §2, §3), so a new
  // backup deletes nothing of it and the safe mode does not ask.
  it('does not name an unjudged folder, which B8 in safe mode keeps, and reports it', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(OLDER_ZIP, storedZip());
    files.failOn('kind', `${MANUAL}/${OLDER_MS}/normal-mode.mark`);

    expect(find(files)).toEqual({
      previous: { kind: 'none' },
      reports: [{ name: 'Error', code: 'error', step: 'previous-backup-lookup' }],
    });
  });

  it('does not name an unjudged folder whose *.zip entry cannot be checked', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(`${MANUAL}/${OLDER_MS}/x.zip`);
    files.failOn('kind', `${MANUAL}/${OLDER_MS}/x.zip`);

    expect(find(files).previous).toEqual({ kind: 'none' });
  });

  it('names an older backup that cannot be read over a newer unjudged folder', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(OLDER_ZIP, storedZip());
    files.failOn('readEnd', OLDER_ZIP);
    files.addFile(NEWER_ZIP, storedZip());
    files.failOn('kind', NEWER_ZIP);

    expect(find(files).previous).toEqual({
      kind: 'found',
      takenAt: OLDER_MS,
      shareablePath: null,
    });
  });

  it('names an older intact backup next to a newer unjudged folder', () => {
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

  describe('the kept marked backup (ADR-0034 §4)', () => {
    it('does not ask when only a marked backup is there, and never names it', () => {
      const files = createFakeLeftoverFiles();
      files.addFile(OLDER_ZIP, storedZip());
      mark(files, OLDER_MS);

      expect(find(files)).toEqual({ previous: { kind: 'none' }, reports: [] });
    });

    it('does not name a marked backup that cannot be read: B8 in safe mode keeps it', () => {
      const files = createFakeLeftoverFiles();
      files.addFile(OLDER_ZIP, storedZip());
      mark(files, OLDER_MS);
      files.failOn('readEnd', OLDER_ZIP);

      expect(find(files).previous).toEqual({ kind: 'none' });
    });

    it('names a newer unmarked backup next to an older marked one, with its ZIP to share', () => {
      const files = createFakeLeftoverFiles();
      files.addFile(OLDER_ZIP, storedZip());
      mark(files, OLDER_MS);
      files.addFile(NEWER_ZIP, storedZip());

      expect(find(files)).toEqual({
        previous: { kind: 'found', takenAt: NEWER_MS, shareablePath: NEWER_ZIP },
        reports: [],
      });
    });

    it('names a newer unmarked backup that cannot be read, without a path to share', () => {
      const files = createFakeLeftoverFiles();
      files.addFile(OLDER_ZIP, storedZip());
      mark(files, OLDER_MS);
      files.addFile(NEWER_ZIP, storedZip());
      files.failOn('readEnd', NEWER_ZIP);

      expect(find(files).previous).toEqual({
        kind: 'found',
        takenAt: NEWER_MS,
        shareablePath: null,
      });
    });

    it('names an older unmarked backup next to a newer marked one (clock ahead)', () => {
      const files = createFakeLeftoverFiles();
      files.addFile(OLDER_ZIP, storedZip());
      files.addFile(NEWER_ZIP, storedZip());
      mark(files, NEWER_MS);

      expect(find(files).previous).toEqual({
        kind: 'found',
        takenAt: OLDER_MS,
        shareablePath: OLDER_ZIP,
      });
    });

    // ADR-0054, addendum point 3: safe mode keeps every backup from normal mode.
    it.each(['intact', 'unreadable'])(
      'does not ask for an older marked backup that is %s next to a newer marked one',
      (state) => {
        const files = createFakeLeftoverFiles();
        files.addFile(OLDER_ZIP, storedZip());
        mark(files, OLDER_MS);
        if (state === 'unreadable') files.failOn('readEnd', OLDER_ZIP);
        files.addFile(NEWER_ZIP, storedZip());
        mark(files, NEWER_MS);

        expect(find(files).previous).toEqual({ kind: 'none' });
      },
    );

    it('does not ask when the only unmarked folder was cut short', () => {
      const files = createFakeLeftoverFiles();
      files.addFile(OLDER_ZIP, storedZip());
      mark(files, OLDER_MS);
      files.addFile(NEWER_ZIP, cutShortZip());

      expect(find(files).previous).toEqual({ kind: 'none' });
    });
  });

  // The dialog and B8 share one rule (`foldersReplacedInSafeMode`): the named folder is one that
  // a verified safe-mode backup then deletes, and the marked one stays.
  it('names a folder that B8 in safe mode then deletes, never the one it keeps', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(OLDER_ZIP, storedZip());
    mark(files, OLDER_MS);
    files.addFile(NEWER_ZIP, storedZip());
    const named = find(files).previous;
    const newFolder = `${MANUAL}/${NEWER_MS + 1}`;
    files.addFile(`${newFolder}/Heimro-Backup-2027-01-02.zip`, storedZip());

    deletePreviousManualBackups({
      files,
      manualFolder: MANUAL,
      newFolder,
      mode: 'safe',
      replaceable: [OLDER_MS, NEWER_MS].map(confirmedFolder),
      reportError: () => undefined,
    });

    expect(named).toEqual({ kind: 'found', takenAt: NEWER_MS, shareablePath: NEWER_ZIP });
    expect(files.kind(`${MANUAL}/${NEWER_MS}`)).toBe('missing');
    expect(files.kind(OLDER_ZIP)).toBe('file');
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

    // The others are still judged, and one that goes is named.
    files.addFile(NEWER_ZIP, storedZip());
    expect(find(files).previous).toEqual({
      kind: 'found',
      takenAt: NEWER_MS,
      shareablePath: NEWER_ZIP,
    });
  });

  it('takes a link under a <ms> name for no backup, but not an entry it cannot check', () => {
    const files = createFakeLeftoverFiles();
    files.addLink(`${MANUAL}/${OLDER_MS}`);
    expect(find(files).previous).toEqual({ kind: 'none' });

    files.addFile(NEWER_ZIP, storedZip());
    files.failOn('kind', `${MANUAL}/${NEWER_MS}`);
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
