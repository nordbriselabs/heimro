import { describe, expect, it } from '@jest/globals';

import type { BackupReport } from '../../../services/backup/backup-service';
import {
  encodeRestoreMarker,
  readRestoreMarker,
  type RestoreMarkerReading,
} from '../../../services/backup/restore-marker';
import {
  recoverInterruptedRestore,
  type RestoreRecoveryOutcome,
  type RestoreRecoveryRow,
} from '../../../services/backup/restore-recovery';
import {
  RestoredConnectionNotClosedError,
  swapRestoredData,
} from '../../../services/backup/restore-swap';
import type { FakeFileStat } from '../../../test-support/fake-file-stat';
import {
  CHECK_STARTED,
  cleanUpAfterStart,
  createFakeDatabase,
  createFakeSwapFiles,
  CREATED_AT,
  DAMAGED,
  DATA,
  dataSetAt,
  DISCARD,
  doc,
  DOCUMENT,
  FAILED,
  InjectedFailure,
  MARKER,
  markerFor,
  PENDING,
  PENDING_ZIP_SIZE,
  PREVIOUS,
  real,
  ROLLBACK,
  SAFETY,
  SAFETY_ZIP_SIZE,
  setUpRestore,
  sizeOf,
  STAGING,
  startUpRow,
  type FakeConnection,
  type FakeDatabaseBehaviour,
  type FakeSwapFiles,
  type Mutation,
  type Setup,
} from '../../../test-support/fake-restore-swap';

const NOW = 1_798_999_999_999;
const DAMAGED_NOW = doc(`data.damaged-${NOW}`);

const ascii = (text: string): Uint8Array => Uint8Array.from(text, (char) => char.charCodeAt(0));

/** A marker of version 1 whose `created_at` is `value`, written as it stands. */
const markerWithCreatedAt = (value: string): Uint8Array =>
  ascii(`{"marker_version":1,"created_at":${value},"safety":"zip","files":[],"missing_files":[]}`);

/** One device: its files survive a restart, its database connections do not. */
interface Device {
  readonly files: FakeSwapFiles;
  readonly stat: FakeFileStat;
  readonly reports: BackupReport[];
  /** What `restore.json` holds. */
  markerBytes: Uint8Array;
  /** How often `restore.json` was opened. */
  markerReads: number;
  /** Runs the swap of a running app, with a crash after `crashAt` renames, creates and deletes. */
  swap(crashAt?: number, behaviour?: FakeDatabaseBehaviour): Promise<void>;
  /** Restarts the app and runs recovery, with a crash after `crashAt` of them. */
  recover(
    crashAt?: number,
    behaviour?: FakeDatabaseBehaviour,
  ): Promise<RestoreRecoveryOutcome<FakeConnection>>;
  /** The changing calls and database calls since the last restart. */
  log(): string[];
}

function createDevice(setup: Setup = {}): Device {
  const files = createFakeSwapFiles();
  const marker = setUpRestore(files, setup);
  const reports: BackupReport[] = [];
  const report = (entry: BackupReport): void => {
    reports.push(entry);
  };
  const restart = (crashAt: number): void => {
    files.log.length = 0;
    files.crashAfter(crashAt);
  };
  const device: Device = {
    files,
    stat: files.fileStat,
    reports,
    markerBytes: encodeRestoreMarker(marker),
    markerReads: 0,
    swap: async (crashAt = Number.POSITIVE_INFINITY, behaviour = {}) => {
      restart(crashAt);
      const database = createFakeDatabase(files.log, behaviour);
      await swapRestoredData({ files, database, marker, source: 'other', report });
    },
    recover: (crashAt = Number.POSITIVE_INFINITY, behaviour = {}) => {
      restart(crashAt);
      return recoverInterruptedRestore({
        files,
        database: createFakeDatabase(files.log, behaviour),
        readMarker: () => readMarkerOf(device),
        now: () => NOW,
        report,
      });
    },
    log: () => [...files.log],
  };
  return device;
}

/** The app's own marker reader over the device's bytes. */
function readMarkerOf(device: Device): Promise<RestoreMarkerReading> {
  const unused = (): never => {
    throw new Error('recovery only reads the marker');
  };
  return readRestoreMarker({
    documentDirectory: DOCUMENT,
    fileStat: device.stat,
    createNew: unused,
    rename: unused,
    removeFile: unused,
    openForReading: () => {
      device.markerReads += 1;
      const bytes = device.markerBytes;
      const handle = {
        offset: 0 as number | null,
        size: bytes.length,
        readBytes: async (length: number) => {
          const start = handle.offset ?? 0;
          const chunk = bytes.slice(start, start + length);
          handle.offset = start + chunk.length;
          return chunk;
        },
        close: () => undefined,
      };
      return handle;
    },
  });
}

/** The next normal start's leftover cleanup. */
function runNormalStartCleanup({ files }: Device): void {
  files.crashAfter(Number.POSITIVE_INFINITY);
  cleanUpAfterStart(files, NOW);
}

/** Which data set every folder holds, and which files of a restore exist. */
function snapshotOf(stat: FakeFileStat): Record<string, string | number | null> {
  const folders = [DATA, PREVIOUS, STAGING, FAILED, DISCARD, DAMAGED, DAMAGED_NOW];
  const files = [MARKER, ROLLBACK, CHECK_STARTED, PENDING, SAFETY];
  return Object.fromEntries([
    ...folders.map((path) => [path, dataSetAt(stat, path)] as const),
    ...files.map((path) => [path, sizeOf(stat, path)] as const),
  ]);
}

