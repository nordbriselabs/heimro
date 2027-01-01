import { describe, expect, it } from '@jest/globals';
import type { DeviceId } from '@nordbrise/home-core';

import type { BackupReport } from '../../../services/backup/backup-service';
import {
  readKeptManualBackups,
  type KeptManualBackups,
  type KeptManualBackupsOptions,
} from '../../../services/backup/kept-manual-backups';
import { fakeMarkerFiles } from '../../../test-support/fake-backup-step-files';
import {
  createFakeLeftoverFiles,
  FAKE_DOCUMENT_DIRECTORY,
  type FakeLeftoverFiles,
} from '../../../test-support/fake-leftover-files';
import { cutShortZip, storedZip } from '../../../test-support/stored-zip';

// Synthetic data only. `read` compares the entries and their bytes before and after every call.

const MANUAL = `${FAKE_DOCUMENT_DIRECTORY}/backups/manual`;
const ZIP = 'Heimro-Backup.zip';
const DEVICE_ID = '01900000-0000-7000-8000-0000000000d1' as DeviceId;
const OTHER_DEVICE_ID = '01900000-0000-7000-8000-0000000000d2' as DeviceId;
const CURRENT = { deviceId: DEVICE_ID, restoreNumber: null };
const CURRENT_MARK = `origin-${DEVICE_ID}-synced.mark`;
const NOT_SYNCED_MARK = `origin-${DEVICE_ID}.mark`;
const RESTORED_MARK = `origin-${DEVICE_ID}-1798761600000-synced.mark`;
const OTHER_MARK = `origin-${OTHER_DEVICE_ID}-synced.mark`;
const PHOTO = 'photo/a.jpg';
const SIZE = storedZip().length;

const folderOf = (takenAt: number): string => `${MANUAL}/${takenAt}`;
const inFolder = (takenAt: number, name: string): string => `${folderOf(takenAt)}/${name}`;

/** Adds the folder `<ms>` with an intact ZIP and the empty files `marks`. */
function backup(files: FakeLeftoverFiles, takenAt: number, ...marks: string[]): void {
  files.addFile(inFolder(takenAt, ZIP), storedZip());
  for (const mark of marks) files.addFile(inFolder(takenAt, mark));
}

type Settings = Partial<
  Pick<KeptManualBackupsOptions, 'currentOrigin' | 'missingFiles' | 'nextBackupMode'>
>;

function snapshotOf(files: FakeLeftoverFiles): (readonly [string, Uint8Array | undefined])[] {
  return files
    .entries()
    .map((entry) => [entry, files.bytesOf(`${FAKE_DOCUMENT_DIRECTORY}/${entry}`)] as const);
}

/** Reads the model and checks that nothing changed, no file stays open and no report has a path. */
async function readWithReports(
  files: FakeLeftoverFiles,
  { currentOrigin = CURRENT, missingFiles = [], nextBackupMode = 'normal' }: Settings = {},
): Promise<{ readonly result: KeptManualBackups; readonly reports: BackupReport[] }> {
  const before = snapshotOf(files);
  const reports: BackupReport[] = [];
  const { openForReading, openCount } = fakeMarkerFiles(files);
  const { documentDirectory, kind, list, readEnd, size } = files;
  const result = await readKeptManualBackups({
    files: { documentDirectory, kind, list, readEnd, size, openForReading },
    currentOrigin,
    missingFiles,
    nextBackupMode,
    report: (report) => reports.push(report),
  });
  expect(snapshotOf(files)).toEqual(before);
  expect(openCount()).toBe(0);
  expect(JSON.stringify(reports)).not.toContain('/');
  return { result, reports };
}

type ReadBackups = Extract<KeptManualBackups, { status: 'read' }>;

async function read(files: FakeLeftoverFiles, settings?: Settings): Promise<ReadBackups> {
  const { result } = await readWithReports(files, settings);
  if (result.status !== 'read') throw new Error('test: expected a list');
  return result;
}

const EMPTY: ReadBackups = {
  status: 'read',
  backups: [],
  furtherCopies: [],
  shown: { backups: [], furtherCopies: [] },
  mayHideCopies: false,
};

