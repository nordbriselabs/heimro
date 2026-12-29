import { describe, expect, it, jest } from '@jest/globals';
import type { BackupSnapshot, DeviceId, StoredRestoreNumber } from '@nordbrise/home-core';

import {
  protectWithoutSafetyBackup,
  runManualBackup,
  type BackupReport,
  type BackupStepFiles,
  type BackupSteps,
  type BackupStepsOutcome,
  type BackupWarning,
  type CancelSignal,
  type LiveDataMode,
} from '../../../services/backup/backup-service';
import { createDataLock } from '../../../services/backup/data-lock';
import { runLeftoverCleanup } from '../../../services/backup/leftover-cleanup';
import {
  KeepMarkNotConfirmedError,
  planProtection,
  writeKeepMarks,
  type ProtectionPlan,
} from '../../../services/backup/manual-backup-protection';
import { runSafetyBackup } from '../../../services/backup/safety-backup';
import {
  createFakeBackupExclusion,
  fileStatOverKind,
} from '../../../test-support/fake-backup-exclusion';
import {
  fakeMarkerFiles,
  type FakeMarkerFiles,
} from '../../../test-support/fake-backup-step-files';
import {
  createFakeLeftoverFiles,
  FAKE_DOCUMENT_DIRECTORY,
  type FakeLeftoverFiles,
} from '../../../test-support/fake-leftover-files';
import {
  cutShortZip,
  storedZip,
  storedZipWithManifest,
  type StoredZipContent,
} from '../../../test-support/stored-zip';

// Synthetic data only. The tests of ADR-0048 §7 and ADR-0054 for a manual backup: which folders are
// protected, and whole backups one after the other through `runManualBackup`, with fake steps B2–B8
// that write real ZIPs, so each backup is the previous one of the next. R8 is in
// `safety-backup.test.ts`, the judgement and B8's rule in `manual-backup-golden-layouts.test.ts`.

const MANUAL = `${FAKE_DOCUMENT_DIRECTORY}/backups/manual`;
const PHOTO_A = 'photo/a.jpg';
const PHOTO_B = 'photo/b.jpg';
const ZIP = 'Heimro-Backup.zip';
/** Newer than any schema this app version knows. */
const NEWER_SCHEMA = 9000;
/** The `device_id` of the database most backups here come from, and that of another one. */
const DEVICE_ID = '01900000-0000-7000-8000-0000000000d1' as DeviceId;
const OTHER_DEVICE_ID = '01900000-0000-7000-8000-0000000000d2' as DeviceId;

const B8_FAILED = {
  status: 'failed',
  failure: { code: 'archive-failed', step: 'B8', reason: 'error' },
} as const;

/** The warning about the earlier backup `takenAt`, or about all of them (ADR-0054, addendum point 4). */
const notProtected = (takenAt: number | null): BackupWarning => ({
  step: 'protect-backups',
  code: 'error',
  takenAt,
});

type FakeFiles = FakeLeftoverFiles & BackupStepFiles & FakeMarkerFiles;

function backupFiles(): FakeFiles {
  const fake = createFakeLeftoverFiles();
  return { ...fake, ...fakeMarkerFiles(fake), createDirectory: fake.addDirectory };
}

const folderOf = (takenAt: number): string => `${MANUAL}/${takenAt}`;
const zipOf = (takenAt: number): string => `${folderOf(takenAt)}/${ZIP}`;
const keepMarkOf = (takenAt: number): string => `${folderOf(takenAt)}/keep.mark`;
const SYNCED_ORIGIN = `origin-${DEVICE_ID}-synced.mark`;
const originOf = (takenAt: number, deviceId = DEVICE_ID): string =>
  `${folderOf(takenAt)}/origin-${deviceId}-synced.mark`;
/** The marker of a backup whose sync failed, and of every one by an app version before #438. */
const unsyncedOriginOf = (takenAt: number): string =>
  `${folderOf(takenAt)}/origin-${DEVICE_ID}.mark`;

/** The `<ms>` folders in `backups/manual/`, sorted; those with a `keep.mark` end in `+keep`. */
function backupsIn(files: FakeLeftoverFiles): string[] {
  const entries = files.entries();
  return entries
    .filter((entry) => /^backups[/]manual[/][0-9]+$/.test(entry))
    .map((entry) => {
      const name = entry.slice('backups/manual/'.length);
      return entries.includes(`${entry}/keep.mark`) ? `${name}+keep` : name;
    });
}

