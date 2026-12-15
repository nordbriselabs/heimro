import { describe, expect, it } from '@jest/globals';

import type { BackupReport } from '../../../services/backup/backup-service';
import type { RestoreMarker, RestoreSafety } from '../../../services/backup/restore-marker';
import {
  swapRestoredData,
  type RestoreCheckFailure,
  type RestoredDatabase,
  type RestoreSwapFiles,
  type RestoreSwapStep,
  type SwapRestoredDataOutcome,
} from '../../../services/backup/restore-swap';
import { createFakeFileStat, type FakeFileStat } from '../../../test-support/fake-file-stat';

/** The document directory as the app names it, and where it really is (`/var` → `/private/var`). */
const DOCUMENT = '/var/doc';
const REAL_DOCUMENT = '/private/var/doc';

const PHOTO = 'photo/0194f3a2-7c1e-7abc-8def-0123456789ab.jpg';
const INVOICE = 'document/0194f3a2-7c1e-7abc-8def-0123456789ac.pdf';
const LOST_PHOTO = 'photo/0194f3a2-7c1e-7abc-8def-0123456789ad.jpg';
const OLD_PHOTO = 'photo/0194f3a2-7c1e-7abc-8def-0123456789ae.jpg';
const CREATED_AT = 1_798_761_600_000;

/** Sizes that tell the data sets and the safety backups apart. */
const OLD_DATABASE_SIZE = 1111;
const NEW_DATABASE_SIZE = 2222;
const PHOTO_SIZE = 1834;
const OLD_PHOTO_SIZE = 77;
const PENDING_ZIP_SIZE = 500;
const SAFETY_ZIP_SIZE = 400;

const doc = (name: string): string => `${DOCUMENT}/${name}`;
const real = (path: string): string => REAL_DOCUMENT + path.slice(DOCUMENT.length);

const DATA = doc('data');
const PREVIOUS = doc('data.previous');
const STAGING = doc('restore-staging');
const FAILED = doc('data.failed');
const DISCARD = doc('data.discard');
const DAMAGED = doc(`data.damaged-${CREATED_AT}`);
const MARKER = doc('restore.json');
const ROLLBACK = doc('restore-rollback.json');
const CHECK_STARTED = doc('restore-check.started');
const PENDING = doc('backups/safety/pending.zip');
const SAFETY = doc('backups/safety/safety.zip');

const markerFor = (safety: RestoreSafety): RestoreMarker => ({
  createdAt: CREATED_AT,
  safety,
  files: [
    { path: PHOTO, size: PHOTO_SIZE },
    { path: INVOICE, size: 0 },
  ],
  missingFiles: [LOST_PHOTO],
});

/** A mutating call of the fake. */
type Mutation = 'rename' | 'createEmptyFile' | 'removeFile' | 'removeDirectory';

/** What a crash leaves: every mutation from then on throws and changes nothing. */
class SimulatedCrash extends Error {
  override readonly name = 'SimulatedCrash';
}

/** An injected failure of one call. */
class InjectedFailure extends Error {
  override readonly name = 'InjectedFailure';
}

/** The fake document directory with `RestoreSwapFiles` over it, a call log and failures. */
interface FakeSwapFiles extends RestoreSwapFiles {
  readonly fileStat: FakeFileStat;
  /** Every mutation and database call, in order, with paths relative to the document directory. */
  readonly log: string[];
  /** Makes `mutation` on `path` throw from now on, without changing anything. */
  failOn(mutation: Mutation, path: string): void;
  /** After `count` more mutations landed, every further one throws and changes nothing. */
  crashAfter(count: number): void;
}

function createFakeSwapFiles(): FakeSwapFiles {
  const fileStat = createFakeFileStat();
  fileStat.addSymlink('/var', '/private/var');
  fileStat.addDirectory(REAL_DOCUMENT);
  const log: string[] = [];
  const failures = new Set<string>();
  let mutationsLeft = Number.POSITIVE_INFINITY;

  const relative = (path: string): string => path.slice(DOCUMENT.length + 1);
  const mutate = (mutation: Mutation, paths: readonly string[], action: () => void): void => {
    log.push(`${mutation} ${paths.map(relative).join(' ')}`);
    if (mutationsLeft <= 0) throw new SimulatedCrash();
    if (failures.has(`${mutation} ${paths[0] ?? ''}`)) throw new InjectedFailure();
    action();
    mutationsLeft -= 1;
  };
  const requireType = (path: string, type: 'file' | 'directory'): void => {
    if (fileStat.lstat(path)?.type !== type) throw new Error(`fake: no ${type}`);
  };
  const requireNothing = (path: string): void => {
    if (fileStat.lstat(path) !== null) throw new Error('fake: entry exists');
  };

  return {
    documentDirectory: DOCUMENT,
    fileStat,
    log,
    rename: (from, to) =>
      mutate('rename', [from, to], () => {
        requireNothing(to);
        fileStat.move(real(from), real(to));
      }),
    createEmptyFile: (path) =>
      mutate('createEmptyFile', [path], () => {
        requireNothing(path);
        fileStat.addFile(real(path), 0);
      }),
    removeFile: (path) =>
      mutate('removeFile', [path], () => {
        requireType(path, 'file');
        fileStat.remove(real(path));
      }),
    removeDirectory: (path) =>
      mutate('removeDirectory', [path], () => {
        requireType(path, 'directory');
        fileStat.remove(real(path));
      }),
    failOn: (mutation, path) => {
      failures.add(`${mutation} ${path}`);
    },
    crashAfter: (count) => {
      mutationsLeft = count;
    },
  };
}