describe('the kept backups', () => {
  it('are none without backups/manual/', async () => {
    expect(await read(createFakeLeftoverFiles())).toEqual(EMPTY);
  });

  it('are all of keepMarked, keepUnmarked and keepProtected, newest first', async () => {
    const files = createFakeLeftoverFiles();
    backup(files, 1000, 'normal-mode.mark');
    backup(files, 4000, 'normal-mode.mark');
    backup(files, 2000);
    backup(files, 5000);
    backup(files, 3000, 'keep.mark', CURRENT_MARK);
    backup(files, 6000, 'keep.mark', 'normal-mode.mark', CURRENT_MARK);

    const result = await read(files);

    expect(result.shown).toEqual({
      backups: [6000, 5000, 4000, 3000, 2000, 1000],
      furtherCopies: [],
    });
    expect(result.backups.map(({ takenAt }) => takenAt)).toEqual(result.shown.backups);
    expect(result.backups.map(({ fromNormalMode }) => fromNormalMode)).toEqual([
      true,
      false,
      true,
      false,
      false,
      true,
    ]);
    expect(result.backups[0]).toEqual({
      takenAt: 6000,
      sizeInBytes: SIZE,
      keepReasons: ['may-hold-missing-files'],
      mayHoldMissingFiles: true,
      others: { backups: 5, furtherCopies: 0 },
      fromNormalMode: true,
      shareablePath: inFolder(6000, ZIP),
      isNotIntact: false,
      mayHoldFinishedPartial: false,
      damagedMayBeReplaced: false,
    });
    expect(result.backups[2]?.keepReasons).toEqual([]);
  });

  it('can be shared only if the ZIP ends intact, and tell a failed read from a damaged ZIP', async () => {
    const files = createFakeLeftoverFiles();
    files.addFile(inFolder(1000, ZIP), cutShortZip());
    backup(files, 2000, 'normal-mode.mark');
    files.failOn('readEnd', inFolder(2000, ZIP));

    const { backups } = await read(files);

    expect(backups).toMatchObject([
      { takenAt: 2000, shareablePath: null, isNotIntact: false },
      { takenAt: 1000, shareablePath: null, isNotIntact: true },
    ]);
  });

  // #716
  it.each<[string, readonly string[], KeptManualBackupsOptions['nextBackupMode'], boolean]>([
    ['unprotected', [], 'normal', true],
    ['unprotected, from normal mode', ['normal-mode.mark'], 'normal', true],
    ['protected', ['keep.mark'], 'normal', false],
    ['unprotected, in safe mode', [], 'safe', true],
    ['unprotected, from normal mode, in safe mode', ['normal-mode.mark'], 'safe', false],
    ['protected, in safe mode', ['keep.mark'], 'safe', false],
  ])(
    'tell whether a new backup may delete a damaged one: %s',
    async (_case, marks, nextBackupMode, expected) => {
      const files = createFakeLeftoverFiles();
      files.addFile(inFolder(1000, ZIP), cutShortZip());
      for (const mark of marks) files.addFile(inFolder(1000, mark));

      const { backups } = await read(files, { nextBackupMode });

      expect(backups).toMatchObject([{ isNotIntact: true, damagedMayBeReplaced: expected }]);
    },
  );

  it('tell it neither of a damaged one next to a *.partial nor of one that is not damaged', async () => {
    const files = createFakeLeftoverFiles();
    backup(files, 1000);
    backup(files, 2000);
    files.failOn('readEnd', inFolder(2000, ZIP));
    files.addFile(inFolder(3000, ZIP), cutShortZip());
    files.addFile(inFolder(3000, 'other.zip.partial'), storedZip());

    const { backups } = await read(files);

    expect(backups).toMatchObject([
      { takenAt: 3000, isNotIntact: true, damagedMayBeReplaced: false },
      { takenAt: 2000, isNotIntact: false, damagedMayBeReplaced: false },
      { takenAt: 1000, isNotIntact: false, damagedMayBeReplaced: false },
    ]);
  });

  // #719
  it('tell of a *.partial next to the ZIP that may be a finished backup, not of one cut short', async () => {
    const files = createFakeLeftoverFiles();
    for (const takenAt of [1000, 2000, 3000]) {
      files.addFile(inFolder(takenAt, ZIP), cutShortZip());
      files.addFile(inFolder(takenAt, 'keep.mark'));
    }
    files.addFile(inFolder(2000, 'other.zip.partial'), cutShortZip());
    files.addFile(inFolder(3000, 'other.zip.partial'), storedZip());

    expect((await read(files)).backups).toMatchObject([
      { takenAt: 3000, isNotIntact: true, mayHoldFinishedPartial: true },
      { takenAt: 2000, isNotIntact: true, mayHoldFinishedPartial: false },
      { takenAt: 1000, isNotIntact: true, mayHoldFinishedPartial: false },
    ]);
  });

  // #719
  it('tell of a *.partial next to a ZIP that is intact or cannot be read, not of one alone', async () => {
    const files = createFakeLeftoverFiles();
    backup(files, 3000);
    backup(files, 2000);
    files.failOn('readEnd', inFolder(2000, ZIP));
    files.addDirectory(inFolder(1000, ZIP));
    files.addFile(inFolder(1000, 'keep.mark'));
    for (const takenAt of [1000, 2000, 3000]) {
      files.addFile(inFolder(takenAt, 'other.zip.partial'), storedZip());
    }

    expect((await read(files)).backups).toMatchObject([
      { takenAt: 3000, shareablePath: inFolder(3000, ZIP), mayHoldFinishedPartial: true },
      { takenAt: 2000, shareablePath: null, isNotIntact: false, mayHoldFinishedPartial: true },
      // There is no second file to speak of.
      { takenAt: 1000, shareablePath: null, isNotIntact: false, mayHoldFinishedPartial: false },
    ]);
  });

  it('leave out what the cleanup deletes', async () => {
    const files = createFakeLeftoverFiles();
    files.addFile(inFolder(1000, ZIP), cutShortZip());
    backup(files, 2000);
    files.addFile(inFolder(3000, `${ZIP}.partial`), cutShortZip());
    files.addDirectory(folderOf(4000));

    expect((await read(files)).shown).toEqual({ backups: [2000], furtherCopies: [] });
  });

  it('count a *.partial next to the ZIP, but no other file and no link', async () => {
    const files = createFakeLeftoverFiles();
    backup(files, 1000);
    files.addFile(inFolder(1000, 'other.zip.partial'), storedZip());
    files.addLink(inFolder(1000, 'linked.partial'));
    files.addDirectory(inFolder(1000, 'folder.partial'));
    files.addFile(inFolder(1000, 'notes.txt'), Uint8Array.from([1]));

    const { backups, furtherCopies } = await read(files);

    expect(backups).toMatchObject([{ takenAt: 1000, sizeInBytes: 2 * SIZE }]);
    expect(furtherCopies).toEqual([]);
  });

  it('stay in the list without a size if one cannot be read', async () => {
    const files = createFakeLeftoverFiles();
    backup(files, 1000);
    files.failOn('size', inFolder(1000, ZIP));
    files.addFile(inFolder(1000, 'other.zip.partial'), storedZip());

    const { result, reports } = await readWithReports(files);

    expect(result).toMatchObject({
      backups: [{ takenAt: 1000, sizeInBytes: null, shareablePath: inFolder(1000, ZIP) }],
      mayHideCopies: false,
    });
    expect(reports).toEqual([{ name: 'Error', code: 'error', step: 'kept-backups' }]);
  });

  it('hold a protected folder with a *.partial, but none with only a folder named *.zip', async () => {
    const files = createFakeLeftoverFiles();
    for (const takenAt of [1000, 2000]) {
      files.addDirectory(inFolder(takenAt, ZIP));
      files.addFile(inFolder(takenAt, 'keep.mark'));
    }
    files.addFile(inFolder(2000, 'other.zip.partial'), storedZip());

    const { backups, furtherCopies } = await read(files);

    expect(backups).toMatchObject([{ takenAt: 2000, sizeInBytes: SIZE, shareablePath: null }]);
    expect(furtherCopies).toEqual([]);
  });
});