describe('planProtection', () => {
  interface Planned {
    readonly plan: ProtectionPlan;
    readonly errors: unknown[];
  }

  async function plan(files: FakeFiles, newFolder = folderOf(9000)): Promise<Planned> {
    const errors: unknown[] = [];
    const planned = await planProtection({
      files,
      manualFolder: MANUAL,
      newFolder,
      missingFiles: [PHOTO_A],
      reportError: (error) => errors.push(error),
    });
    expect(files.openCount()).toBe(0);
    return { plan: planned, errors };
  }

  // Without an origin, as for the safety backup of a restore, the plan lets no folder go.
  const NOTHING: ProtectionPlan = {
    alreadyProtected: [],
    toProtect: [],
    fromOtherData: [],
    replaceable: [],
    notProtected: [],
  };
  const PROTECT_1000: ProtectionPlan = { ...NOTHING, toProtect: [folderOf(1000)] };

  const zips: [string, Uint8Array, ProtectionPlan][] = [
    ['holds the missing file', storedZip({ files: [PHOTO_A, PHOTO_B] }), PROTECT_1000],
    [
      'holds it, with a schema newer than the app',
      storedZip({ files: [PHOTO_A], schemaVersion: NEWER_SCHEMA }),
      PROTECT_1000,
    ],
    ['missed it already', storedZip({ files: [PHOTO_B], missingFiles: [PHOTO_A] }), NOTHING],
    ['is older than the file, so it does not name it', storedZip({ files: [PHOTO_B] }), NOTHING],
    [
      'lacks it, with a schema newer than the app',
      storedZip({ files: [PHOTO_B], schemaVersion: NEWER_SCHEMA }),
      NOTHING,
    ],
    ['has no manifest at its start', storedZipWithBrokenStart(), PROTECT_1000],
    ['has an invalid manifest', storedZipWithManifest('no json'), PROTECT_1000],
    [
      'has a newer format that names no schema version',
      storedZipWithManifest('{"format":"nordbrise-home-backup","format_version":99}'),
      PROTECT_1000,
    ],
    [
      'has a newer format with a schema version',
      storedZipWithManifest(
        '{"format":"nordbrise-home-backup","format_version":99,"schema_version":3}',
      ),
      PROTECT_1000,
    ],
    ['is cut short', cutShortZip(4, { files: [PHOTO_A] }), NOTHING],
  ];

  function storedZipWithBrokenStart(): Uint8Array {
    const zip = storedZip();
    zip[0] = 0;
    return zip;
  }

  it.each(zips)('judges a backup that %s', async (_name, zip, expected) => {
    const files = backupFiles();
    files.addFile(zipOf(1000), zip);

    expect(await plan(files)).toEqual({ plan: expected, errors: [] });
  });

  // The folder fallback of a restore (ADR-0048 §1): the same table without a manifest.
  it('protects every backup but one cut short if the missing files are unknown', async () => {
    const files = backupFiles();
    files.addFile(zipOf(1000), storedZip());
    files.addFile(zipOf(2000), storedZipWithBrokenStart());
    files.addFile(zipOf(3000), storedZip());
    files.failOn('readEnd', zipOf(3000));
    files.addLink(`${folderOf(4000)}/${ZIP}`);
    files.addFile(zipOf(5000), cutShortZip());
    files.addFile(`${folderOf(6000)}/${ZIP}.partial`, storedZip());
    files.addDirectory(folderOf(7000));
    files.addFile(zipOf(8000), storedZip());
    files.addFile(keepMarkOf(8000));
    files.addFile(`${MANUAL}/not-ours/${ZIP}`, storedZip());
    const open = jest.spyOn(files, 'openForReading');

    const planned = await planProtection({
      files,
      manualFolder: MANUAL,
      newFolder: null,
      missingFiles: 'unknown',
      reportError: () => undefined,
    });

    expect(planned).toEqual({
      ...NOTHING,
      alreadyProtected: [folderOf(8000)],
      toProtect: [1000, 2000, 3000, 4000].map(folderOf),
    });
    expect(open).not.toHaveBeenCalled();
  });

  it('protects a backup whose end or start cannot be read, and reports it', async () => {
    const files = backupFiles();
    files.addFile(zipOf(1000), storedZip());
    files.failOn('readEnd', zipOf(1000));
    files.addFile(zipOf(2000), storedZip());
    const unreadable: FakeFiles = {
      ...files,
      openForReading: () => {
        throw new Error('fake: cannot open');
      },
    };

    const { plan: planned, errors } = await plan(unreadable);

    expect(planned.toProtect).toEqual([folderOf(1000), folderOf(2000)]);
    expect(errors).toHaveLength(2);
  });

  it('closes a backup it cannot read to the end and protects it', async () => {
    const files = backupFiles();
    files.addFile(zipOf(1000), storedZip());
    const failing: FakeFiles = {
      ...files,
      openForReading: (path) =>
        Object.assign(files.openForReading(path), {
          readBytes: () => Promise.reject(new Error('fake: read failed')),
        }),
    };

    expect((await plan(failing)).plan).toEqual(PROTECT_1000);
  });

  it('protects an unjudged folder only if it has an entry named *.zip', async () => {
    const files = backupFiles();
    files.addLink(`${folderOf(1000)}/${ZIP}`);
    files.addLink(`${folderOf(2000)}/normal-mode.mark`);
    files.addFile(`${folderOf(3000)}/${ZIP}.partial`);

    expect((await plan(files)).plan).toEqual(PROTECT_1000);
  });

  it('skips the new folder and reads no manifest of a protected one', async () => {
    const files = backupFiles();
    files.addFile(zipOf(1000), storedZip({ files: [PHOTO_A] }));
    files.addLink(keepMarkOf(1000));
    files.addFile(zipOf(2000), storedZip({ files: [PHOTO_A] }));
    const open = jest.spyOn(files, 'openForReading');

    const { plan: planned } = await plan(files, folderOf(2000));

    expect(planned).toEqual({ ...NOTHING, alreadyProtected: [folderOf(1000)] });
    expect(open).not.toHaveBeenCalled();
  });

  // ADR-0054, addendum point 4: one folder stops neither the plan nor the backup.
  it('names a folder whose keep.mark it cannot check and plans the others', async () => {
    const files = backupFiles();
    files.addFile(zipOf(1000), storedZip({ files: [PHOTO_A] }));
    files.addFile(zipOf(2000), storedZip({ files: [PHOTO_A] }));
    files.failOn('kind', keepMarkOf(2000));

    const { plan: planned, errors } = await plan(files);

    expect(planned).toEqual({ ...PROTECT_1000, notProtected: [2000] });
    expect(errors).toHaveLength(1);
  });

  it('names a folder it cannot list and plans the others', async () => {
    const files = backupFiles();
    files.addFile(zipOf(1000), storedZip({ files: [PHOTO_A] }));
    files.addFile(zipOf(2000), storedZip({ files: [PHOTO_A] }));
    files.failOn('list', folderOf(2000));

    const { plan: planned, errors } = await plan(files);

    expect(planned).toEqual({ ...PROTECT_1000, notProtected: [2000] });
    expect(errors).toEqual([new Error('fake: list failed')]);
  });

  it('skips a <ms> link but names a <ms> entry that cannot be read', async () => {
    const files = backupFiles();
    files.addFile(zipOf(1000), storedZip({ files: [PHOTO_A] }));
    files.addLink(folderOf(2000));

    const { plan: planned, errors } = await plan(files);
    expect(planned).toEqual(PROTECT_1000);
    expect(errors).toHaveLength(1);

    // The new folder itself never counts.
    files.addDirectory(folderOf(3000));
    files.failOn('kind', folderOf(3000));
    expect((await plan(files, folderOf(3000))).plan).toEqual(PROTECT_1000);
    expect((await plan(files)).plan).toEqual({ ...PROTECT_1000, notProtected: [3000] });
  });

  it('throws when the folder of all backups cannot be listed, but not for the new one', async () => {
    const files = backupFiles();
    files.addFile(zipOf(1000), storedZip({ files: [PHOTO_A] }));
    files.addDirectory(folderOf(9000));
    files.failOn('list', folderOf(9000));
    expect((await plan(files)).plan).toEqual(PROTECT_1000);

    files.failOn('list', MANUAL);
    await expect(plan(files)).rejects.toEqual(new Error('fake: list failed'));
  });
});