/** The connection the fake database hands out. */
interface FakeConnection {
  readonly id: number;
}

/** How the fake database behaves. */
interface FakeDatabaseBehaviour {
  openError?: Error;
  /** The quick check's answer, or the error it throws. */
  quickCheck?: boolean | Error;
  closeError?: Error;
}

function createFakeDatabase(
  log: string[],
  behaviour: FakeDatabaseBehaviour,
): RestoredDatabase<FakeConnection> {
  let opened = 0;
  return {
    open: async () => {
      log.push('open');
      if (behaviour.openError !== undefined) throw behaviour.openError;
      opened += 1;
      return { id: opened };
    },
    quickCheck: async (connection) => {
      log.push(`quick-check ${connection.id}`);
      const answer = behaviour.quickCheck ?? true;
      if (answer instanceof Error) throw answer;
      return answer;
    },
    close: (connection) => {
      log.push(`close ${connection.id}`);
      if (behaviour.closeError !== undefined) throw behaviour.closeError;
    },
  };
}

/** The state before R11: old data, staged data, the marker, and the safety backups asked for. */
interface Setup {
  safety?: RestoreSafety;
  /** Whether `pending.zip` exists; default: whether `safety` is `zip`. */
  pending?: boolean;
  /** Whether a `safety.zip` of an earlier restore exists; default true. */
  earlierSafety?: boolean;
}

function setUpRestore(files: FakeSwapFiles, setup: Setup = {}): RestoreMarker {
  const safety = setup.safety ?? 'zip';
  const stat = files.fileStat;
  stat.addFile(real(`${DATA}/home.db`), OLD_DATABASE_SIZE);
  stat.addFile(real(`${DATA}/files/${OLD_PHOTO}`), OLD_PHOTO_SIZE);
  stat.addFile(real(`${STAGING}/home.db`), NEW_DATABASE_SIZE);
  stat.addFile(real(`${STAGING}/files/${PHOTO}`), PHOTO_SIZE);
  stat.addFile(real(`${STAGING}/files/${INVOICE}`), 0);
  stat.addFile(real(MARKER), 200);
  stat.addDirectory(real(doc('backups/safety')));
  if (setup.pending ?? safety === 'zip') stat.addFile(real(PENDING), PENDING_ZIP_SIZE);
  if (setup.earlierSafety ?? true) stat.addFile(real(SAFETY), SAFETY_ZIP_SIZE);
  return markerFor(safety);
}

interface Fixture {
  readonly files: FakeSwapFiles;
  readonly database: ReturnType<typeof createFakeDatabase>;
  readonly reports: BackupReport[];
  readonly marker: RestoreMarker;
  run(): Promise<SwapRestoredDataOutcome<FakeConnection>>;
}

function fixture(setup: Setup = {}, behaviour: FakeDatabaseBehaviour = {}): Fixture {
  const files = createFakeSwapFiles();
  const marker = setUpRestore(files, setup);
  const database = createFakeDatabase(files.log, behaviour);
  const reports: BackupReport[] = [];
  return {
    files,
    database,
    reports,
    marker,
    run: () =>
      swapRestoredData({ files, database, marker, report: (entry) => reports.push(entry) }),
  };
}

/** Which data set a folder holds, judged by the sizes. */
type DataSet = 'old' | 'restored' | 'missing' | 'other';

function dataSetAt(stat: FakeFileStat, folder: string): DataSet {
  if (stat.lstat(folder) === null) return 'missing';
  const size = (path: string): number | null => {
    const entry = stat.lstat(`${folder}/${path}`);
    return entry?.type === 'file' ? entry.size : null;
  };
  if (size('home.db') === OLD_DATABASE_SIZE && size(`files/${OLD_PHOTO}`) === OLD_PHOTO_SIZE) {
    return 'old';
  }
  if (
    size('home.db') === NEW_DATABASE_SIZE &&
    size(`files/${PHOTO}`) === PHOTO_SIZE &&
    size(`files/${INVOICE}`) === 0
  ) {
    return 'restored';
  }
  return 'other';
}