describe('the reasons to keep a protected backup', () => {
  const holding = (path: string): Uint8Array => storedZip({ files: [path] });

  it.each([
    ['the current data', [CURRENT_MARK], ['may-hold-missing-files']],
    ['another database', [OTHER_MARK], ['from-other-data']],
    ['the data after another restore', [RESTORED_MARK], ['from-other-data']],
    ['data nothing names', [], ['origin-unconfirmed']],
    ['the current data, not fully synced', [NOT_SYNCED_MARK], ['origin-unconfirmed']],
  ])('for one made from %s, with no file missing', async (_name, marks, expected) => {
    const files = createFakeLeftoverFiles();
    backup(files, 1000, 'keep.mark', ...marks);

    expect((await read(files)).backups[0]?.keepReasons).toEqual(expected);
  });

  it('are both if a backup of other data also holds a file missing now', async () => {
    const files = createFakeLeftoverFiles();
    files.addFile(inFolder(1000, ZIP), holding(PHOTO));
    files.addFile(inFolder(2000, ZIP), holding('photo/b.jpg'));
    for (const takenAt of [1000, 2000]) {
      files.addFile(inFolder(takenAt, 'keep.mark'));
      files.addFile(inFolder(takenAt, OTHER_MARK));
    }

    const { backups } = await read(files, { missingFiles: [PHOTO] });

    expect(backups.map(({ keepReasons }) => keepReasons)).toEqual([
      ['from-other-data'],
      ['may-hold-missing-files', 'from-other-data'],
    ]);
  });

  // #513: the protection reads only a `*.zip`, but the `*.partial` can be the last copy of a file.
  it.each([
    [
      'next to a cut-short ZIP',
      (files: FakeLeftoverFiles) => {
        files.addFile(inFolder(1000, ZIP), cutShortZip());
      },
    ],
    [
      'next to a folder named *.zip',
      (files: FakeLeftoverFiles) => {
        files.addDirectory(inFolder(1000, ZIP));
      },
    ],
    [
      'next to a ZIP without the file',
      (files: FakeLeftoverFiles) => {
        files.addFile(inFolder(1000, ZIP), holding('photo/b.jpg'));
      },
    ],
  ])('name missing files for a *.partial that may be finished, %s', async (_case, addZip) => {
    const files = createFakeLeftoverFiles();
    addZip(files);
    files.addFile(inFolder(1000, 'keep.mark'));
    files.addFile(inFolder(1000, 'other.zip.partial'), storedZip());
    const reasonsWith = async (missingFiles: Settings['missingFiles']) =>
      (await read(files, { missingFiles })).backups[0]?.keepReasons;

    const both = ['may-hold-missing-files', 'origin-unconfirmed'];
    expect(await reasonsWith([PHOTO])).toEqual(both);
    expect(await reasonsWith('unknown')).toEqual(both);
    expect(await reasonsWith([])).toEqual(['origin-unconfirmed']);

    // Provably cut short: nothing can be restored from it.
    files.addFile(inFolder(1000, 'other.zip.partial'), cutShortZip());
    expect(
      (await read(files, { missingFiles: [PHOTO] })).backups[0]?.keepReasons ?? [],
    ).not.toContain('may-hold-missing-files');
  });

  it('say without an open database that the origin is not confirmed', async () => {
    const files = createFakeLeftoverFiles();
    backup(files, 1000, 'keep.mark', CURRENT_MARK);

    const { backups } = await read(files, { currentOrigin: null, missingFiles: 'unknown' });

    expect(backups[0]?.keepReasons).toEqual(['may-hold-missing-files', 'origin-unconfirmed']);
  });

  it('say so too if the origin marker cannot be read', async () => {
    const files = createFakeLeftoverFiles();
    backup(files, 1000, 'keep.mark', OTHER_MARK);
    files.failOn('kind', inFolder(1000, OTHER_MARK));

    expect((await read(files)).backups[0]?.keepReasons).toEqual(['origin-unconfirmed']);
  });
});