// ADR-0054, addendum point 3: what the plan confirms as replaceable is all that B8 may delete.
describe('the replaceable folders of the plan', () => {
  const MODES = ['normal', 'safe'] as const;

  interface Replaceable {
    /** The `<ms>` of each folder on the list and whether it is confirmed. */
    readonly folders: [number, boolean][];
    readonly errors: unknown[];
  }

  async function replaceable(
    files: FakeFiles,
    mode: LiveDataMode['kind'],
    missingFiles: readonly string[] = [],
  ): Promise<Replaceable> {
    const errors: unknown[] = [];
    const plan = await planProtection({
      files,
      manualFolder: MANUAL,
      newFolder: folderOf(9000),
      missingFiles,
      origin: { markerFile: SYNCED_ORIGIN, mode },
      reportError: (error) => errors.push(error),
    });
    const folders = plan.replaceable.map(({ path, confirmed }): [number, boolean] => [
      Number(path.slice(MANUAL.length + 1)),
      confirmed,
    ]);
    return { folders, errors };
  }

  const normalMarkOf = (takenAt: number): string => `${folderOf(takenAt)}/normal-mode.mark`;

  /** A backup of the current database. */
  function own(files: FakeFiles, takenAt: number, zip = storedZip(BOTH)): void {
    files.addFile(zipOf(takenAt), zip);
    files.addFile(originOf(takenAt));
  }

  it.each(MODES)('are the confirmed backups in %s mode', async (mode) => {
    const files = backupFiles();
    own(files, 1000);
    own(files, 2000);
    files.addFile(keepMarkOf(2000));
    own(files, 3000);
    files.failOn('kind', keepMarkOf(3000));
    files.addFile(zipOf(4000), storedZip());
    files.addFile(originOf(4000, OTHER_DEVICE_ID));
    files.addFile(zipOf(5000), storedZip());
    files.addDirectory(originOf(5000));
    own(files, 6000);
    files.addFile(`${zipOf(6000)}.partial`, storedZip());

    expect((await replaceable(files, mode)).folders).toEqual([[1000, true]]);
  });

  it.each(MODES)('are none with a file missing now in %s mode', async (mode) => {
    const files = backupFiles();
    own(files, 1000);
    own(files, 2000, storedZip({ files: [PHOTO_B] }));

    expect((await replaceable(files, mode, [PHOTO_A])).folders).toEqual([[2000, true]]);
  });

  it('include a backup from normal mode only in normal mode', async () => {
    const files = backupFiles();
    own(files, 1000);
    files.addFile(normalMarkOf(1000));

    expect((await replaceable(files, 'normal')).folders).toEqual([[1000, true]]);
    expect((await replaceable(files, 'safe')).folders).toEqual([]);
  });

  it('include no cut-short marked folder in safe mode only because of a protected newer one', async () => {
    const files = backupFiles();
    for (const takenAt of [1000, 2000, 3000, 4000]) files.addFile(normalMarkOf(takenAt));
    own(files, 1000, cutShortZip());
    own(files, 2000);
    own(files, 3000, cutShortZip());
    // Not from the current database: it gets a keep.mark and pushes 3000 out no more.
    files.addFile(zipOf(4000), storedZip());

    expect((await replaceable(files, 'safe')).folders).toEqual([[1000, false]]);
  });

  // Review of #435: it stays because of the failed check, so the screen has to name it.
  it.each(MODES)(
    'leave out, and the plan names, a folder without a ZIP whose keep.mark it cannot check, in %s mode',
    async (mode) => {
      const files = backupFiles();
      files.addLink(normalMarkOf(1000));
      files.addFile(originOf(1000));
      files.failOn('kind', keepMarkOf(1000));

      const plan = await planProtection({
        files,
        manualFolder: MANUAL,
        newFolder: folderOf(9000),
        missingFiles: [],
        origin: { markerFile: SYNCED_ORIGIN, mode },
        reportError: () => undefined,
      });

      expect(plan).toEqual({
        alreadyProtected: [],
        toProtect: [],
        fromOtherData: [],
        replaceable: [],
        notProtected: [1000],
      });
    },
  );

  // It stays because of a failed read, not because it is known to be foreign (#499).
  describe('and an origin marker that cannot be read', () => {
    async function planWithUnreadableOrigin(arrange: (files: FakeFiles) => void) {
      const files = backupFiles();
      arrange(files);
      files.addFile(originOf(1000));
      files.failOn('kind', originOf(1000));

      return planProtection({
        files,
        manualFolder: MANUAL,
        newFolder: folderOf(9000),
        missingFiles: [],
        origin: { markerFile: SYNCED_ORIGIN, mode: 'normal' },
        reportError: () => undefined,
      });
    }
    const NONE: ProtectionPlan = {
      alreadyProtected: [],
      toProtect: [],
      fromOtherData: [],
      replaceable: [],
      notProtected: [],
    };
    const addUnjudged = (files: FakeFiles): void => files.addLink(normalMarkOf(1000));

    it('name a folder without a ZIP as not protected and let it stay', async () => {
      const plan = await planWithUnreadableOrigin(addUnjudged);

      expect(plan).toEqual({ ...NONE, notProtected: [1000] });
    });

    it('name it once if its keep.mark cannot be checked either', async () => {
      const plan = await planWithUnreadableOrigin((files) => {
        addUnjudged(files);
        files.failOn('kind', keepMarkOf(1000));
      });

      expect(plan).toEqual({ ...NONE, notProtected: [1000] });
    });

    it('do not name a folder without a ZIP that has a keep.mark', async () => {
      const plan = await planWithUnreadableOrigin((files) => {
        addUnjudged(files);
        files.addFile(keepMarkOf(1000));
      });

      expect(plan).toEqual(NONE);
    });

    it('protect a folder with a ZIP as made from other data', async () => {
      const plan = await planWithUnreadableOrigin((files) =>
        files.addFile(zipOf(1000), storedZip()),
      );

      expect(plan).toEqual({
        ...NONE,
        toProtect: [folderOf(1000)],
        fromOtherData: [folderOf(1000)],
      });
    });
  });

  describe('and a folder that cannot be judged', () => {
    const addZip = (files: FakeFiles): void => files.addFile(zipOf(1000), storedZip());
    const addOrigin = (files: FakeFiles): void => files.addFile(originOf(1000));
    const addKeepMark = (files: FakeFiles): void => files.addFile(keepMarkOf(1000));

    /** What is in the folder, the missing files, whether it goes, and the failed reads. */
    const cases: [string, ((files: FakeFiles) => void)[], readonly string[], boolean, number][] = [
      ['a ZIP and the current origin', [addZip, addOrigin], [], true, 1],
      ['a ZIP and no origin', [addZip], [], false, 1],
      ['a ZIP while a file is missing', [addZip, addOrigin], [PHOTO_A], false, 1],
      ['a ZIP and a keep.mark', [addZip, addOrigin, addKeepMark], [], false, 1],
      ['no ZIP but the current origin', [addOrigin], [], true, 1],
      ['no ZIP while a file is missing', [addOrigin], [PHOTO_A], true, 1],
      ['no ZIP and no origin', [], [], false, 1],
      ['no ZIP but a keep.mark', [addOrigin, addKeepMark], [], false, 1],
      [
        'no ZIP but a link as keep.mark',
        [addOrigin, (files) => files.addLink(keepMarkOf(1000))],
        [],
        false,
        2,
      ],
      [
        'no ZIP and a keep.mark that cannot be checked',
        [addOrigin, (files) => files.failOn('kind', keepMarkOf(1000))],
        [],
        false,
        2,
      ],
      [
        'no ZIP and an origin marker that cannot be checked',
        [(files) => files.addLink(originOf(1000))],
        [],
        false,
        2,
      ],
    ];

    it.each(cases)('with %s', async (_name, arrange, missingFiles, goes, reported) => {
      const files = backupFiles();
      files.addLink(normalMarkOf(1000));
      for (const add of arrange) add(files);

      const { folders, errors } = await replaceable(files, 'normal', missingFiles);

      expect(folders).toEqual(goes ? [[1000, true]] : []);
      expect(errors).toHaveLength(reported);
      expect((await replaceable(files, 'safe', missingFiles)).folders).toEqual([]);
    });
  });
});

describe('writeKeepMarks', () => {
  function write(files: FakeFiles, takenAts: readonly number[]) {
    const errors: unknown[] = [];
    const written = writeKeepMarks(files, takenAts.map(folderOf), (error) => errors.push(error));
    return { ...written, errors };
  }

  it('writes every mark and goes on after one it cannot write', () => {
    const files = backupFiles();
    for (const takenAt of [1000, 3000]) files.addDirectory(folderOf(takenAt));

    expect(write(files, [1000, 2000, 3000])).toEqual({
      marked: [folderOf(1000), folderOf(3000)],
      notProtected: [2000],
      errors: [new Error('fake: no parent folder')],
    });
    for (const takenAt of [1000, 3000]) expect(files.kind(keepMarkOf(takenAt))).toBe('file');
  });

  it('names the backup whose mark is not there after writing it', () => {
    const files = { ...backupFiles(), createEmptyFile: () => undefined };

    const { marked, notProtected, errors } = write(files, [1000]);

    expect({ marked, notProtected }).toEqual({ marked: [], notProtected: [1000] });
    expect(errors).toEqual([expect.any(KeepMarkNotConfirmedError)]);
  });
});