/** The row of the start-up table (ADR-0012 §5) the document directory is in. */
type StartUpRow =
  | 'normal'
  | 'R11'
  | 'R11-second'
  | 'R12'
  | 'finish-pass'
  | 'rollback-first'
  | 'rollback-second'
  | 'rollback-finish'
  | 'anything-else';

function startUpRow(stat: FakeFileStat): StartUpRow {
  const has = (path: string): boolean => stat.lstat(path) !== null;
  const marker = has(MARKER);
  const rollback = has(ROLLBACK);
  const data = has(DATA);
  const previous = has(PREVIOUS);
  const staging = has(STAGING);
  if (marker && rollback) return 'anything-else';
  if (marker) {
    if (data && !previous && staging) return 'R11';
    if (!data && previous && staging) return 'R11-second';
    if (data && previous && !staging) return 'R12';
    if (data && !previous && !staging) return 'finish-pass';
    return 'anything-else';
  }
  if (rollback) {
    if (staging) return 'anything-else';
    if (data && previous) return 'rollback-first';
    if (!data && previous) return 'rollback-second';
    if (data && !previous) return 'rollback-finish';
    return 'anything-else';
  }
  return data && !previous && !has(FAILED) ? 'normal' : 'anything-else';
}

/** Where the complete old and restored data sit in each row; what the row's action relies on. */
function expectCompleteData(stat: FakeFileStat, row: StartUpRow, passed: boolean): void {
  switch (row) {
    case 'R11':
      expect([dataSetAt(stat, DATA), dataSetAt(stat, STAGING)]).toEqual(['old', 'restored']);
      return;
    case 'R11-second':
      expect([dataSetAt(stat, PREVIOUS), dataSetAt(stat, STAGING)]).toEqual(['old', 'restored']);
      return;
    case 'R12':
    case 'rollback-first':
      expect([dataSetAt(stat, DATA), dataSetAt(stat, PREVIOUS)]).toEqual(['restored', 'old']);
      return;
    case 'finish-pass':
      expect(dataSetAt(stat, DATA)).toBe('restored');
      return;
    case 'rollback-second':
      expect(dataSetAt(stat, PREVIOUS)).toBe('old');
      return;
    case 'rollback-finish':
      expect(dataSetAt(stat, DATA)).toBe('old');
      return;
    case 'normal':
      expect(dataSetAt(stat, DATA)).toBe(passed ? 'restored' : 'old');
      return;
    case 'anything-else':
      throw new Error('a state the start-up table does not know');
  }
}

/** The size of the regular file at `path`, or null. */
function sizeOf(stat: FakeFileStat, path: string): number | null {
  const entry = stat.lstat(path);
  return entry?.type === 'file' ? entry.size : null;
}

describe('swapRestoredData – pass', () => {
  it('swaps, checks and finishes the pass in ADR-0012 order, handing the connection over', async () => {
    const { files, run, reports } = fixture();

    const outcome = await run();

    expect(outcome).toEqual({ status: 'restored', connection: { id: 1 } });
    expect(files.log).toEqual([
      'rename data data.previous',
      'rename restore-staging data',
      'createEmptyFile restore-check.started',
      'open',
      'quick-check 1',
      'rename data.previous data.discard',
      'removeFile backups/safety/safety.zip',
      'rename backups/safety/pending.zip backups/safety/safety.zip',
      'removeFile restore.json',
      'removeFile restore-check.started',
    ]);
    const stat = files.fileStat;
    expect(dataSetAt(stat, DATA)).toBe('restored');
    expect(dataSetAt(stat, DISCARD)).toBe('old');
    expect(sizeOf(stat, SAFETY)).toBe(PENDING_ZIP_SIZE);
    for (const gone of [PENDING, MARKER, ROLLBACK, CHECK_STARTED, STAGING, PREVIOUS, FAILED]) {
      expect(stat.lstat(gone)).toBeNull();
    }
    expect(startUpRow(stat)).toBe('normal');
    expect(reports).toEqual([]);
  });

  it('renames pending.zip without an earlier safety.zip', async () => {
    const { files, run } = fixture({ earlierSafety: false });

    expect((await run()).status).toBe('restored');
    expect(files.log).not.toContain('removeFile backups/safety/safety.zip');
    expect(sizeOf(files.fileStat, SAFETY)).toBe(PENDING_ZIP_SIZE);
  });

  it('keeps the old data as data.damaged-<created_at> after the folder fallback', async () => {
    const { files, run } = fixture({ safety: 'folder' });

    expect((await run()).status).toBe('restored');
    const stat = files.fileStat;
    expect(dataSetAt(stat, DAMAGED)).toBe('old');
    expect(stat.lstat(DISCARD)).toBeNull();
    // No pending.zip, so P2 leaves the earlier safety backup alone.
    expect(sizeOf(stat, SAFETY)).toBe(SAFETY_ZIP_SIZE);
  });

  it('opens the database only after both renames and restore-check.started', async () => {
    const { files, run } = fixture();

    await run();

    const openAt = files.log.indexOf('open');
    expect(openAt).toBe(files.log.indexOf('createEmptyFile restore-check.started') + 1);
  });

  it('checks no file the marker lists as missing', async () => {
    const { files, run } = fixture();

    await run();

    expect(files.fileStat.calls.some((call) => call.includes(LOST_PHOTO))).toBe(false);
  });
});