/** Moves the device into `row`, as a crash of the swap leaves it. */
async function deviceIn(row: RestoreRecoveryRow, setup: Setup = {}): Promise<Device> {
  const device = createDevice(setup);
  const failed: FakeDatabaseBehaviour = { quickCheck: false };
  const crashes: Record<RestoreRecoveryRow, readonly [number, FakeDatabaseBehaviour]> = {
    R11: [0, {}],
    'R11-second': [1, {}],
    // Before `restore-check.started` is created, so the check runs at the start.
    R12: [2, {}],
    'finish-pass': [4, {}],
    // No crash of the swap leaves it, only one of the undo; made from R11 below.
    'undo-staging': [0, {}],
    'rollback-first': [4, failed],
    'rollback-second': [5, failed],
    'rollback-finish': [6, failed],
  };
  await device.swap(...crashes[row]);
  if (row === 'undo-staging') device.stat.move(real(MARKER), real(ROLLBACK));
  expect(startUpRow(device.stat)).toBe(row);
  device.reports.length = 0;
  return device;
}

/** Nothing of a restore is left but data sets kept on purpose. */
function expectNoMarkers(stat: FakeFileStat): void {
  for (const gone of [MARKER, ROLLBACK, CHECK_STARTED, PREVIOUS, FAILED]) {
    expect([gone, stat.lstat(gone)]).toEqual([gone, null]);
  }
  expect(startUpRow(stat)).toBe('normal');
}

const MUTATION = /^(rename|createEmptyFile|removeFile|removeDirectory) /;
/** The rows in which a start goes on with the swap. */
const SWAP_ROWS = ['R11-second', 'R12'] as const;
const ALL_ROWS: readonly RestoreRecoveryRow[] = [
  'R11',
  ...SWAP_ROWS,
  'finish-pass',
  'undo-staging',
  'rollback-first',
  'rollback-second',
  'rollback-finish',
];

/** Every step of the undo at a start, from the R11 row with a `pending.zip` on. */
const UNDO_STEPS = [
  'rename restore.json restore-rollback.json',
  `rename restore-staging data.damaged-${NOW}`,
  'removeFile backups/safety/pending.zip',
  'removeFile restore-rollback.json',
];

describe('recoverInterruptedRestore – the rows of ADR-0012 §5', () => {
  const swapSteps = {
    'R11-second': ['rename restore-staging data'],
    R12: [],
  };

  it.each(SWAP_ROWS)('%s: goes on with the restore and hands over its connection', async (row) => {
    const device = await deviceIn(row);

    expect(await device.recover()).toEqual({ status: 'restored', connection: { id: 1 } });
    expect(device.log()).toEqual([
      ...swapSteps[row],
      'createEmptyFile restore-check.started',
      'open',
      'quick-check 1',
      'rename data.previous data.discard',
      'removeFile backups/safety/safety.zip',
      'rename backups/safety/pending.zip backups/safety/safety.zip',
      'removeFile restore.json',
      'removeFile restore-check.started',
    ]);
    expect(dataSetAt(device.stat, DATA)).toBe('restored');
    expect(dataSetAt(device.stat, DISCARD)).toBe('old');
    expectNoMarkers(device.stat);
    expect(device.reports).toEqual([]);
  });

  it.each(SWAP_ROWS)('%s: rolls back if the check fails', async (row) => {
    const device = await deviceIn(row);

    expect(await device.recover(undefined, { quickCheck: false })).toEqual({ status: 'undone' });
    expect(dataSetAt(device.stat, DATA)).toBe('old');
    expect(sizeOf(device.stat, SAFETY)).toBe(SAFETY_ZIP_SIZE);
    expectNoMarkers(device.stat);
    expect(device.log().filter((entry) => entry.startsWith('close'))).toEqual(['close 1']);
  });

  it('finish-pass: finishes P2 and P3 without opening the database', async () => {
    const device = await deviceIn('finish-pass');

    expect(await device.recover()).toEqual({ status: 'restored', connection: null });
    expect(device.log()).toEqual([
      'removeFile backups/safety/safety.zip',
      'rename backups/safety/pending.zip backups/safety/safety.zip',
      'removeFile restore.json',
      'removeFile restore-check.started',
    ]);
    expect(dataSetAt(device.stat, DATA)).toBe('restored');
    expectNoMarkers(device.stat);
  });

  const cleanup = [
    'removeDirectory data.failed',
    'removeFile backups/safety/pending.zip',
    'removeFile restore-check.started',
    'removeFile restore-rollback.json',
  ];
  it.each([
    {
      row: 'rollback-first' as const,
      steps: ['rename data data.failed', 'rename data.previous data', ...cleanup],
    },
    { row: 'rollback-second' as const, steps: ['rename data.previous data', ...cleanup] },
    { row: 'rollback-finish' as const, steps: cleanup },
  ])('$row: finishes the rollback and never reads the marker', async ({ row, steps }) => {
    const device = await deviceIn(row);

    expect(await device.recover()).toEqual({ status: 'undone' });
    expect(device.log()).toEqual(steps);
    expect(device.markerReads).toBe(0);
    expect(dataSetAt(device.stat, DATA)).toBe('old');
    expect(sizeOf(device.stat, SAFETY)).toBe(SAFETY_ZIP_SIZE);
    expectNoMarkers(device.stat);
  });

  it('rollback-finish: goes on after data.failed/ was only partly deleted', async () => {
    const device = await deviceIn('rollback-finish');
    device.stat.remove(real(`${FAILED}/home.db`));

    expect(await device.recover()).toEqual({ status: 'undone' });
    expect(dataSetAt(device.stat, DATA)).toBe('old');
    expectNoMarkers(device.stat);
  });

  it('rolls back after a crash during the check instead of checking again', async () => {
    const device = createDevice();
    await device.swap(3);
    expect(device.stat.lstat(CHECK_STARTED)).not.toBeNull();

    expect(await device.recover()).toEqual({ status: 'undone' });
    expect(device.log()).not.toContain('open');
    expect(dataSetAt(device.stat, DATA)).toBe('old');
    expectNoMarkers(device.stat);
  });

  it('is not needed on a normal start with leftovers, and touches nothing', async () => {
    const device = createDevice();
    device.stat.remove(real(MARKER));
    device.stat.addDirectory(real(DISCARD));
    const before = snapshotOf(device.stat);

    expect(await device.recover()).toEqual({ status: 'not-needed' });
    expect(device.log()).toEqual([]);
    expect(snapshotOf(device.stat)).toEqual(before);
    expect(device.markerReads).toBe(0);
  });

  it('is not needed on a first start', async () => {
    const device = createDevice();
    for (const path of [MARKER, DATA, STAGING]) device.stat.remove(real(path));

    expect(await device.recover()).toEqual({ status: 'not-needed' });
    expect(device.stat.lstat(DATA)).toBeNull();
  });
});