/** What the live data of one backup holds. */
interface Data extends StoredZipContent {
  readonly mode?: LiveDataMode['kind'];
  /** The `device_id` of the live database, or what reading it does. */
  readonly deviceId?: DeviceId | null | (() => never);
  /** The number of the last passed restore in the live database; without it, never restored. */
  readonly restoreNumber?: StoredRestoreNumber;
  /** Default true. */
  readonly liveDataSynced?: boolean;
}

/** Data the restore with this number put in place. */
const restoredBy = (number: number): Pick<Data, 'restoreNumber'> => ({
  restoreNumber: { status: 'number', number },
});

interface BackupRun {
  readonly outcome: BackupStepsOutcome;
  readonly reports: BackupReport[];
}

/** Fake steps B2–B8 that write a real ZIP with `content`. */
function stepsWriting(
  files: FakeFiles,
  now: number,
  { liveDataSynced = true, ...content }: StoredZipContent & Pick<Data, 'liveDataSynced'>,
): BackupSteps {
  const snapshot: BackupSnapshot = {
    databasePath: `${FAKE_DOCUMENT_DIRECTORY}/backup-work/database.sqlite`,
    createdAt: now,
    schemaVersion: content.schemaVersion ?? 1,
    checks: 'full',
    files: [],
    missingFiles: content.missingFiles ?? [],
    liveDataSynced,
  };
  return {
    createSnapshot: () => Promise.resolve(snapshot),
    writeArchive: (_snapshot, partialPath) => {
      const bytes = storedZip(content);
      files.addFile(partialPath, bytes);
      return Promise.resolve({ partialPath, entries: [], archiveSize: bytes.length });
    },
    readBack: () => Promise.resolve(),
  };
}

/** B1–B9 of a manual backup of `data` at `now`, over `files`. */
async function backUp(
  files: FakeFiles,
  now: number,
  { mode = 'normal', deviceId = DEVICE_ID, restoreNumber = { status: 'none' }, ...content }: Data,
  signal: CancelSignal = { aborted: false },
): Promise<BackupRun> {
  const reports: BackupReport[] = [];
  const outcome = await runManualBackup({
    lock: createDataLock(),
    heldStart: () => undefined,
    cleanup: { now: () => now, reportError: () => undefined, snapshotWritesSettled: () => true },
    files,
    steps: stepsWriting(files, now, content),
    now: () => now,
    fileName: ZIP,
    mode:
      mode === 'safe' ? { kind: 'safe' } : { kind: 'normal', recordLastBackupAt: () => undefined },
    readOrigin: () => ({
      deviceId: typeof deviceId === 'function' ? deviceId() : deviceId,
      restoreNumber,
    }),
    deviceBackup: {
      fileStat: fileStatOverKind(files.kind),
      exclusion: createFakeBackupExclusion(),
    },
    signal,
    report: (report) => reports.push(report),
  });
  if (outcome.status !== 'done') throw new Error('test: the backup did not start');
  return { outcome: outcome.value, reports };
}

/** The leftover cleanup of the next app start. */
function restart(files: FakeFiles): void {
  runLeftoverCleanup({
    files,
    now: () => 0,
    reportError: () => undefined,
    snapshotWritesSettled: () => true,
  });
}

const BOTH: Data = { files: [PHOTO_A, PHOTO_B] };
const WITHOUT_A: Data = { files: [PHOTO_B], missingFiles: [PHOTO_A] };
const WITHOUT_BOTH: Data = { missingFiles: [PHOTO_A, PHOTO_B] };

describe.each(['normal', 'safe'] as const)('manual backups in %s mode', (mode) => {
  // ADR-0054, addenda of #425 and #438: a power loss may have taken entries out of the database that
  // only the backups made without the sync hold.
  it('replaces nothing while the data is not fully synced, and never what was made then', async () => {
    const files = backupFiles();
    await backUp(files, 1000, { ...BOTH, mode });

    for (const now of [2000, 3000]) {
      const { outcome } = await backUp(files, now, { ...BOTH, mode, liveDataSynced: false });
      expect(outcome).toMatchObject({
        status: 'done',
        warnings: [{ step: 'sync-live-data', code: 'error' }],
      });
    }
    // The first has no `keep.mark`: only the sync that fails now keeps it.
    expect(backupsIn(files)).toEqual(['1000', '2000+keep', '3000']);

    const { outcome } = await backUp(files, 4000, { ...BOTH, mode });
    expect(outcome).toMatchObject({
      status: 'done',
      fromOtherData: [folderOf(2000), folderOf(3000)],
      warnings: [],
    });
    expect(backupsIn(files)).toEqual(['2000+keep', '3000+keep', '4000']);
    restart(files);
    await backUp(files, 5000, { ...BOTH, mode });
    // From then on the storage does not grow any more.
    expect(backupsIn(files)).toEqual(['2000+keep', '3000+keep', '5000']);
  });

  it.each([
    ['nothing', []],
    ['its origin marker', [unsyncedOriginOf(1000)]],
    ['its origin marker and its keep.mark', [unsyncedOriginOf(1000), keepMarkOf(1000)]],
  ])('keeps a backup made without the sync when a power loss takes %s', async (_case, lost) => {
    const files = backupFiles();
    await backUp(files, 1000, { ...BOTH, mode, liveDataSynced: false });
    await backUp(files, 2000, { ...BOTH, mode });
    for (const path of lost) files.removeFile(path);

    restart(files);
    await backUp(files, 3000, { mode });

    expect(backupsIn(files)).toEqual(['1000+keep', '3000']);
    expect(files.bytesOf(zipOf(1000))).toEqual(storedZip(BOTH));
  });

  it('keeps the backup of an app version before #438 once', async () => {
    const files = backupFiles();
    files.addFile(zipOf(1000), storedZip(BOTH));
    files.addFile(unsyncedOriginOf(1000));

    await backUp(files, 2000, { ...BOTH, mode });
    await backUp(files, 3000, { ...BOTH, mode });

    expect(backupsIn(files)).toEqual(['1000+keep', '3000']);
  });

  it('names and keeps a folder without a ZIP whose origin marker it cannot read', async () => {
    const files = backupFiles();
    files.addLink(`${folderOf(1000)}/normal-mode.mark`);
    files.addFile(originOf(1000));
    files.failOn('kind', originOf(1000));

    const { outcome } = await backUp(files, 2000, { ...BOTH, mode });

    expect(outcome).toMatchObject({
      status: 'done',
      fromOtherData: [],
      warnings: [notProtected(1000)],
    });
    expect(backupsIn(files)).toEqual(['1000', '2000']);
    expect(files.entries()).toContain(`backups/manual/1000/${SYNCED_ORIGIN}`);
  });

  it('leaves no folder behind when a backup without the sync fails later', async () => {
    const files = backupFiles();
    files.failOn('rename', `${zipOf(1000)}.partial`);

    const { outcome } = await backUp(files, 1000, { ...BOTH, mode, liveDataSynced: false });

    expect(outcome).toEqual(B8_FAILED);
    expect(backupsIn(files)).toEqual([]);
  });

  // The first backup comes from the same mode. In safe mode that is an unmarked one, which without
  // protection every later backup replaces.
  it('keeps the backup that holds a file missing now, then only that one', async () => {
    const files = backupFiles();
    await backUp(files, 1000, { ...BOTH, mode });

    const { outcome } = await backUp(files, 2000, { ...WITHOUT_A, mode });
    expect(outcome).toMatchObject({
      status: 'done',
      missingFiles: 1,
      protectedFolders: [folderOf(1000)],
      warnings: [],
    });
    expect(backupsIn(files)).toEqual(['1000+keep', '2000']);

    await backUp(files, 3000, { ...WITHOUT_A, mode });
    await backUp(files, 4000, { ...WITHOUT_A, mode });
    expect(backupsIn(files)).toEqual(['1000+keep', '4000']);
    expect(files.bytesOf(zipOf(1000))).toEqual(storedZip(BOTH));
  });

  it('replaces the previous backup when the missing file was added after it', async () => {
    const files = backupFiles();
    await backUp(files, 1000, { files: [PHOTO_B], mode });

    await backUp(files, 2000, { ...WITHOUT_A, mode });

    expect(backupsIn(files)).toEqual(['2000']);
  });

  it('keeps one more for a second lost file, and all of them after a complete backup', async () => {
    const files = backupFiles();
    await backUp(files, 1000, { ...BOTH, mode });
    await backUp(files, 2000, { ...WITHOUT_A, mode });
    await backUp(files, 3000, { ...WITHOUT_BOTH, mode });
    expect(backupsIn(files)).toEqual(['1000+keep', '2000+keep', '3000']);

    await backUp(files, 4000, { ...BOTH, mode });

    expect(backupsIn(files)).toEqual(['1000+keep', '2000+keep', '4000']);
  });

  it('works as before without a missing file: no manifest read, no keep.mark', async () => {
    const files = backupFiles();
    await backUp(files, 1000, { ...BOTH, mode });
    const open = jest.spyOn(files, 'openForReading');
    const mark = jest.spyOn(files, 'createEmptyFile');

    const { reports } = await backUp(files, 2000, { ...BOTH, mode });

    expect(backupsIn(files)).toEqual(['2000']);
    expect(open).not.toHaveBeenCalled();
    expect(mark.mock.calls.map(([path]) => path)).not.toContain(keepMarkOf(1000));
    expect(reports).toEqual([]);
  });
});