// #692: a file can go missing after the last backup, which then has no `keep.mark` yet.
describe('what may hold a missing file, also without protection', () => {
  const PHOTO_ZIP = storedZip({ files: [PHOTO] });

  it.each<[string, Settings['missingFiles'], boolean]>([
    ['a file it holds is missing', ['photo/b.jpg', PHOTO], true],
    ['only a file it does not hold is missing', ['photo/b.jpg'], false],
    ['no file is missing', [], false],
    ['nobody knows which files are missing', 'unknown', true],
  ])('is an unprotected backup if %s: %s', async (_case, missingFiles, expected) => {
    const files = createFakeLeftoverFiles();
    files.addFile(inFolder(1000, ZIP), PHOTO_ZIP);

    expect((await read(files, { missingFiles })).backups).toMatchObject([
      { keepReasons: [], mayHoldMissingFiles: expected },
    ]);
  });

  it('is one that cannot be read, but none that is cut short', async () => {
    const files = createFakeLeftoverFiles();
    files.addFile(inFolder(1000, ZIP), PHOTO_ZIP);
    files.failOn('readEnd', inFolder(1000, ZIP));
    files.addFile(inFolder(2000, ZIP), cutShortZip(4, { files: [PHOTO] }));

    const { backups } = await read(files, { missingFiles: [PHOTO] });

    expect(
      backups.map(({ takenAt, mayHoldMissingFiles }) => [takenAt, mayHoldMissingFiles]),
    ).toEqual([
      [2000, false],
      [1000, true],
    ]);
    expect((await read(files)).backups.some((backup) => backup.mayHoldMissingFiles)).toBe(false);
  });

  it('is a further copy only while a file may be missing', async () => {
    const files = createFakeLeftoverFiles();
    backup(files, 1000);
    files.addLink(inFolder(1000, 'normal-mode.mark'));
    files.addFile(inFolder(2000, `${ZIP}.partial`), storedZip());
    const heldWith = async (missingFiles: Settings['missingFiles']) =>
      (await read(files, { missingFiles })).furtherCopies.map((copy) => copy.mayHoldMissingFiles);

    expect(await heldWith([PHOTO])).toEqual([true, true]);
    expect(await heldWith('unknown')).toEqual([true, true]);
    expect(await heldWith([])).toEqual([false, false]);
  });

  it('is a protected one exactly if that is one of its reasons', async () => {
    const files = createFakeLeftoverFiles();
    backup(files, 1000, 'keep.mark', CURRENT_MARK);
    backup(files, 2000, 'keep.mark', OTHER_MARK);

    expect((await read(files)).backups).toMatchObject([
      { keepReasons: ['from-other-data'], mayHoldMissingFiles: false },
      { keepReasons: ['may-hold-missing-files'], mayHoldMissingFiles: true },
    ]);
  });
});