describe('recoverInterruptedRestore – unreadable restore.json', () => {
  const unreadable = [
    ['empty', new Uint8Array()],
    ['cut short', encodeRestoreMarker(markerFor('zip')).slice(0, 40)],
    ['a negative created_at', markerWithCreatedAt('-1')],
    ['a fractional created_at', markerWithCreatedAt('1.5')],
    ['created_at above the bound', markerWithCreatedAt('8640000000000001')],
    ['created_at above the safe integers', markerWithCreatedAt('9007199254740993')],
  ] as const;

  it.each(unreadable)('R11, %s: undoes and sets the staging aside', async (_name, bytes) => {
    const device = await deviceIn('R11');
    device.markerBytes = bytes;

    expect(await device.recover()).toEqual({ status: 'undone' });
    expect(device.log()).toEqual(UNDO_STEPS);
    expect(dataSetAt(device.stat, DATA)).toBe('old');
    runNormalStartCleanup(device);
    expect(dataSetAt(device.stat, DAMAGED_NOW)).toBe('restored');
    expect(device.stat.lstat(STAGING)).toBeNull();
    expect(device.stat.lstat(PENDING)).toBeNull();
    expect(dataSetAt(device.stat, DATA)).toBe('old');
  });

  it('R11-second: renames data.previous/ back, then undoes as in R11', async () => {
    const device = await deviceIn('R11-second');
    device.markerBytes = new Uint8Array();

    expect(await device.recover()).toEqual({ status: 'undone' });
    expect(device.log()).toEqual(['rename data.previous data', ...UNDO_STEPS]);
    expect(dataSetAt(device.stat, DATA)).toBe('old');
    expectNoMarkers(device.stat);
  });

  it('R12: rolls back without opening the database', async () => {
    const device = await deviceIn('R12');
    device.markerBytes = new Uint8Array();

    expect(await device.recover()).toEqual({ status: 'undone' });
    expect(device.log()[0]).toBe('rename restore.json restore-rollback.json');
    expect(device.log()).not.toContain('open');
    expect(dataSetAt(device.stat, DATA)).toBe('old');
    expectNoMarkers(device.stat);
  });

  it.each(unreadable)(
    'finish-pass without pending.zip, %s: names the old data by the current time',
    async (_name, bytes) => {
      const device = await deviceIn('finish-pass', { pending: false });
      device.markerBytes = bytes;

      expect(await device.recover()).toEqual({ status: 'restored', connection: null });
      expect(dataSetAt(device.stat, DAMAGED_NOW)).toBe('old');
      expect(device.stat.lstat(DISCARD)).toBeNull();
      expectNoMarkers(device.stat);
    },
  );

  // Until #411: otherwise the cleanup that follows would delete the only backup of the old data.
  it('finish-pass: still makes pending.zip the safety backup', async () => {
    const device = await deviceIn('finish-pass');
    device.markerBytes = new Uint8Array();

    expect(await device.recover()).toEqual({ status: 'restored', connection: null });
    runNormalStartCleanup(device);
    expect(sizeOf(device.stat, SAFETY)).toBe(PENDING_ZIP_SIZE);
    expect(dataSetAt(device.stat, DATA)).toBe('restored');
  });

  it('R12: still deletes pending.zip with the rollback', async () => {
    const device = await deviceIn('R12');
    device.markerBytes = new Uint8Array();

    expect(await device.recover()).toEqual({ status: 'undone' });
    expect(device.stat.lstat(PENDING)).toBeNull();
    expect(sizeOf(device.stat, SAFETY)).toBe(SAFETY_ZIP_SIZE);
  });

  it('finish-pass without pending.zip and data.discard/: only P3', async () => {
    const device = await deviceIn('finish-pass', { pending: false });
    device.stat.remove(real(DISCARD));
    device.markerBytes = new Uint8Array();

    expect(await device.recover()).toEqual({ status: 'restored', connection: null });
    expect(device.log()).toEqual(['removeFile restore.json', 'removeFile restore-check.started']);
    expect(sizeOf(device.stat, SAFETY)).toBe(SAFETY_ZIP_SIZE);
  });

  it('reads the highest created_at', async () => {
    const device = await deviceIn('finish-pass', { pending: false });
    device.markerBytes = markerWithCreatedAt('8640000000000000');

    expect((await device.recover()).status).toBe('restored');
    expect(dataSetAt(device.stat, doc('data.damaged-8640000000000000'))).toBe('old');
  });
});