describe('swapRestoredData – safety backup missing (ADR-0029)', () => {
  it.each([
    { name: 'an older intact safety.zip', earlierSafety: true },
    { name: 'no safety.zip at all', earlierSafety: false },
  ])(
    'keeps the old data as data.damaged-<created_at> when pending.zip is missing, with $name',
    async ({ earlierSafety }) => {
      const { files, run, reports } = fixture({ pending: false, earlierSafety });

      const outcome = await run();

      expect(outcome).toEqual({ status: 'restored', connection: { id: 1 } });
      expect(files.log.slice(5)).toEqual([
        'rename data.previous data.discard',
        `rename data.discard data.damaged-${CREATED_AT}`,
        'removeFile restore.json',
        'removeFile restore-check.started',
      ]);
      const stat = files.fileStat;
      expect(dataSetAt(stat, DATA)).toBe('restored');
      expect(dataSetAt(stat, DAMAGED)).toBe('old');
      expect(stat.lstat(DISCARD)).toBeNull();
      expect(sizeOf(stat, SAFETY)).toBe(earlierSafety ? SAFETY_ZIP_SIZE : null);
      expect(stat.lstat(MARKER)).toBeNull();
      // The next normal start's cleanup finds no data.discard/ and never deletes data.damaged-*.
      expect(startUpRow(stat)).toBe('normal');
      expect(reports).toEqual([]);
    },
  );

  it('creates no data.damaged-* folder when pending.zip is present', async () => {
    const { files, run } = fixture();

    expect((await run()).status).toBe('restored');
    expect(files.fileStat.lstat(DAMAGED)).toBeNull();
    expect(files.log.some((entry) => entry.includes('data.damaged-'))).toBe(false);
    expect(dataSetAt(files.fileStat, DISCARD)).toBe('old');
  });

  it('renames nothing in P2 with the folder fallback, beyond P1', async () => {
    const { files, run } = fixture({ safety: 'folder' });

    expect((await run()).status).toBe('restored');
    expect(files.log.filter((entry) => entry.startsWith('rename data.'))).toEqual([
      `rename data.previous data.damaged-${CREATED_AT}`,
    ]);
    expect(dataSetAt(files.fileStat, DAMAGED)).toBe('old');
    expect(files.fileStat.lstat(DISCARD)).toBeNull();
  });

  it('R11 refuses to start the swap if data.damaged-<created_at>/ exists for a zip', async () => {
    const setup = fixture();
    setup.files.fileStat.addDirectory(real(DAMAGED));

    const outcome = await setup.run();

    expect(outcome).toEqual({ status: 'restart-required', step: 'R11-previous', restored: false });
    expect(setup.files.log).toEqual([]);
    expect(setup.reports).toEqual([
      { name: 'RestoreSwapPathRefusedError', code: 'restoreSwapStepFailed', step: 'R11-previous' },
    ]);
    expect(dataSetAt(setup.files.fileStat, DATA)).toBe('old');
    expect(dataSetAt(setup.files.fileStat, STAGING)).toBe('restored');
  });

  it("asks for a restart and deletes nothing if (b)'s target appears after R11", async () => {
    const setup = fixture({ pending: false });
    const open = setup.database.open;
    setup.database.open = async () => {
      setup.files.fileStat.addDirectory(real(DAMAGED));
      return open();
    };

    const outcome = await setup.run();

    expect(outcome).toEqual({ status: 'restart-required', step: 'P2', restored: true });
    const stat = setup.files.fileStat;
    expect(dataSetAt(stat, DATA)).toBe('restored');
    expect(dataSetAt(stat, DISCARD)).toBe('old');
    expect(stat.lstat(MARKER)).not.toBeNull();
    expect(startUpRow(stat)).toBe('finish-pass');
    expect(setup.files.log.some((entry) => entry.startsWith('remove'))).toBe(false);
    expect(setup.files.log.at(-1)).toBe('close 1');
  });

  it('keeps a complete copy of the old data at every crash point of a pass', async () => {
    const complete = fixture({ pending: false });
    await complete.run();
    const mutations = complete.files.log.filter(
      (entry) => !/^(open|quick-check|close)/.test(entry),
    );
    expect(mutations).toHaveLength(7);
    // The restored data is in data/ once the mutation that moves it there has run.
    const restoredInData = mutations.indexOf('rename restore-staging data') + 1;
    expect(restoredInData).toBeGreaterThan(0);

    for (let count = 0; count <= mutations.length; count += 1) {
      const crash = fixture({ pending: false });
      crash.files.crashAfter(count);
      await crash.run();
      const stat = crash.files.fileStat;
      const holders = [DATA, PREVIOUS, DISCARD, DAMAGED].filter(
        (folder) => dataSetAt(stat, folder) === 'old',
      );
      expect([count, holders.length]).toEqual([count, 1]);
      // Without the marker the next start runs the cleanup, so data.discard/ must be gone then.
      const unguardedDiscard = stat.lstat(DISCARD) !== null && stat.lstat(MARKER) === null;
      expect([count, unguardedDiscard]).toEqual([count, false]);
      expect([count, sizeOf(stat, SAFETY)]).toEqual([count, SAFETY_ZIP_SIZE]);
      const row = startUpRow(stat);
      expect([count, row]).not.toEqual([count, 'anything-else']);
      expectCompleteData(stat, row, count >= restoredInData);
    }
  });
});