// ADR-0054, addendum point 5: a power loss can undo B8's rename, or the app can end before it.
describe('a manual backup whose rename did not last', () => {
  /** Puts the ZIP of the backup `takenAt` back under its name from before the rename. */
  const undoRename = (files: FakeFiles, takenAt: number): void =>
    files.rename(zipOf(takenAt), `${zipOf(takenAt)}.partial`);

  it('is still there after the next start, although the older one is gone', async () => {
    const files = backupFiles();
    await backUp(files, 1000, BOTH);
    await backUp(files, 2000, BOTH);
    undoRename(files, 2000);

    restart(files);

    expect(backupsIn(files)).toEqual(['2000']);
    expect(files.bytesOf(zipOf(2000))).toEqual(storedZip(BOTH));
  });

  it('is replaced by the next backup of the same data', async () => {
    const files = backupFiles();
    await backUp(files, 1000, BOTH);
    undoRename(files, 1000);

    await backUp(files, 2000, BOTH);

    expect(backupsIn(files)).toEqual(['2000']);
  });

  it('costs no older backup from normal mode in safe mode', async () => {
    const files = backupFiles();
    await backUp(files, 1000, BOTH);
    files.addFile(`${zipOf(2000)}.partial`, storedZip(BOTH));
    files.addFile(`${folderOf(2000)}/normal-mode.mark`);

    const { outcome } = await backUp(files, 3000, { ...BOTH, mode: 'safe' });

    expect(outcome.status).toBe('done');
    expect(files.bytesOf(zipOf(1000))).toEqual(storedZip(BOTH));
    expect(files.bytesOf(zipOf(2000))).toEqual(storedZip(BOTH));
  });

  it.each(['normal', 'safe'] as const)(
    'survives a backup in %s mode if it cannot get its final name',
    async (mode) => {
      const files = backupFiles();
      await backUp(files, 1000, BOTH);
      undoRename(files, 1000);
      files.failOn('rename', `${zipOf(1000)}.partial`);

      const { outcome } = await backUp(files, 2000, { ...BOTH, mode });

      expect(outcome).toMatchObject({ status: 'done', warnings: [] });
      expect(files.bytesOf(`${zipOf(1000)}.partial`)).toEqual(storedZip(BOTH));
      expect(files.bytesOf(zipOf(2000))).toEqual(storedZip(BOTH));
    },
  );
});