describe('recoverInterruptedRestore – safety backup missing (ADR-0029 §8)', () => {
  it.each([
    { name: 'an older intact safety.zip', earlierSafety: true },
    { name: 'no safety.zip', earlierSafety: false },
  ])('finish-pass with $name: a following normal start deletes nothing', async (setup) => {
    const device = await deviceIn('finish-pass', { ...setup, pending: false });

    expect(await device.recover()).toEqual({ status: 'restored', connection: null });
    const after = snapshotOf(device.stat);
    expect(after).toMatchObject({
      [DATA]: 'restored',
      [DAMAGED]: 'old',
      [DISCARD]: 'missing',
      [SAFETY]: setup.earlierSafety ? SAFETY_ZIP_SIZE : null,
      [MARKER]: null,
    });
    runNormalStartCleanup(device);
    expect(snapshotOf(device.stat)).toEqual(after);
  });

  it.each(SWAP_ROWS)('%s, pass: keeps the old data as data.damaged-<created_at>/', async (row) => {
    const device = await deviceIn(row, { pending: false });

    expect((await device.recover()).status).toBe('restored');
    runNormalStartCleanup(device);
    expect(dataSetAt(device.stat, DATA)).toBe('restored');
    expect(dataSetAt(device.stat, DAMAGED)).toBe('old');
    expect(sizeOf(device.stat, SAFETY)).toBe(SAFETY_ZIP_SIZE);
  });

  it.each(SWAP_ROWS)('%s, failed check: the old data is back in data/', async (row) => {
    const device = await deviceIn(row, { pending: false });

    expect((await device.recover(undefined, { quickCheck: false })).status).toBe('undone');
    expect(dataSetAt(device.stat, DATA)).toBe('old');
    expect(device.stat.lstat(DAMAGED)).toBeNull();
  });

  it.each([
    { name: 'passes', behaviour: {}, safety: PENDING_ZIP_SIZE },
    { name: 'fails', behaviour: { quickCheck: false }, safety: SAFETY_ZIP_SIZE },
  ])(
    'R12 with the folder fallback: a start still decides by the pending.zip it finds if the check $name',
    async ({ behaviour, safety }) => {
      const device = await deviceIn('R12', { safety: 'folder', pending: true });

      await device.recover(undefined, behaviour);

      expect(device.stat.lstat(PENDING)).toBeNull();
      expect(sizeOf(device.stat, SAFETY)).toBe(safety);
      expectNoMarkers(device.stat);
    },
  );

  it('finish-pass with the folder fallback: creates no other folder', async () => {
    const device = await deviceIn('finish-pass', { safety: 'folder' });

    expect((await device.recover()).status).toBe('restored');
    expect(device.log()).toEqual(['removeFile restore.json', 'removeFile restore-check.started']);
    expect(dataSetAt(device.stat, DAMAGED)).toBe('old');
  });

  it('finish-pass with pending.zip: the next cleanup sets data.discard/ aside', async () => {
    const device = await deviceIn('finish-pass');

    await device.recover();
    expect(dataSetAt(device.stat, DISCARD)).toBe('old');
    runNormalStartCleanup(device);
    expect(device.stat.lstat(DISCARD)).toBeNull();
    expect(dataSetAt(device.stat, DAMAGED_NOW)).toBe('old');
    expect(sizeOf(device.stat, SAFETY)).toBe(PENDING_ZIP_SIZE);
    expect(dataSetAt(device.stat, DATA)).toBe('restored');
  });

  it('after a crash between (a) and P3: keeps the old data and the new safety.zip', async () => {
    const device = createDevice();
    await device.swap(6);
    expect(sizeOf(device.stat, SAFETY)).toBe(PENDING_ZIP_SIZE);
    expect(dataSetAt(device.stat, DISCARD)).toBe('old');

    expect((await device.recover()).status).toBe('restored');
    runNormalStartCleanup(device);
    expect(dataSetAt(device.stat, DAMAGED)).toBe('old');
    expect(sizeOf(device.stat, SAFETY)).toBe(PENDING_ZIP_SIZE);
  });

  it('after a crash between (b) and P3: runs only P3', async () => {
    const device = createDevice({ pending: false });
    await device.swap(5);
    expect(dataSetAt(device.stat, DAMAGED)).toBe('old');

    expect((await device.recover()).status).toBe('restored');
    expect(device.log()).toEqual(['removeFile restore.json', 'removeFile restore-check.started']);
    expect(dataSetAt(device.stat, DAMAGED)).toBe('old');
  });

  it("finish-pass with (b)'s target taken: fails and touches nothing", async () => {
    const device = await deviceIn('finish-pass', { pending: false });
    device.stat.addDirectory(real(DAMAGED));
    const before = snapshotOf(device.stat);

    expect(await device.recover()).toEqual({
      status: 'failed',
      row: 'finish-pass',
      failure: 'P2',
      restartRequired: false,
    });
    expect(device.log()).toEqual([]);
    expect(snapshotOf(device.stat)).toEqual(before);
    expect(before).toMatchObject({ [DATA]: 'restored', [DISCARD]: 'old' });
  });

  it.each([
    { row: 'R11-second' as const, failure: 'R11-staging' },
    { row: 'R12' as const, failure: 'R12-start' },
  ])('$row with data.damaged-<created_at>/ taken: touches nothing', async ({ row, failure }) => {
    const device = await deviceIn(row);
    device.stat.addDirectory(real(DAMAGED));
    const before = snapshotOf(device.stat);

    expect(await device.recover()).toEqual({
      status: 'failed',
      row,
      failure,
      restartRequired: false,
    });
    expect(device.log()).toEqual([]);
    expect(snapshotOf(device.stat)).toEqual(before);
  });
});