describe('swapRestoredData – failed check rolls back', () => {
  /** A failed check: the outcome, the state afterwards and what was reported. */
  async function expectUndone(fixtureForCase: Fixture, check: RestoreCheckFailure): Promise<void> {
    const { files, run, reports } = fixtureForCase;

    const outcome = await run();

    expect(outcome).toEqual({ status: 'undone', check });
    const stat = files.fileStat;
    expect(dataSetAt(stat, DATA)).toBe('old');
    for (const gone of [FAILED, PREVIOUS, STAGING, MARKER, ROLLBACK, CHECK_STARTED, PENDING]) {
      expect(stat.lstat(gone)).toBeNull();
    }
    // The safety backup of the earlier restore is never touched by a rollback.
    expect(sizeOf(stat, SAFETY)).toBe(SAFETY_ZIP_SIZE);
    expect(startUpRow(stat)).toBe('normal');
    expect(reports[0]).toMatchObject({ code: check, step: 'R12' });
    expect(reports).toHaveLength(1);
  }

  it('rolls back in ADR-0012 order, closing the connection before data/ moves', async () => {
    const setup = fixture({}, { quickCheck: false });

    await expectUndone(setup, 'quick-check');
    expect(setup.files.log.slice(4)).toEqual([
      'quick-check 1',
      'rename restore.json restore-rollback.json',
      'close 1',
      'rename data data.failed',
      'rename data.previous data',
      'removeDirectory data.failed',
      'removeFile backups/safety/pending.zip',
      'removeFile restore-check.started',
      'removeFile restore-rollback.json',
    ]);
    expect(setup.reports[0]?.name).toBe('RestoreCheckFailure');
  });

  it('fails the check if restore-check.started exists: the previous check crashed', async () => {
    const setup = fixture();
    setup.files.fileStat.addFile(real(CHECK_STARTED), 0);

    await expectUndone(setup, 'check-crashed');
    expect(setup.files.log).not.toContain('open');
    expect(setup.files.log).not.toContain('createEmptyFile restore-check.started');
  });

  it('fails the check if restore-check.started cannot be created', async () => {
    const setup = fixture();
    setup.files.failOn('createEmptyFile', CHECK_STARTED);

    await expectUndone(setup, 'started');
    expect(setup.reports[0]?.name).toBe('InjectedFailure');
    expect(setup.files.log).not.toContain('open');
  });

  it('fails the check if restore-check.started lands somewhere else', async () => {
    const setup = fixture();
    setup.files.fileStat.failOn('realpath', CHECK_STARTED, new InjectedFailure());

    const { files, run } = setup;
    const outcome = await run();

    // The started file cannot be confirmed, so the rollback cannot delete it either.
    expect(outcome).toEqual({
      status: 'restart-required',
      step: 'rollback-cleanup',
      restored: false,
    });
    expect(dataSetAt(files.fileStat, DATA)).toBe('old');
    expect(startUpRow(files.fileStat)).toBe('rollback-finish');
    expect(setup.reports[0]).toMatchObject({ code: 'started', step: 'R12' });
  });

  it('fails the check without opening if data/home.db is no regular file', async () => {
    const setup = fixture();
    setup.files.fileStat.remove(real(`${STAGING}/home.db`));

    await expectUndone(setup, 'database');
    expect(setup.files.log).not.toContain('open');
  });

  it('fails the check if opening fails, and closes nothing', async () => {
    const setup = fixture({}, { openError: new InjectedFailure() });

    await expectUndone(setup, 'open');
    expect(setup.files.log.filter((entry) => entry.startsWith('close'))).toEqual([]);
  });

  it('fails the check if the quick check throws', async () => {
    const setup = fixture({}, { quickCheck: new InjectedFailure() });

    await expectUndone(setup, 'quick-check');
    expect(setup.files.log).toContain('close 1');
  });

  it('fails the check if a staged file is missing', async () => {
    const setup = fixture();
    setup.files.fileStat.remove(real(`${STAGING}/files/${INVOICE}`));

    await expectUndone(setup, 'files');
    expect(setup.reports[0]?.name).toBe('RestoreSwapPathRefusedError');
  });

  it('fails the check if a staged file has another size', async () => {
    const setup = fixture();
    setup.files.fileStat.remove(real(`${STAGING}/files/${PHOTO}`));
    setup.files.fileStat.addFile(real(`${STAGING}/files/${PHOTO}`), PHOTO_SIZE - 1);

    await expectUndone(setup, 'files');
  });

  it('fails the check if a staged file is a link', async () => {
    const setup = fixture();
    const stat = setup.files.fileStat;
    stat.addFile('/elsewhere/photo.jpg', PHOTO_SIZE);
    stat.remove(real(`${STAGING}/files/${PHOTO}`));
    stat.addSymlink(real(`${STAGING}/files/${PHOTO}`), '/elsewhere/photo.jpg');

    await expectUndone(setup, 'files');
  });

  it('fails the check if a folder on the way to a staged file is a link', async () => {
    const setup = fixture();
    const stat = setup.files.fileStat;
    stat.addFile(`/elsewhere/${PHOTO}`, PHOTO_SIZE);
    stat.remove(real(`${STAGING}/files/photo`));
    stat.addSymlink(real(`${STAGING}/files/photo`), '/elsewhere/photo');

    await expectUndone(setup, 'files');
  });
});