describe('the further copies', () => {
  it('are unjudged folders with a regular ZIP and folders kept for a *.partial', async () => {
    const files = createFakeLeftoverFiles();
    backup(files, 1000);
    files.addLink(inFolder(1000, 'normal-mode.mark'));
    files.addFile(inFolder(2000, `${ZIP}.partial`), storedZip());
    files.addLink(inFolder(3000, 'normal-mode.mark'));
    files.addFile(inFolder(3000, `${ZIP}.partial`), storedZip());
    backup(files, 4000, 'normal-mode.mark');

    const result = await read(files);

    const copy = {
      sizeInBytes: SIZE,
      keepReasons: [],
      mayHoldMissingFiles: false,
      // Each has only one file.
      mayHoldFinishedPartial: false,
      others: { backups: 1, furtherCopies: 2 },
    };
    expect(result.furtherCopies).toEqual([
      { takenAt: 3000, ...copy },
      { takenAt: 2000, ...copy },
      { takenAt: 1000, ...copy },
    ]);
    expect(result.shown).toEqual({ backups: [4000], furtherCopies: [3000, 2000, 1000] });
    expect(result.backups[0]?.others).toEqual({ backups: 0, furtherCopies: 3 });
    expect(result.mayHideCopies).toBe(false);
  });

  // #741
  it('tell of a *.partial next to the ZIP that may be a finished backup', async () => {
    const files = createFakeLeftoverFiles();
    backup(files, 1000);
    files.addLink(inFolder(1000, 'normal-mode.mark'));
    files.addFile(inFolder(1000, 'other.zip.partial'), storedZip());

    expect((await read(files)).furtherCopies).toMatchObject([
      { takenAt: 1000, mayHoldFinishedPartial: true },
    ]);
  });

  // ADR-0048 §5: an unjudged protected folder is a further copy; its reasons are not lost.
  it('hold a protected folder that cannot be judged, with its reasons', async () => {
    const files = createFakeLeftoverFiles();
    backup(files, 1000, 'keep.mark', OTHER_MARK);
    files.addLink(inFolder(1000, 'normal-mode.mark'));

    const { backups, furtherCopies } = await read(files);

    expect(backups).toEqual([]);
    expect(furtherCopies).toMatchObject([{ takenAt: 1000, keepReasons: ['from-other-data'] }]);
  });

  // ADR-0034 §7: "a linked ZIP stays per folder" and "a further copy needs a ZIP".
  it('hold a folder with a linked ZIP only next to a real copy', async () => {
    const files = createFakeLeftoverFiles();
    files.addLink(inFolder(1000, 'x.zip'));
    files.addFile(inFolder(1000, `${ZIP}.partial`), cutShortZip());
    backup(files, 2000);
    files.addLink(inFolder(2000, 'x.zip'));
    backup(files, 3000);

    const result = await read(files);

    expect(result.shown).toEqual({ backups: [3000], furtherCopies: [2000] });
    expect(result.furtherCopies[0]?.sizeInBytes).toBe(SIZE);
    expect(result.mayHideCopies).toBe(false);
  });
});