describe('recoverInterruptedRestore – crashed check with data.damaged-<created_at>/ taken (#306)', () => {
  const KEPT_FILE = `${DAMAGED}/home.db`;
  const KEPT_SIZE = 321;

  /** The R12 row after a crash during the check, with P1's or P2's target taken. */
  async function crashedCheck(setup: Setup): Promise<Device> {
    const device = createDevice(setup);
    await device.swap(3);
    expect(startUpRow(device.stat)).toBe('R12');
    expect(sizeOf(device.stat, CHECK_STARTED)).toBe(0);
    device.stat.addFile(real(KEPT_FILE), KEPT_SIZE);
    device.reports.length = 0;
    return device;
  }

  function expectRolledBack(device: Device): void {
    expect(dataSetAt(device.stat, DATA)).toBe('old');
    expect(sizeOf(device.stat, KEPT_FILE)).toBe(KEPT_SIZE);
    expect(sizeOf(device.stat, SAFETY)).toBe(SAFETY_ZIP_SIZE);
    expectNoMarkers(device.stat);
  }

  it.each([{ safety: 'zip' as const }, { safety: 'folder' as const }])(
    'safety $safety: rolls back, also after a crash at every step of the rollback',
    async (setup) => {
      const complete = await crashedCheck(setup);
      expect(await complete.recover()).toEqual({ status: 'undone' });
      expect(complete.log()).not.toContain('open');
      expect(complete.log().filter((entry) => entry.includes('data.damaged-'))).toEqual([]);
      expectRolledBack(complete);
      const steps = complete.log().length;
      expect(steps).toBe(setup.safety === 'zip' ? 7 : 6);

      for (let crash = 0; crash < steps; crash += 1) {
        const device = await crashedCheck(setup);
        expect((await device.recover(crash)).status).toBe('failed');
        expect([crash, sizeOf(device.stat, KEPT_FILE)]).toEqual([crash, KEPT_SIZE]);
        expect([crash, await device.recover()]).toEqual([crash, { status: 'undone' }]);
        expectRolledBack(device);
        runNormalStartCleanup(device);
        expect(dataSetAt(device.stat, DATA)).toBe('old');
        expect(sizeOf(device.stat, KEPT_FILE)).toBe(KEPT_SIZE);
      }
    },
  );

  it('safety folder without restore-check.started: touches nothing', async () => {
    const device = await deviceIn('R12', { safety: 'folder' });
    device.stat.addFile(real(KEPT_FILE), KEPT_SIZE);
    const before = snapshotOf(device.stat);

    expect(await device.recover()).toMatchObject({ status: 'failed', failure: 'R12-start' });
    expect(device.log()).toEqual([]);
    expect(snapshotOf(device.stat)).toEqual(before);
  });

  it.each([
    { type: 'symlink' as const, taken: true },
    { type: 'symlink' as const, taken: false },
    { type: 'directory' as const, taken: true },
    { type: 'directory' as const, taken: false },
  ])(
    'touches nothing if restore-check.started is a $type (target taken: $taken)',
    async ({ type, taken }) => {
      const device = await deviceIn('R12');
      if (taken) device.stat.addFile(real(KEPT_FILE), KEPT_SIZE);
      if (type === 'symlink') device.stat.addSymlink(real(CHECK_STARTED), real(SAFETY));
      else device.stat.addDirectory(real(CHECK_STARTED));
      const before = snapshotOf(device.stat);

      expect(await device.recover()).toEqual({
        status: 'failed',
        row: 'R12',
        failure: 'R12-start',
        restartRequired: false,
      });
      expect(device.log()).toEqual([]);
      expect(snapshotOf(device.stat)).toEqual(before);
      expect(device.stat.lstat(CHECK_STARTED)?.type).toBe(type);
    },
  );

  it('still rolls back if restore-check.started vanishes after the target check was skipped', async () => {
    const device = await crashedCheck({});
    const realpath = device.stat.realpath;
    device.stat.realpath = (path) => {
      const resolved = realpath(path);
      if (path === CHECK_STARTED) device.stat.remove(real(CHECK_STARTED));
      return resolved;
    };

    expect(await device.recover()).toEqual({ status: 'undone' });
    expect(device.log()).not.toContain('open');
    expectRolledBack(device);
  });
});