describe('swapRestoredData – a step fails at runtime', () => {
  interface StepCase {
    readonly name: string;
    readonly mutation: Mutation;
    readonly path: string;
    readonly behaviour?: FakeDatabaseBehaviour;
    /** Fail only once the rollback closed the connection, so R11's rename of the same path passes. */
    readonly afterClose?: boolean;
    readonly step: RestoreSwapStep;
    readonly restored: boolean;
    readonly row: StartUpRow;
  }

  const passCases: StepCase[] = [
    {
      name: 'R11 data/',
      mutation: 'rename',
      path: DATA,
      step: 'R11-previous',
      restored: false,
      row: 'R11',
    },
    {
      name: 'R11 restore-staging/',
      mutation: 'rename',
      path: STAGING,
      step: 'R11-staging',
      restored: false,
      row: 'R11-second',
    },
    { name: 'P1', mutation: 'rename', path: PREVIOUS, step: 'P1', restored: false, row: 'R12' },
    {
      name: 'P2 delete',
      mutation: 'removeFile',
      path: SAFETY,
      step: 'P2',
      restored: true,
      row: 'finish-pass',
    },
    {
      name: 'P2 rename',
      mutation: 'rename',
      path: PENDING,
      step: 'P2',
      restored: true,
      row: 'finish-pass',
    },
    {
      name: 'P3 marker',
      mutation: 'removeFile',
      path: MARKER,
      step: 'P3',
      restored: true,
      row: 'finish-pass',
    },
    {
      // The founder's rule in #59: any pass step that fails at runtime asks for a restart.
      name: 'P3 restore-check.started',
      mutation: 'removeFile',
      path: CHECK_STARTED,
      step: 'P3',
      restored: true,
      row: 'normal',
    },
  ];
  const failCheck: FakeDatabaseBehaviour = { quickCheck: false };
  const rollbackCases: StepCase[] = [
    {
      name: 'marker rename',
      mutation: 'rename',
      path: MARKER,
      behaviour: failCheck,
      step: 'rollback-marker',
      restored: false,
      row: 'R12',
    },
    {
      name: 'data/ → data.failed/',
      mutation: 'rename',
      path: DATA,
      behaviour: failCheck,
      afterClose: true,
      step: 'rollback-failed',
      restored: false,
      row: 'rollback-first',
    },
    {
      name: 'data.previous/ → data/',
      mutation: 'rename',
      path: PREVIOUS,
      behaviour: failCheck,
      step: 'rollback-previous',
      restored: false,
      row: 'rollback-second',
    },
    ...[FAILED, PENDING, CHECK_STARTED, ROLLBACK].map((path): StepCase => ({
      name: `delete ${path.slice(DOCUMENT.length + 1)}`,
      mutation: path === FAILED ? 'removeDirectory' : 'removeFile',
      path,
      behaviour: failCheck,
      step: 'rollback-cleanup',
      restored: false,
      row: 'rollback-finish',
    })),
  ];

  it.each([...passCases, ...rollbackCases])(
    '$name: restart required, a known start-up row, complete data',
    async ({ mutation, path, behaviour, afterClose, step, restored, row }) => {
      const setup = fixture({}, behaviour);
      if (afterClose === true) {
        const close = setup.database.close;
        setup.database.close = (connection) => {
          close(connection);
          setup.files.failOn(mutation, path);
        };
      } else {
        setup.files.failOn(mutation, path);
      }

      const outcome = await setup.run();

      expect(outcome).toEqual({ status: 'restart-required', step, restored });
      expect(startUpRow(setup.files.fileStat)).toBe(row);
      expectCompleteData(setup.files.fileStat, row, restored);
      expect(setup.reports.at(-1)).toEqual({
        name: 'InjectedFailure',
        code: 'restoreSwapStepFailed',
        step,
      });
      // Every connection that was opened is closed: no write into data whose fate is open.
      const opened = setup.files.log.filter((entry) => entry === 'open').length;
      const closed = setup.files.log.filter((entry) => entry.startsWith('close')).length;
      expect(closed).toBe(opened);
    },
  );

  it('leaves the old data in place and renames nothing without the marker', async () => {
    const setup = fixture();
    setup.files.fileStat.remove(real(MARKER));

    const outcome = await setup.run();

    expect(outcome).toEqual({ status: 'restart-required', step: 'R11-previous', restored: false });
    expect(setup.files.log).toEqual([]);
    expect(setup.reports).toEqual([
      { name: 'RestoreSwapPathRefusedError', code: 'restoreSwapStepFailed', step: 'R11-previous' },
    ]);
    // Without a marker this is a normal start, whose cleanup removes the staging.
    expect(startUpRow(setup.files.fileStat)).toBe('normal');
    expect(dataSetAt(setup.files.fileStat, DATA)).toBe('old');
  });

  it.each<{ readonly name: string; readonly setup: Setup; readonly target: string }>([
    { name: 'data.discard/', setup: {}, target: DISCARD },
    { name: 'data.damaged-<created_at>/', setup: { safety: 'folder' }, target: DAMAGED },
  ])("renames nothing if P1's target $name exists already", async ({ setup, target }) => {
    const run = fixture(setup);
    run.files.fileStat.addDirectory(real(target));

    const outcome = await run.run();

    expect(outcome).toEqual({ status: 'restart-required', step: 'R11-previous', restored: false });
    expect(run.files.log).toEqual([]);
    expect(run.reports).toEqual([
      { name: 'RestoreSwapPathRefusedError', code: 'restoreSwapStepFailed', step: 'R11-previous' },
    ]);
    expect(dataSetAt(run.files.fileStat, DATA)).toBe('old');
    expect(dataSetAt(run.files.fileStat, STAGING)).toBe('restored');
  });

  it('renames nothing if data.previous/ exists already', async () => {
    const setup = fixture();
    setup.files.fileStat.addDirectory(real(PREVIOUS));

    expect(await setup.run()).toMatchObject({ status: 'restart-required', step: 'R11-previous' });
    expect(setup.files.log).toEqual([]);
  });

  it('renames nothing through a link at data/', async () => {
    const setup = fixture();
    const stat = setup.files.fileStat;
    stat.move(real(DATA), '/elsewhere/data');
    stat.addSymlink(real(DATA), '/elsewhere/data');

    expect(await setup.run()).toMatchObject({ status: 'restart-required', step: 'R11-previous' });
    expect(setup.files.log).toEqual([]);
  });

  it('renames nothing through a link on the way to restore-staging/', async () => {
    const setup = fixture();
    setup.files.fileStat.failOn('realpath', STAGING, new InjectedFailure());

    expect(await setup.run()).toMatchObject({ status: 'restart-required', step: 'R11-staging' });
    expect(setup.files.log).toEqual(['rename data data.previous']);
    expect(startUpRow(setup.files.fileStat)).toBe('R11-second');
  });

  it('refuses a pending.zip that is no regular file in P2', async () => {
    const setup = fixture({ pending: false });
    setup.files.fileStat.addDirectory(real(PENDING));

    expect(await setup.run()).toEqual({ status: 'restart-required', step: 'P2', restored: true });
    expect(setup.files.log).not.toContain(
      'rename backups/safety/pending.zip backups/safety/safety.zip',
    );
    expect(sizeOf(setup.files.fileStat, SAFETY)).toBe(SAFETY_ZIP_SIZE);
  });

  it('reports a failed close before the restart, and still asks for it', async () => {
    const setup = fixture({}, { closeError: new InjectedFailure() });
    setup.files.failOn('rename', PREVIOUS);

    const outcome = await setup.run();

    expect(outcome).toEqual({ status: 'restart-required', step: 'P1', restored: false });
    expect(setup.reports).toEqual([
      { name: 'InjectedFailure', code: 'restoreSwapStepFailed', step: 'P1' },
      { name: 'InjectedFailure', code: 'restoreSwapStepFailed', step: 'close-before-restart' },
    ]);
  });

  it('asks for a restart if closing fails in the rollback, before data/ moves', async () => {
    const setup = fixture({}, { quickCheck: false, closeError: new InjectedFailure() });

    const outcome = await setup.run();

    expect(outcome).toEqual({
      status: 'restart-required',
      step: 'rollback-close',
      restored: false,
    });
    expect(setup.files.log.filter((entry) => entry.startsWith('close'))).toEqual(['close 1']);
    expect(startUpRow(setup.files.fileStat)).toBe('rollback-first');
    expectCompleteData(setup.files.fileStat, 'rollback-first', false);
  });

  it('asks for a restart and closes the connection if P3 cannot delete restore-check.started', async () => {
    const setup = fixture();
    setup.files.failOn('removeFile', CHECK_STARTED);

    const outcome = await setup.run();

    expect(outcome).toEqual({ status: 'restart-required', step: 'P3', restored: true });
    expect(setup.reports).toEqual([
      { name: 'InjectedFailure', code: 'restoreSwapStepFailed', step: 'P3' },
    ]);
    expect(setup.files.log.slice(-2)).toEqual(['removeFile restore-check.started', 'close 1']);
    expect(setup.files.fileStat.lstat(MARKER)).toBeNull();
    expect(setup.files.fileStat.lstat(CHECK_STARTED)).toEqual({ type: 'file', size: 0 });
  });

  it('reports the type of a thrown value that is no Error', async () => {
    const setup = fixture({}, { quickCheck: false });
    setup.database.quickCheck = () => Promise.reject('not an error');

    await setup.run();

    expect(setup.reports[0]).toEqual({ name: 'string', code: 'quick-check', step: 'R12' });
  });
});