// ADR-0054: the app started empty although there was earlier data, so the database is another one.
describe.each(['normal', 'safe'] as const)('a backup of another database in %s mode', (mode) => {
  const OLD: Data = { ...BOTH, mode, deviceId: OTHER_DEVICE_ID };
  const NEW: Data = { mode };

  it('keeps the earlier backup and replaces only its own, also after the next start', async () => {
    const files = backupFiles();
    await backUp(files, 1000, OLD);
    const open = jest.spyOn(files, 'openForReading');

    for (const now of [2000, 3000]) {
      const { outcome, reports } = await backUp(files, now, NEW);
      expect(outcome).toMatchObject({
        status: 'done',
        missingFiles: 0,
        protectedFolders: [],
        fromOtherData: [folderOf(1000)],
        warnings: [],
      });
      expect(reports).toEqual([]);
      restart(files);
      expect(backupsIn(files)).toEqual(['1000+keep', String(now)]);
    }
    expect(files.bytesOf(zipOf(1000))).toEqual(storedZip(BOTH));
    expect(open).not.toHaveBeenCalled();
    // Files are missing too: both reasons name the backup.
    expect((await backUp(files, 4000, { ...WITHOUT_A, mode })).outcome).toMatchObject({
      protectedFolders: [folderOf(1000)],
      fromOtherData: [folderOf(1000)],
    });
  });

  it('keeps a backup without an origin marker, as older app versions wrote it, once', async () => {
    const files = backupFiles();
    await backUp(files, 1000, BOTH);
    files.removeFile(originOf(1000));

    await backUp(files, 2000, NEW);
    await backUp(files, 3000, NEW);

    expect(backupsIn(files)).toEqual(['1000+keep', '3000']);
  });

  it.each([
    ['is missing', null, []],
    [
      'cannot be read',
      () => {
        throw new Error('fake: read failed');
      },
      [{ name: 'Error', code: 'error', step: 'origin-mark' }],
    ],
  ] as const)(
    'keeps every earlier backup when the device_id %s',
    async (_case, deviceId, logged) => {
      const files = backupFiles();
      await backUp(files, 1000, { ...BOTH, mode });

      const { outcome, reports } = await backUp(files, 2000, { mode, deviceId });

      expect(outcome).toMatchObject({ status: 'done', fromOtherData: [folderOf(1000)] });
      expect(reports).toEqual(logged);
      expect(backupsIn(files)).toEqual(['1000+keep', '2000']);
      // Nothing shows where the second one comes from either, so the next backup keeps it.
      await backUp(files, 3000, NEW);
      expect(backupsIn(files)).toEqual(['1000+keep', '2000+keep', '3000']);
    },
  );

  it('ends done when its origin marker cannot be written, and is kept later', async () => {
    const files = backupFiles();
    const failing: FakeFiles = {
      ...files,
      createEmptyFile: (path) => {
        if (path === originOf(1000)) throw new Error('fake: storage full');
        files.createEmptyFile(path);
      },
    };

    const { outcome, reports } = await backUp(failing, 1000, NEW);
    await backUp(files, 2000, NEW);

    expect(outcome.status).toBe('done');
    expect(reports).toEqual([{ name: 'Error', code: 'error', step: 'origin-mark' }]);
    expect(backupsIn(files)).toEqual(['1000+keep', '2000']);
  });

  it('keeps a backup whose origin marker cannot be checked or whose ZIP cannot be read', async () => {
    for (const [operation, path] of [
      ['kind', originOf(1000)],
      ['readEnd', zipOf(1000)],
    ] as const) {
      const files = backupFiles();
      await backUp(files, 1000, operation === 'kind' ? NEW : OLD);
      files.failOn(operation, path);

      const { reports } = await backUp(files, 2000, NEW);

      expect(reports).toContainEqual({ name: 'Error', code: 'error', step: 'protect-backups' });
      expect(backupsIn(files)).toEqual(['1000+keep', '2000']);
    }
  });

  it('keeps no folder without a finished backup, but one that cannot be judged', async () => {
    const files = backupFiles();
    const newFolder = folderOf(9000);
    files.addFile(zipOf(1000), cutShortZip());
    files.addFile(`${folderOf(2000)}/${ZIP}.partial`);
    files.addDirectory(folderOf(3000));
    files.addLink(zipOf(4000));

    const plan = await planProtection({
      files,
      manualFolder: MANUAL,
      newFolder,
      missingFiles: [],
      origin: { markerFile: SYNCED_ORIGIN, mode },
      reportError: () => undefined,
    });

    const unjudged = [folderOf(4000)];
    expect(plan).toEqual({
      alreadyProtected: [],
      toProtect: unjudged,
      fromOtherData: unjudged,
      // Nothing in them may be restorable, so they go as before, without the current origin.
      replaceable: [1000, 2000, 3000].map((ms) => ({
        path: folderOf(ms),
        confirmed: false,
        mayHoldBackup: false,
      })),
      notProtected: [],
    });
  });

  it('ends done with a warning and keeps the earlier backup it cannot protect', async () => {
    const files = backupFiles();
    await backUp(files, 1000, OLD);
    const failing: FakeFiles = {
      ...files,
      createEmptyFile: (path) => {
        if (path === keepMarkOf(1000)) throw new Error('fake: storage full');
        files.createEmptyFile(path);
      },
    };

    for (const now of [2000, 3000, 4000]) {
      const { outcome, reports } = await backUp(failing, now, NEW);

      expect(outcome).toMatchObject({
        status: 'done',
        fromOtherData: [folderOf(1000)],
        warnings: [notProtected(1000)],
      });
      expect(reports).toEqual([{ name: 'Error', code: 'error', step: 'protect-backups' }]);
      restart(files);
      expect(backupsIn(files)).toEqual(['1000', String(now)]);
    }
    expect(files.bytesOf(zipOf(1000))).toEqual(storedZip(BOTH));
  });

  // One of the two is from the same database. Only a folder that cannot be checked stays for that.
  it.each([
    [1000, ['1000', '3000']],
    [2000, ['1000+keep', '2000', '3000']],
  ])('keeps folder %i when it cannot be checked, and handles the other', async (takenAt, left) => {
    const files = backupFiles();
    await backUp(files, 1000, OLD);
    await backUp(files, 2000, NEW);
    files.removeFile(keepMarkOf(1000));
    files.failOn('kind', folderOf(takenAt));

    const { outcome } = await backUp(files, 3000, NEW);

    expect(outcome).toMatchObject({ status: 'done', warnings: [notProtected(takenAt)] });
    expect(backupsIn(files)).toEqual(left);
  });

  it('keeps a backup of other data whose keep.mark cannot be checked', async () => {
    const files = backupFiles();
    await backUp(files, 1000, OLD);
    files.failOn('kind', keepMarkOf(1000));

    const { outcome } = await backUp(files, 2000, NEW);

    expect(outcome).toMatchObject({ status: 'done', warnings: [notProtected(1000)] });
    expect(backupsIn(files)).toEqual(['1000', '2000']);
    expect(files.bytesOf(zipOf(1000))).toEqual(storedZip(BOTH));
  });

  it('ends done when the keep.mark of its own earlier backup cannot be checked, and keeps it', async () => {
    const files = backupFiles();
    await backUp(files, 1000, NEW);
    files.failOn('kind', keepMarkOf(1000));

    const { outcome } = await backUp(files, 2000, NEW);

    expect(outcome).toMatchObject({
      status: 'done',
      fromOtherData: [],
      warnings: [notProtected(1000)],
    });
    // In doubt a folder counts as protected (ADR-0048 §2), so B8 does not delete it.
    expect(backupsIn(files)).toEqual(['1000', '2000']);
  });
});

// The addendum of #402 to ADR-0054, point 1: a restore keeps the `device_id` but writes its number.
describe.each(['normal', 'safe'] as const)('the number of a restore in %s mode', (mode) => {
  const NEVER_RESTORED: Data = { ...BOTH, mode };
  const FIRST_RESTORE: Data = { ...BOTH, mode, ...restoredBy(1_798_761_600_000) };
  const SECOND_RESTORE: Data = { ...BOTH, mode, ...restoredBy(1_798_761_600_001) };
  const markersOf = (files: FakeFiles, takenAt: number): string[] =>
    files.list(folderOf(takenAt)).filter((name) => name.startsWith('origin-'));

  it('is in the marker, in decimal, and only if the data was restored', async () => {
    const files = backupFiles();
    await backUp(files, 1000, NEVER_RESTORED);
    await backUp(files, 2000, FIRST_RESTORE);
    await backUp(files, 3000, { ...NEVER_RESTORED, ...restoredBy(8.64e15) });

    expect(markersOf(files, 1000)).toEqual([SYNCED_ORIGIN]);
    expect(markersOf(files, 2000)).toEqual([`origin-${DEVICE_ID}-1798761600000-synced.mark`]);
    expect(markersOf(files, 3000)).toEqual([`origin-${DEVICE_ID}-8640000000000000-synced.mark`]);
  });

  it('keeps the backup from before the restore and replaces the ones made after it', async () => {
    const files = backupFiles();
    await backUp(files, 1000, NEVER_RESTORED);

    for (const now of [2000, 3000]) {
      const { outcome } = await backUp(files, now, FIRST_RESTORE);
      expect(outcome).toMatchObject({ status: 'done', fromOtherData: [folderOf(1000)] });
      restart(files);
      expect(backupsIn(files)).toEqual(['1000+keep', String(now)]);
    }
    expect(files.bytesOf(zipOf(1000))).toEqual(storedZip(BOTH));
  });

  it.each([
    ['the only restore', NEVER_RESTORED],
    ['the second of two restores', FIRST_RESTORE],
  ])('keeps the backup with the newer entries when %s is undone', async (_case, before) => {
    const files = backupFiles();
    await backUp(files, 1000, SECOND_RESTORE);

    await backUp(files, 2000, before);
    await backUp(files, 3000, before);

    expect(backupsIn(files)).toEqual(['1000+keep', '3000']);
  });

  // Point 2: without `fsync` a power loss can take a mark that was written before the rename.
  it.each([
    ['its keep.mark', [keepMarkOf(1000)]],
    ['its keep.mark and its origin marker', [keepMarkOf(1000), originOf(1000)]],
  ])('keeps the backup from before the restore when a power loss takes %s', async (_case, lost) => {
    const files = backupFiles();
    await backUp(files, 1000, NEVER_RESTORED);
    await backUp(files, 2000, FIRST_RESTORE);
    for (const path of lost) files.removeFile(path);

    restart(files);
    expect(backupsIn(files)).toEqual(['1000', '2000']);
    await backUp(files, 3000, FIRST_RESTORE);

    // The next backup finds that it was made from other data, and marks it again.
    expect(backupsIn(files)).toEqual(['1000+keep', '3000']);
    expect(files.bytesOf(zipOf(1000))).toEqual(storedZip(BOTH));
  });

  it('keeps every earlier backup and writes no marker when the number is invalid', async () => {
    const files = backupFiles();
    await backUp(files, 1000, NEVER_RESTORED);
    await backUp(files, 2000, FIRST_RESTORE);

    const { outcome } = await backUp(files, 3000, {
      ...NEVER_RESTORED,
      restoreNumber: { status: 'invalid' },
    });

    expect(outcome).toMatchObject({
      status: 'done',
      fromOtherData: [folderOf(1000), folderOf(2000)],
    });
    expect(markersOf(files, 3000)).toEqual([]);
    expect(backupsIn(files)).toEqual(['1000+keep', '2000+keep', '3000']);
    // Nothing shows where the third one comes from either, so the next backup keeps it.
    await backUp(files, 4000, NEVER_RESTORED);
    expect(backupsIn(files)).toEqual(['1000+keep', '2000+keep', '3000+keep', '4000']);
  });

  it('leaves no folder behind after a cancel', async () => {
    const files = backupFiles();
    const signal = { aborted: false };
    const cancelling: FakeFiles = {
      ...files,
      createEmptyFile: (path) => {
        files.createEmptyFile(path);
        if (path.includes('/origin-')) signal.aborted = true;
      },
    };

    const { outcome } = await backUp(cancelling, 1000, FIRST_RESTORE, signal);

    expect(outcome).toEqual({ status: 'cancelled' });
    expect(backupsIn(files)).toEqual([]);
  });
});