describe('recoverInterruptedRestore – every other state', () => {
  /** Expects `restore-recovery-failed` with nothing renamed, deleted or created. */
  async function expectUntouched(
    device: Device,
    failure: string,
    row: RestoreRecoveryRow | null = null,
  ): Promise<void> {
    const before = snapshotOf(device.stat);
    expect(await device.recover()).toEqual({
      status: 'failed',
      row,
      failure,
      restartRequired: false,
    });
    expect(device.log()).toEqual([]);
    expect(snapshotOf(device.stat)).toEqual(before);
    expect(device.reports).toEqual([
      { name: expect.any(String), code: 'restoreRecoveryRefused', step: failure },
    ]);
  }

  /** The folders of a restore, by the letter used in the table below. */
  const FOLDERS = { d: DATA, p: PREVIOUS, s: STAGING, f: FAILED, x: DISCARD };
  type Letter = keyof typeof FOLDERS;
  const LETTERS = Object.keys(FOLDERS) as Letter[];

  /** A device with exactly the entries asked for, and no `restore-check.started`. */
  function deviceWith(markers: readonly string[], folders: readonly Letter[]): Device {
    const device = createDevice();
    for (const path of [MARKER, DATA, STAGING]) device.stat.remove(real(path));
    for (const path of markers) device.stat.addFile(real(path), 200);
    for (const letter of folders) device.stat.addDirectory(real(FOLDERS[letter]));
    return device;
  }

  /** Every combination of the five folders, as sorted letters. */
  const COMBINATIONS: Letter[][] = LETTERS.reduce<Letter[][]>(
    (sets, letter) => [...sets, ...sets.map((set) => [...set, letter])],
    [[]],
  );
  /** The combinations recovery acts on; without a marker, those the start checks itself. */
  const KNOWN = {
    marker: ['ds', 'ps', 'dp', 'd', 'dx'],
    rollback: ['dp', 'ds', 'p', 'pf', 'd', 'df'],
    none: ['', 'd', 'ds', 'dx', 'dsx'],
    both: [] as string[],
  };
  const MARKERS = {
    marker: [MARKER],
    rollback: [ROLLBACK],
    none: [],
    both: [MARKER, ROLLBACK],
  };

  it.each(['marker', 'rollback', 'none', 'both'] as const)(
    'with markers "%s": touches nothing in any combination of folders the table does not know',
    async (markers) => {
      const unknown = COMBINATIONS.filter((set) => !KNOWN[markers].includes(set.join('')));
      expect(unknown).toHaveLength(32 - KNOWN[markers].length);
      for (const set of unknown) {
        await expectUntouched(deviceWith(MARKERS[markers], set), 'unknown-state');
      }
    },
  );

  it.each([
    ['ds', 'R11'],
    ['ps', 'R11-second'],
    ['dp', 'R12'],
    ['d', 'finish-pass'],
  ] as const)(
    'keeps everything if the marker_version is unknown (folders %s)',
    async (letters, row) => {
      const device = deviceWith([MARKER], letters.split('') as Letter[]);
      device.markerBytes = ascii('{"marker_version":2}');

      await expectUntouched(device, 'marker-version', row);
    },
  );

  it.each([MARKER, ROLLBACK])('refuses a marker that is a folder: %s', async (path) => {
    const device = deviceWith([], ['d', 'p']);
    device.stat.addDirectory(real(path));

    await expectUntouched(device, 'unknown-state');
  });

  it.each(['file', 'symlink'] as const)('refuses a %s at data.previous/', async (type) => {
    const device = deviceWith([MARKER], ['d']);
    if (type === 'file') device.stat.addFile(real(PREVIOUS), 1);
    else device.stat.addSymlink(real(PREVIOUS), real(DATA));

    await expectUntouched(device, 'unknown-state');
  });

  it('touches nothing if lstat fails', async () => {
    const device = await deviceIn('R12');
    device.stat.failOn('lstat', PREVIOUS, new InjectedFailure());

    expect(await device.recover()).toMatchObject({ status: 'failed', failure: 'read-state' });
    expect(device.log()).toEqual([]);
    expect(device.reports).toEqual([
      { name: 'InjectedFailure', code: 'restoreRecoveryRefused', step: 'read-state' },
    ]);
  });

  it('touches nothing if restore.json cannot be read', async () => {
    const device = await deviceIn('R12');
    device.stat.failOn('realpath', MARKER, new InjectedFailure());

    await expectUntouched(device, 'read-marker', 'R12');
  });

  it('touches nothing if the marker is gone when it is read', async () => {
    const device = await deviceIn('R12');
    const { files, reports } = device;
    files.log.length = 0;

    const outcome = await recoverInterruptedRestore({
      files,
      database: createFakeDatabase(files.log, {}),
      readMarker: async () => ({ status: 'missing' }),
      now: () => NOW,
      report: (entry) => reports.push(entry),
    });

    expect(outcome).toMatchObject({ status: 'failed', row: 'R12', failure: 'read-marker' });
    expect(device.log()).toEqual([]);
  });
});

describe('recoverInterruptedRestore – data/ was never moved (#396)', () => {
  it.each([
    { row: 'R11', safety: 'zip' },
    { row: 'R11', safety: 'folder' },
    { row: 'undo-staging', safety: 'zip' },
    { row: 'undo-staging', safety: 'folder' },
  ] as const)(
    '$row, safety $safety: undoes, and the next cleanup keeps both data sets',
    async ({ row, safety }) => {
      const device = await deviceIn(row, { safety });
      // The marker's own folder name is in nobody's way here.
      device.stat.addDirectory(real(DAMAGED));

      expect(await device.recover()).toEqual({ status: 'undone' });

      const steps = row === 'R11' ? UNDO_STEPS : UNDO_STEPS.slice(1);
      expect(device.log()).toEqual(
        steps.filter((step) => safety === 'zip' || !step.includes('pending.zip')),
      );
      expectNoMarkers(device.stat);
      runNormalStartCleanup(device);
      expect(dataSetAt(device.stat, DATA)).toBe('old');
      expect(dataSetAt(device.stat, DAMAGED_NOW)).toBe('restored');
      expect(device.stat.lstat(STAGING)).toBeNull();
      expect(device.stat.lstat(PENDING)).toBeNull();
      expect(sizeOf(device.stat, SAFETY)).toBe(SAFETY_ZIP_SIZE);
    },
  );

  it.each([
    // The undo ended right after it deleted the marker.
    { name: 'before the other deletes', back: [], endsAfter: 1, row: 'R11' },
    { name: 'with pending.zip', back: [PENDING], endsAfter: undefined, row: 'finish-pass' },
    { name: 'alone', back: [], endsAfter: undefined, row: 'finish-pass' },
  ])(
    'keeps an entry added after the undo if a power loss brings the marker back: $name',
    async ({ back, endsAfter, row }) => {
      const device = createDevice();
      // The running restore cannot rename `data/` and undoes itself.
      const { rename } = device.files;
      device.files.rename = (from, to) => {
        if (from === DATA) throw new InjectedFailure();
        rename(from, to);
      };
      await device.swap(endsAfter);
      expect(startUpRow(device.stat)).toBe('normal');
      device.files.rename = rename;
      const entry = `${DATA}/files/photo/added-after-the-undo.jpg`;
      device.stat.addFile(real(entry), 9);
      for (const path of [MARKER, ...back]) device.stat.addFile(real(path), 200);
      expect(startUpRow(device.stat)).toBe(row);

      expect((await device.recover()).status).not.toBe('failed');
      runNormalStartCleanup(device);

      expect(sizeOf(device.stat, entry)).toBe(9);
      expect(dataSetAt(device.stat, DATA)).toBe('old');
      // P2 takes a `pending.zip` that came back for the new safety backup (ADR-0012, residual risk).
      expect(sizeOf(device.stat, SAFETY)).toBe(back.length > 0 ? 200 : SAFETY_ZIP_SIZE);
    },
  );

  it('keeps the marker if data/ cannot be confirmed at its own path', async () => {
    const device = await deviceIn('R11');
    device.stat.failOn('realpath', DATA, new InjectedFailure());

    expect(await device.recover()).toEqual({
      status: 'failed',
      row: 'R11',
      failure: 'rollback-marker',
      restartRequired: false,
    });
    expect(device.log()).toEqual([]);
    expect(startUpRow(device.stat)).toBe('R11');
  });
});