describe('swapRestoredData – a crash at any point', () => {
  /** Runs with a crash after `count` mutations and returns the start-up row it left. */
  async function crashAfter(count: number, setup: Setup, behaviour: FakeDatabaseBehaviour) {
    const crash = fixture(setup, behaviour);
    crash.files.crashAfter(count);
    await crash.run();
    return crash.files.fileStat;
  }

  /** How many mutations a run without a crash makes. */
  async function mutationCount(setup: Setup, behaviour: FakeDatabaseBehaviour): Promise<number> {
    const complete = fixture(setup, behaviour);
    await complete.run();
    return complete.files.log.filter((entry) => !/^(open|quick-check|close)/.test(entry)).length;
  }

  interface CrashCase {
    readonly name: string;
    readonly setup: Setup;
    readonly behaviour: FakeDatabaseBehaviour;
    /** The start-up row after 0, 1, 2, … mutations. */
    readonly rows: readonly StartUpRow[];
    readonly passed: boolean;
  }

  const cases: CrashCase[] = [
    {
      name: 'pass with pending.zip',
      setup: {},
      behaviour: {},
      rows: [
        'R11',
        'R11-second',
        'R12',
        'R12',
        'finish-pass',
        'finish-pass',
        'finish-pass',
        'normal',
        'normal',
      ],
      passed: true,
    },
    {
      // ADR-0029: after (b) and before P3 the next start finishes the pass with (c) and P3.
      name: 'pass without pending.zip',
      setup: { pending: false },
      behaviour: {},
      rows: ['R11', 'R11-second', 'R12', 'R12', 'finish-pass', 'finish-pass', 'normal', 'normal'],
      passed: true,
    },
    {
      name: 'pass with the folder fallback',
      setup: { safety: 'folder' },
      behaviour: {},
      rows: ['R11', 'R11-second', 'R12', 'R12', 'finish-pass', 'normal', 'normal'],
      passed: true,
    },
    {
      name: 'rollback',
      setup: {},
      behaviour: { quickCheck: false },
      rows: [
        'R11',
        'R11-second',
        'R12',
        'R12',
        'rollback-first',
        'rollback-second',
        'rollback-finish',
        'rollback-finish',
        'rollback-finish',
        'rollback-finish',
        'normal',
      ],
      passed: false,
    },
  ];

  it.each(cases)('$name: every crash leaves a known row with complete data', async (crashCase) => {
    const { setup, behaviour, rows, passed } = crashCase;
    expect(await mutationCount(setup, behaviour)).toBe(rows.length - 1);

    for (const [count, row] of rows.entries()) {
      const stat = await crashAfter(count, setup, behaviour);
      expect([count, startUpRow(stat)]).toEqual([count, row]);
      expectCompleteData(stat, row, passed);
    }
  });

  it('keeps a safety copy of the old data at every crash point of a pass', async () => {
    for (let count = 0; count <= 8; count += 1) {
      const stat = await crashAfter(count, {}, {});
      const pendingSafe =
        sizeOf(stat, PENDING) === PENDING_ZIP_SIZE || sizeOf(stat, SAFETY) === PENDING_ZIP_SIZE;
      expect([count, pendingSafe]).toEqual([count, true]);
    }
  });

  it('leaves restore-check.started after a crash in the check', async () => {
    // The next R12 sees it and fails the check (`check-crashed`); the full R12 row → rollback
    // path from a crashed check is tested with start-up recovery (ADR-0012 §5).
    const stat = await crashAfter(3, {}, {});
    expect(stat.lstat(CHECK_STARTED)).toEqual({ type: 'file', size: 0 });
  });
});