describe('a manual backup that misses files', () => {
  it('keeps two when a normal-mode and a safe-mode backup both hold the file', async () => {
    const files = backupFiles();
    await backUp(files, 1000, BOTH);
    await backUp(files, 2000, { ...BOTH, mode: 'safe' });

    await backUp(files, 3000, { ...WITHOUT_A, mode: 'safe' });
    await backUp(files, 4000, { ...WITHOUT_A, mode: 'safe' });

    expect(backupsIn(files)).toEqual(['1000+keep', '2000+keep', '4000']);
  });

  it('does not grow in safe mode with a database newer than the app, whatever its versions', async () => {
    const files = backupFiles();
    const at = (schemaVersion: number, data: Data): Data => ({
      ...data,
      mode: 'safe',
      schemaVersion,
    });
    await backUp(files, 1000, at(NEWER_SCHEMA, BOTH));

    await backUp(files, 2000, at(NEWER_SCHEMA + 1, WITHOUT_A));
    await backUp(files, 3000, at(NEWER_SCHEMA + 2, WITHOUT_A));
    await backUp(files, 4000, at(NEWER_SCHEMA + 2, WITHOUT_A));

    expect(backupsIn(files)).toEqual(['1000+keep', '4000']);
  });

  // The restore flow itself is not built yet: R8 is real, and the restored data is what the next
  // backup reads.
  it('keeps every backup from before after an older one was restored and backed up', async () => {
    const files = backupFiles();
    await backUp(files, 1000, { files: [PHOTO_B] });
    await backUp(files, 2000, { ...BOTH, mode: 'safe' });

    const safety = await runSafetyBackup({
      files,
      source: { kind: 'handle', steps: stepsWriting(files, 3000, WITHOUT_A) },
      deviceBackup: {
        fileStat: fileStatOverKind(files.kind),
        exclusion: createFakeBackupExclusion(),
      },
      signal: { aborted: false },
      report: () => undefined,
    });
    expect(safety).toMatchObject({ status: 'done', protectedFolders: [folderOf(2000)] });

    // The backup of 1000 never knew photo A, so nothing is missing any more. It stays all the same:
    // it was made before the restore, so from other data (addendum to ADR-0054, point 1).
    await backUp(files, 4000, { files: [PHOTO_B], ...restoredBy(3500) });

    expect(backupsIn(files)).toEqual(['1000+keep', '2000+keep', '4000']);
    expect(files.bytesOf(zipOf(2000))).toEqual(storedZip(BOTH));
  });

  // The folder fallback (ADR-0048 §1): no safety backup, so the missing files are unknown.
  describe.each([
    ['passed', restoredBy(3500), ['1000+keep', '2000+keep', '4000']],
    // The origin is the same as before, so only the marks keep the earlier ones.
    ['was undone', {}, ['1000+keep', '2000+keep', '4000']],
  ] as const)('after a restore without a safety backup that %s', (_end, origin, expected) => {
    it('keeps every backup from before, although nothing is missing', async () => {
      const files = backupFiles();
      await backUp(files, 1000, { files: [PHOTO_B] });
      await backUp(files, 2000, { ...BOTH, mode: 'safe' });

      expect(await protectWithoutSafetyBackup({ files, report: () => undefined })).toEqual({
        protectedFolders: [folderOf(1000), folderOf(2000)],
        warnings: [],
      });
      await backUp(files, 4000, { files: [PHOTO_B], ...origin });

      expect(backupsIn(files)).toEqual(expected);
      expect(files.bytesOf(zipOf(2000))).toEqual(storedZip(BOTH));
    });
  });

  it('keeps the backup that could not be protected before a passed restore', async () => {
    const files = backupFiles();
    await backUp(files, 1000, BOTH);
    const reports: BackupReport[] = [];
    const failing: FakeFiles = {
      ...files,
      createEmptyFile: () => {
        throw new Error('fake: storage full');
      },
    };

    const report = (entry: BackupReport): void => void reports.push(entry);
    expect(await protectWithoutSafetyBackup({ files: failing, report })).toEqual({
      protectedFolders: [],
      warnings: [notProtected(1000)],
    });
    expect(reports).toEqual([{ name: 'Error', code: 'error', step: 'protect-backups' }]);
    await backUp(files, 4000, { ...BOTH, ...restoredBy(3500) });

    expect(backupsIn(files)).toEqual(['1000+keep', '4000']);
  });

  // ADR-0054, addendum point 3: the judgement after the rename only takes folders off the list.
  it('keeps a folder it cannot judge before the rename but can after it', async () => {
    const files = backupFiles();
    await backUp(files, 1000, { ...BOTH, mode: 'safe' });
    let renamed = false;
    const recovering: FakeFiles = {
      ...files,
      kind: (path) => {
        if (!renamed && path === `${folderOf(1000)}/normal-mode.mark`) {
          throw new Error('fake: kind failed');
        }
        return files.kind(path);
      },
      rename: (from, to) => {
        files.rename(from, to);
        renamed = true;
      },
    };

    const { outcome } = await backUp(recovering, 2000, { ...BOTH, mode: 'safe' });

    expect(outcome).toMatchObject({ status: 'done', warnings: [] });
    expect(backupsIn(files)).toEqual(['1000', '2000']);
    // The next backup can judge it from the start, so it replaces both.
    await backUp(files, 3000, { ...BOTH, mode: 'safe' });
    expect(backupsIn(files)).toEqual(['3000']);
  });

  it('writes no mark when the user cancelled while the manifests were read', async () => {
    const files = backupFiles();
    await backUp(files, 1000, BOTH);
    const signal = { aborted: false };
    const cancelling: FakeFiles = {
      ...files,
      openForReading: (path) => {
        signal.aborted = true;
        return files.openForReading(path);
      },
    };

    const { outcome } = await backUp(cancelling, 2000, WITHOUT_A, signal);

    expect(outcome).toEqual({ status: 'cancelled' });
    expect(backupsIn(files)).toEqual(['1000']);
  });

  /** What fails, how, and the `<ms>` the failure names. */
  const failures: [string, (files: FakeFiles) => FakeFiles, number][] = [
    [
      'writing keep.mark fails, as with full storage',
      (files) => ({
        ...files,
        createEmptyFile: (path) => {
          if (path.endsWith('/keep.mark')) throw new Error('fake: storage full');
          files.createEmptyFile(path);
        },
      }),
      1000,
    ],
    [
      'keep.mark is not there after writing it',
      (files) => ({
        ...files,
        createEmptyFile: (path) => {
          if (!path.endsWith('/keep.mark')) files.createEmptyFile(path);
        },
      }),
      1000,
    ],
    [
      'keep.mark cannot be checked',
      (files) => {
        files.failOn('kind', keepMarkOf(1000));
        return files;
      },
      1000,
    ],
    [
      'a <ms> entry cannot be read',
      (files) => {
        files.addDirectory(folderOf(500));
        files.failOn('kind', folderOf(500));
        return files;
      },
      500,
    ],
    [
      'a folder cannot be listed',
      (files) => {
        files.failOn('list', folderOf(1000));
        return files;
      },
      1000,
    ],
  ];

  // ADR-0054, addendum point 4. The backup of 1500 can be replaced, and the one of 1000 holds photo A.
  it.each(failures)(
    'ends done with a warning, keeps the backup and replaces the other, when %s',
    async (_name, fail, takenAt) => {
      const files = backupFiles();
      await backUp(files, 1000, BOTH);
      files.addFile(zipOf(1500), storedZip({ files: [PHOTO_B] }));
      files.addFile(originOf(1500));
      const failing = fail(files);
      const before = backupsIn(files).filter((name) => name !== '1500');

      for (const now of [2000, 3000, 4000]) {
        const { outcome, reports } = await backUp(failing, now, WITHOUT_A);

        const protectedFolders = takenAt === 1000 ? [] : [folderOf(1000)];
        const warnings = [notProtected(takenAt)];
        expect(outcome).toMatchObject({ status: 'done', protectedFolders, warnings });
        expect(reports).toContainEqual(expect.objectContaining({ step: 'protect-backups' }));
        // The number of folders does not grow.
        const left = backupsIn(files).map((name) => name.replace('+keep', ''));
        expect(left.sort()).toEqual([...before, String(now)].sort());
      }
      expect(files.bytesOf(zipOf(1000))).toEqual(storedZip(BOTH));
    },
  );

  it('keeps every earlier backup when the folder of all backups cannot be listed', async () => {
    const files = backupFiles();
    await backUp(files, 1000, BOTH);
    files.failOn('list', MANUAL);

    for (const now of [2000, 3000]) {
      const { outcome } = await backUp(files, now, now === 2000 ? WITHOUT_A : BOTH);
      expect(outcome).toMatchObject({
        status: 'done',
        protectedFolders: [],
        fromOtherData: [],
        // B8 cannot list it either, so it deletes nothing.
        warnings: [notProtected(null), { step: 'previous-backup', code: 'error' }],
      });
    }
    expect(backupsIn(files)).toEqual(['1000', '2000', '3000']);
    expect(files.bytesOf(zipOf(1000))).toEqual(storedZip(BOTH));
  });

  it('protects the backup once its folder can be read again', async () => {
    const files = backupFiles();
    await backUp(files, 1000, BOTH);
    let broken = true;
    const recovering: FakeFiles = {
      ...files,
      list: (path) => {
        if (broken && path === folderOf(1000)) throw new Error('fake: list failed');
        return files.list(path);
      },
    };
    const first = await backUp(recovering, 2000, WITHOUT_A);
    expect(first.outcome).toMatchObject({ status: 'done', warnings: [notProtected(1000)] });

    broken = false;
    const second = await backUp(recovering, 3000, WITHOUT_A);

    expect(second.outcome).toMatchObject({
      status: 'done',
      protectedFolders: [folderOf(1000)],
      warnings: [],
    });
    expect(backupsIn(files)).toEqual(['1000+keep', '3000']);
  });

  // The plan saw no ZIP in it, so it compared none with the missing files (review of #433).
  it('keeps a folder whose ZIP only the listing after the rename shows', async () => {
    const files = backupFiles();
    await backUp(files, 1000, BOTH);
    files.failOn('kind', `${folderOf(1000)}/normal-mode.mark`);
    let renamed = false;
    const hiding: FakeFiles = {
      ...files,
      list: (path) => {
        const names = files.list(path);
        return path === folderOf(1000) && !renamed ? names.filter((name) => name !== ZIP) : names;
      },
      rename: (from, to) => {
        files.rename(from, to);
        renamed = true;
      },
    };

    const { outcome } = await backUp(hiding, 2000, WITHOUT_A);

    expect(outcome.status).toBe('done');
    expect(files.bytesOf(zipOf(1000))).toEqual(storedZip(BOTH));
  });

  it('keeps the mark when the rename then fails', async () => {
    const files = backupFiles();
    await backUp(files, 1000, BOTH);
    files.failOn('rename', `${zipOf(2000)}.partial`);

    expect((await backUp(files, 2000, WITHOUT_A)).outcome).toEqual(B8_FAILED);
    expect(backupsIn(files)).toEqual(['1000+keep']);
  });

  it('keeps the folder when its new keep.mark is gone before B8 judges again', async () => {
    const files = backupFiles();
    await backUp(files, 1000, BOTH);
    const losing: FakeFiles = {
      ...files,
      rename: (from, to) => {
        files.rename(from, to);
        files.removeFile(keepMarkOf(1000));
      },
    };

    await backUp(losing, 2000, WITHOUT_A);

    expect(backupsIn(files)).toEqual(['1000', '2000']);
  });

  /** Thrown to stop a run where the app would crash; nothing after it touches the files. */
  function crashingFiles(files: FakeFiles, after: (path: string) => boolean): FakeFiles {
    let crashed = false;
    const alive = (): void => {
      if (crashed) throw new Error('test: crashed');
    };
    return {
      ...files,
      kind: (path) => {
        alive();
        return files.kind(path);
      },
      readEnd: (path, maxLength) => {
        alive();
        return files.readEnd(path, maxLength);
      },
      createEmptyFile: (path) => {
        alive();
        files.createEmptyFile(path);
        crashed = after(path);
      },
      rename: (from, to) => {
        alive();
        files.rename(from, to);
        crashed = after(to);
      },
    };
  }

  // The new ZIP is finished in each case, so the restart gives it its final name (ADR-0054, addendum
  // point 5).
  it.each([
    ['the first keep.mark', keepMarkOf(1000), ['1000+keep', '2000', '3000']],
    ['the second keep.mark', keepMarkOf(2000), ['1000+keep', '2000+keep', '3000']],
    ['the rename', zipOf(3000), ['1000+keep', '2000+keep', '3000']],
  ])('loses no backup when the app crashes after %s', async (_name, last, expected) => {
    const files = backupFiles();
    await backUp(files, 1000, BOTH);
    await backUp(files, 2000, { ...BOTH, mode: 'safe' });

    await backUp(
      crashingFiles(files, (path) => path === last),
      3000,
      WITHOUT_A,
    );
    restart(files);

    expect(backupsIn(files)).toEqual(expected);
    for (const takenAt of [1000, 2000]) {
      expect(files.bytesOf(zipOf(takenAt))).toEqual(storedZip(BOTH));
    }
  });
});