describe('recoverInterruptedRestore – a step fails', () => {
  it.each<{
    row: RestoreRecoveryRow;
    mutation: Mutation;
    path: string;
    failure: string;
    unreadable?: boolean;
  }>([
    { row: 'R11-second', mutation: 'rename', path: STAGING, failure: 'R11-staging' },
    { row: 'R12', mutation: 'rename', path: PREVIOUS, failure: 'P1' },
    { row: 'finish-pass', mutation: 'rename', path: PENDING, failure: 'P2' },
    { row: 'finish-pass', mutation: 'removeFile', path: MARKER, failure: 'P3' },
    { row: 'rollback-first', mutation: 'rename', path: DATA, failure: 'rollback-failed' },
    { row: 'rollback-second', mutation: 'rename', path: PREVIOUS, failure: 'rollback-previous' },
    {
      row: 'rollback-finish',
      mutation: 'removeDirectory',
      path: FAILED,
      failure: 'rollback-cleanup',
    },
    {
      row: 'R11',
      mutation: 'rename',
      path: MARKER,
      failure: 'rollback-marker',
      unreadable: true,
    },
    { row: 'R11', mutation: 'rename', path: STAGING, failure: 'undo-staging' },
    { row: 'undo-staging', mutation: 'rename', path: STAGING, failure: 'undo-staging' },
    { row: 'undo-staging', mutation: 'removeFile', path: PENDING, failure: 'rollback-cleanup' },
    {
      row: 'R11-second',
      mutation: 'rename',
      path: PREVIOUS,
      failure: 'undo-previous',
      unreadable: true,
    },
    {
      row: 'R12',
      mutation: 'rename',
      path: MARKER,
      failure: 'rollback-marker',
      unreadable: true,
    },
  ])('$row, $failure: ends as failed, reports the step and stays in a known row', async (step) => {
    const device = await deviceIn(step.row);
    if (step.unreadable === true) device.markerBytes = new Uint8Array();
    device.files.failOn(step.mutation, step.path);

    expect(await device.recover()).toEqual({
      status: 'failed',
      row: step.row,
      failure: step.failure,
      restartRequired: false,
    });
    expect(device.reports).toEqual([
      { name: 'InjectedFailure', code: 'restoreSwapStepFailed', step: step.failure },
    ]);
    expect(startUpRow(device.stat)).not.toBe('anything-else');
    const opened = device.log().filter((entry) => entry === 'open').length;
    expect(device.log().filter((entry) => entry.startsWith('close'))).toHaveLength(opened);
  });

  it.each<{ name: string; behaviour: FakeDatabaseBehaviour }>([
    {
      name: 'closing fails',
      behaviour: { quickCheck: false, closeError: new RestoredConnectionNotClosedError() },
    },
    {
      name: 'a failed open left a connection',
      behaviour: { openError: new RestoredConnectionNotClosedError() },
    },
  ])('$name: moves no folder and asks for a restart, which rolls back', async ({ behaviour }) => {
    const device = await deviceIn('R12');

    expect(await device.recover(undefined, behaviour)).toEqual({
      status: 'failed',
      row: 'R12',
      failure: 'rollback-close',
      restartRequired: true,
    });
    expect(device.log().filter((entry) => entry.startsWith('rename data'))).toEqual([]);
    expect(startUpRow(device.stat)).toBe('rollback-first');

    expect(await device.recover()).toEqual({ status: 'undone' });
    expect(dataSetAt(device.stat, DATA)).toBe('old');
  });
});