describe('what cannot be read', () => {
  it.each(['kind', 'list'] as const)('hides one folder whose %s fails, and says so', async (op) => {
    const files = createFakeLeftoverFiles();
    backup(files, 1000);
    backup(files, 2000);
    files.failOn(op, folderOf(2000));

    const result = await read(files);

    expect(result.shown).toEqual({ backups: [1000], furtherCopies: [] });
    expect(result.mayHideCopies).toBe(true);
  });

  // ADR-0034 §7: "a linked `<ms>` entry is skipped".
  it('does not include a link with a <ms> name', async () => {
    const files = createFakeLeftoverFiles();
    backup(files, 1000);
    files.addLink(folderOf(2000));

    const result = await read(files);

    expect(result.shown).toEqual({ backups: [1000], furtherCopies: [] });
    expect(result.mayHideCopies).toBe(false);
  });

  it('includes a ZIP whose type cannot be checked', async () => {
    const files = createFakeLeftoverFiles();
    backup(files, 1000);
    files.failOn('kind', inFolder(1000, ZIP));

    expect(await read(files)).toEqual({ ...EMPTY, mayHideCopies: true });
  });

  it('includes an unjudged folder that can be listed only once', async () => {
    const files = createFakeLeftoverFiles();
    backup(files, 1000);
    files.addLink(inFolder(1000, 'normal-mode.mark'));
    const list = files.list;
    let looks = 0;
    const once: FakeLeftoverFiles = {
      ...files,
      list: (path) => {
        if (path === folderOf(1000) && (looks += 1) > 1) throw new Error('fake: list failed');
        return list(path);
      },
    };

    expect(await read(once)).toEqual({ ...EMPTY, mayHideCopies: true });
  });

  // ADR-0034 §7: "the screen says when it cannot read".
  it.each(['kind', 'list'] as const)('is no empty list if %s of all fails', async (op) => {
    const files = createFakeLeftoverFiles();
    backup(files, 1000);
    files.failOn(op, MANUAL);

    expect(await readWithReports(files)).toEqual({
      result: { status: 'unreadable' },
      reports: [{ name: 'Error', code: 'error', step: 'kept-backups' }],
    });
  });
});