describe('recoverInterruptedRestore – crashes in the swap and in recovery', () => {
  /** The old data is complete somewhere, or this restore's safety backup of it is. */
  function oldDataIsSafe(stat: FakeFileStat): boolean {
    const kept = [DATA, PREVIOUS, DISCARD, DAMAGED, DAMAGED_NOW].some(
      (folder) => dataSetAt(stat, folder) === 'old',
    );
    return kept || sizeOf(stat, SAFETY) === PENDING_ZIP_SIZE;
  }

  /** Restarts without a crash; the data must be complete and the next cleanup must lose nothing. */
  async function expectRecovered(device: Device, label: string): Promise<void> {
    const outcome = await device.recover();
    const { stat } = device;
    // `not-needed`: the crash came after the marker was gone, so an earlier run had finished.
    expect([label, outcome.status]).not.toEqual([label, 'failed']);
    const data = dataSetAt(stat, DATA);
    if (outcome.status === 'restored') expect([label, data]).toEqual([label, 'restored']);
    if (outcome.status === 'undone') expect([label, data]).toEqual([label, 'old']);
    expect([label, ['old', 'restored'].includes(data)]).toEqual([label, true]);
    expect([label, startUpRow(stat)]).toEqual([label, 'normal']);
    expect([label, oldDataIsSafe(stat)]).toEqual([label, true]);
    runNormalStartCleanup(device);
    expect([label, dataSetAt(stat, DATA)]).toEqual([label, data]);
    expect([label, oldDataIsSafe(stat)]).toEqual([label, true]);
    for (const gone of [CHECK_STARTED, STAGING, PENDING, DISCARD]) {
      expect([label, gone, stat.lstat(gone)]).toEqual([label, gone, null]);
    }
  }

  // A start reads no number until #411, so it treats "restart needed" as a check that crashed.
  it.each<{ name: string; fail: (files: FakeSwapFiles) => FakeDatabaseBehaviour }>([
    {
      name: 'the number was perhaps written',
      fail: (files) => {
        files.databaseHeader = new InjectedFailure();
        return { numberError: new InjectedFailure() };
      },
    },
    {
      name: 'P1 failed after the number',
      fail: (files) => {
        files.failOn('rename', PREVIOUS);
        return {};
      },
    },
  ])('restart needed because $name: the next start loses no data', async ({ name, fail }) => {
    for (const checkFileLost of [false, true]) {
      const broken = createDevice();
      await broken.swap(undefined, fail(broken.files));
      expect(startUpRow(broken.stat)).toBe('R12');
      expect(dataSetAt(broken.stat, PREVIOUS)).toBe('old');

      // The same state on a device where the fault has passed.
      const device = createDevice();
      device.stat.restore(broken.stat.snapshot());
      // A power loss can take the unsynced file back: then the start checks again and goes on.
      if (checkFileLost) device.stat.remove(real(CHECK_STARTED));

      expect((await device.recover()).status).toBe(checkFileLost ? 'restored' : 'undone');
      expect([name, dataSetAt(device.stat, DATA)]).toEqual([
        name,
        checkFileLost ? 'restored' : 'old',
      ]);
      expect(oldDataIsSafe(device.stat)).toBe(true);
      runNormalStartCleanup(device);
      expect(oldDataIsSafe(device.stat)).toBe(true);
      expect(sizeOf(device.stat, SAFETY)).toBe(checkFileLost ? PENDING_ZIP_SIZE : SAFETY_ZIP_SIZE);
    }
  });

  const failing: FakeDatabaseBehaviour = { quickCheck: false };
  const numberFails: FakeDatabaseBehaviour = { numberError: new InjectedFailure() };
  const cases: readonly {
    readonly name: string;
    readonly setup: Setup;
    readonly swap: FakeDatabaseBehaviour;
    readonly recovery: FakeDatabaseBehaviour;
    readonly unreadable?: boolean;
  }[] = [
    { name: 'pass', setup: {}, swap: {}, recovery: {} },
    { name: 'pass without pending.zip', setup: { pending: false }, swap: {}, recovery: {} },
    {
      name: 'pass without any safety backup',
      setup: { pending: false, earlierSafety: false },
      swap: {},
      recovery: {},
    },
    { name: 'folder fallback', setup: { safety: 'folder' }, swap: {}, recovery: {} },
    { name: 'failed check in the swap', setup: {}, swap: failing, recovery: {} },
    { name: 'number not written', setup: {}, swap: numberFails, recovery: {} },
    { name: 'failed check in recovery', setup: {}, swap: {}, recovery: failing },
    { name: 'unreadable marker', setup: {}, swap: {}, recovery: {}, unreadable: true },
    {
      name: 'unreadable marker without pending.zip',
      setup: { pending: false },
      swap: {},
      recovery: {},
      unreadable: true,
    },
  ];

  it.each(cases)(
    '$name: up to three crashes after any rename, create or delete lose nothing',
    async ({ name, setup, swap, recovery, unreadable }) => {
      const mutations = async (run: Device): Promise<number> => {
        await run.swap(undefined, swap);
        return run.log().filter((entry) => MUTATION.test(entry)).length;
      };
      const swapSteps = await mutations(createDevice(setup));
      expect(swapSteps).toBeGreaterThanOrEqual(6);

      /** Replays the crashes given, and says how many mutations the last run of recovery made. */
      const replay = async (crashes: readonly number[]): Promise<[Device, number]> => {
        const device = createDevice(setup);
        await device.swap(crashes[0], swap);
        if (unreadable === true) device.markerBytes = new Uint8Array();
        for (const crash of crashes.slice(1)) {
          await device.recover(crash, recovery);
          expect([name, crashes, oldDataIsSafe(device.stat)]).toEqual([name, crashes, true]);
        }
        const probe = createDevice(setup);
        await probe.swap(crashes[0], swap);
        probe.markerBytes = device.markerBytes;
        for (const crash of crashes.slice(1)) await probe.recover(crash, recovery);
        await probe.recover(undefined, recovery);
        return [device, probe.log().filter((entry) => MUTATION.test(entry)).length];
      };

      for (let first = 0; first <= swapSteps; first += 1) {
        const [once, steps] = await replay([first]);
        await expectRecovered(once, `${name} ${first}`);
        for (let second = 0; second < steps; second += 1) {
          const [twice, more] = await replay([first, second]);
          await expectRecovered(twice, `${name} ${first}/${second}`);
          for (let third = 0; third < more; third += 1) {
            const [thrice] = await replay([first, second, third]);
            await expectRecovered(thrice, `${name} ${first}/${second}/${third}`);
          }
        }
      }
    },
  );

  it.each(ALL_ROWS)('%s: a second recovery after a finished one is not needed', async (row) => {
    const device = await deviceIn(row);
    expect((await device.recover()).status).not.toBe('failed');

    expect(await device.recover()).toEqual({ status: 'not-needed' });
    expect(device.log()).toEqual([]);
  });
});
