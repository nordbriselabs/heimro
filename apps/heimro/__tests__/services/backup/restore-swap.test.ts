import { describe, expect, it } from '@jest/globals';

import { recoverInterruptedRestore } from '../../../services/backup/restore-recovery';
import {
  RestoredConnectionNotClosedError,
  type RestoreCheckFailure,
  type RestoreSwapStep,
} from '../../../services/backup/restore-swap';
import { DocumentGrantsRevokeFailedError } from '../../../services/documents/document-copies';
import {
  CHECK_STARTED,
  cleanUpAfterStart,
  CREATED_AT,
  DAMAGED,
  DATA,
  dataSetAt,
  DISCARD,
  DOCUMENT,
  expectCompleteData,
  FAILED,
  fixture,
  headerWith,
  InjectedFailure,
  INVOICE,
  LOST_PHOTO,
  MARKER,
  PENDING,
  PENDING_ZIP_SIZE,
  PHOTO,
  PHOTO_SIZE,
  PREVIOUS,
  real,
  ROLLBACK,
  SAFETY,
  SAFETY_ZIP_SIZE,
  sizeOf,
  STAGING,
  startUpRow,
  type FakeDatabaseBehaviour,
  type Fixture,
  type Mutation,
  type Setup,
  type StartUpRow,
} from '../../../test-support/fake-restore-swap';

/** A log entry of the fake that renames, creates and deletes nothing. */
const DATABASE_CALL = /^(open|quick-check|write-number|read-header|close) ?/;
const WRITE_NUMBER = `write-number 1 ${CREATED_AT}`;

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
      WRITE_NUMBER,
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

describe('swapRestoredData – emptying document-out/ (ADR-0060 §8, guard 8)', () => {
  const failWithPath = (): never => {
    throw Object.assign(new Error('EIO at /cache/document-out/secret'), { name: '/secret' });
  };
  /** Every kind of end: how the swap is set up, and how it ends. */
  const ENDS: [string, Setup, FakeDatabaseBehaviour, string][] = [
    ['restored', {}, {}, 'restored'],
    ['undone after a failed check', {}, { quickCheck: false }, 'undone'],
    [
      'a connection that stays open',
      {},
      { quickCheck: false, closeError: new RestoredConnectionNotClosedError() },
      'restart-required',
    ],
  ];

  it.each(ENDS)('empties it once, after the last step: %s', async (_label, setup, how, status) => {
    let logAtEmptying: readonly string[] | null = null;
    const { files, run } = fixture(
      {
        ...setup,
        removeDocumentCopies: () => {
          expect(logAtEmptying).toBeNull();
          logAtEmptying = [...files.log];
        },
      },
      how,
    );

    expect((await run()).status).toBe(status);

    expect(logAtEmptying).toEqual(files.log);
  });

  it.each(ENDS)(
    'keeps outcome, steps and files when it fails, and reports the fixed code: %s',
    async (_label, setup, how) => {
      const plain = fixture(setup, how);
      const failing = fixture({ ...setup, removeDocumentCopies: failWithPath }, how);

      expect(await failing.run()).toEqual(await plain.run());

      expect(failing.files.log).toEqual(plain.files.log);
      expect(failing.files.fileStat.snapshot()).toEqual(plain.files.fileStat.snapshot());
      expect(failing.reports).toEqual([
        ...plain.reports,
        {
          name: 'DocumentCopiesCleanupFailedError',
          code: 'documentCopiesCleanupFailed',
          step: 'document-out',
        },
      ]);
    },
  );

  it('reports read access that could not be taken back, too', async () => {
    const { run, reports } = fixture({
      removeDocumentCopies: (reportError) => reportError(new DocumentGrantsRevokeFailedError()),
    });

    expect((await run()).status).toBe('restored');

    expect(reports).toEqual([
      {
        name: 'DocumentGrantsRevokeFailedError',
        code: 'documentGrantsRevokeFailed',
        step: 'document-out-grants',
      },
    ]);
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
      expect(files.log.slice(6)).toEqual([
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
    const mutations = complete.files.log.filter((entry) => !DATABASE_CALL.test(entry));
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

describe('swapRestoredData – whose ZIP it is (ADR-0055 §4)', () => {
  it.each([
    { name: 'a pass', behaviour: {}, status: 'restored' },
    { name: 'a rollback', behaviour: { quickCheck: false }, status: 'undone' },
  ])('$name leaves a pending.zip that is not from this restore', async ({ behaviour, status }) => {
    const { files, run } = fixture({ safety: 'folder', pending: true }, behaviour);

    expect((await run()).status).toBe(status);

    expect(sizeOf(files.fileStat, PENDING)).toBe(PENDING_ZIP_SIZE);
    expect(sizeOf(files.fileStat, SAFETY)).toBe(SAFETY_ZIP_SIZE);
    expect(startUpRow(files.fileStat)).toBe('normal');
  });

  const KEPT = `${DOCUMENT}/backups/safety/kept-${CREATED_AT}.zip`;
  const KEPT_NEXT = `${DOCUMENT}/backups/safety/kept-${CREATED_AT + 1}.zip`;

  it('keeps the safety.zip the user restored from, also after the next cleanup', async () => {
    const { files, run, reports } = fixture({ source: 'safety-zip' });

    expect((await run()).status).toBe('restored');

    expect(files.log.slice(7, 9)).toEqual([
      `rename backups/safety/safety.zip backups/safety/kept-${CREATED_AT}.zip`,
      'rename backups/safety/pending.zip backups/safety/safety.zip',
    ]);
    expect(reports).toEqual([]);
    cleanUpAfterStart(files, CREATED_AT + 1);
    expect(sizeOf(files.fileStat, KEPT)).toBe(SAFETY_ZIP_SIZE);
    expect(sizeOf(files.fileStat, SAFETY)).toBe(PENDING_ZIP_SIZE);
  });

  it('takes the next free number for it, and never replaces a kept ZIP', async () => {
    const { files, run } = fixture({ source: 'safety-zip' });
    files.fileStat.addFile(real(KEPT), 7);

    expect((await run()).status).toBe('restored');

    expect(sizeOf(files.fileStat, KEPT)).toBe(7);
    expect(sizeOf(files.fileStat, KEPT_NEXT)).toBe(SAFETY_ZIP_SIZE);
  });

  it('passes if the picked safety.zip is gone meanwhile', async () => {
    const { files, run } = fixture({ source: 'safety-zip', earlierSafety: false });

    expect((await run()).status).toBe('restored');

    expect(files.fileStat.lstat(KEPT)).toBeNull();
    expect(sizeOf(files.fileStat, SAFETY)).toBe(PENDING_ZIP_SIZE);
  });

  it.each([
    { name: 'the folder fallback', setup: { safety: 'folder' as const }, behaviour: {} },
    { name: 'a rollback', setup: {}, behaviour: { quickCheck: false } },
  ])('leaves the picked safety.zip where it is with $name', async ({ setup, behaviour }) => {
    const { files, run } = fixture({ ...setup, source: 'safety-zip' }, behaviour);

    await run();

    expect(sizeOf(files.fileStat, SAFETY)).toBe(SAFETY_ZIP_SIZE);
    expect(files.fileStat.lstat(KEPT)).toBeNull();
  });

  it('keeps both ZIPs if the app ends between their renames and the next start finishes', async () => {
    const { files, run, reports, marker } = fixture({ source: 'safety-zip' });
    // R11's two renames, restore-check.started, P1, then safety.zip → kept-<ms>.zip.
    files.crashAfter(5);
    await run();
    const stat = files.fileStat;
    expect([KEPT, SAFETY, PENDING].map((path) => sizeOf(stat, path))).toEqual([
      SAFETY_ZIP_SIZE,
      null,
      PENDING_ZIP_SIZE,
    ]);
    expect(startUpRow(stat)).toBe('finish-pass');

    // The next start: it does not know the source, and touches no ZIP.
    files.crashAfter(Number.POSITIVE_INFINITY);
    const started = await recoverInterruptedRestore({
      files,
      readMarker: async () => ({ status: 'valid', marker }),
      now: () => CREATED_AT + 1,
      unreadableHeader: 'refuse',
      keepSnapshots: () => undefined,
      report: (entry) => reports.push(entry),
    });
    expect(started).toEqual({ status: 'restored' });
    expect(startUpRow(stat)).toBe('normal');
    cleanUpAfterStart(files, CREATED_AT + 1);

    expect([KEPT, KEPT_NEXT, SAFETY, PENDING].map((path) => sizeOf(stat, path))).toEqual([
      SAFETY_ZIP_SIZE,
      PENDING_ZIP_SIZE,
      null,
      null,
    ]);
    expect(dataSetAt(stat, DATA)).toBe('restored');
    expect(reports).toHaveLength(1);
  });

  it('deletes nothing if the picked safety.zip cannot be kept', async () => {
    const { files, run } = fixture({ source: 'safety-zip' });
    files.failOn('rename', SAFETY);

    expect(await run()).toEqual({ status: 'restart-required', step: 'P2', restored: true });

    expect(sizeOf(files.fileStat, SAFETY)).toBe(SAFETY_ZIP_SIZE);
    expect(sizeOf(files.fileStat, PENDING)).toBe(PENDING_ZIP_SIZE);
    expect(startUpRow(files.fileStat)).toBe('finish-pass');
  });
});

describe('swapRestoredData – the number of the restore (ADR-0055 §1)', () => {
  const LOG = `${DATA}/home.db-wal`;
  const FAILED_WRITE = {
    name: 'InjectedFailure',
    code: 'restoreSwapStepFailed',
    step: 'R12-number',
  };
  const RESTART = { status: 'restart-required', step: 'R12-number', restored: false };
  const failingWrite = (setup: Setup = {}): Fixture =>
    fixture(setup, { numberError: new InjectedFailure() });

  it('checks everything, writes the number, passes, and only then hands over', async () => {
    const { files, run } = fixture();
    const stat = files.fileStat;
    let photosChecked = false;
    const { log } = files;
    const push = log.push.bind(log);
    log.push = (entry) => {
      if (entry === WRITE_NUMBER) {
        photosChecked = [PHOTO, INVOICE].every((path) =>
          stat.calls.includes(`lstat ${DATA}/files/${path}`),
        );
      }
      return push(entry);
    };

    const outcome = await run().then((result) => {
      push('handed over');
      return result;
    });

    expect(outcome).toEqual({ status: 'restored', connection: { id: 1 } });
    expect(photosChecked).toBe(true);
    const order = [
      'quick-check 1',
      WRITE_NUMBER,
      'rename data.previous data.discard',
      'rename backups/safety/pending.zip backups/safety/safety.zip',
      'removeFile restore.json',
      'removeFile restore-check.started',
      'handed over',
    ];
    expect(log.filter((entry) => order.includes(entry))).toEqual(order);
    // The same connection all the way: never closed, never opened again.
    expect(log.filter((entry) => /^(open|close)/.test(entry))).toEqual(['open']);
  });

  it('writes no number if the check fails', async () => {
    const { files, run } = fixture({}, { quickCheck: false });

    await run();

    expect(files.log).not.toContain(WRITE_NUMBER);
  });

  it.each([
    { name: 'no log', log: null },
    { name: 'an empty log', log: 0 },
  ])('rolls back a write that surely did not land: $name', async ({ log }) => {
    const { files, run, reports } = failingWrite();
    if (log !== null) files.fileStat.addFile(real(`${STAGING}/home.db-wal`), log);

    expect(await run()).toEqual({ status: 'undone', check: 'number' });

    // Closed first, then read, and only then the marker is renamed.
    expect(files.log.slice(5)).toEqual([
      WRITE_NUMBER,
      'close 1',
      'read-header data/home.db',
      'rename restore.json restore-rollback.json',
      'rename data data.failed',
      'rename data.previous data',
      'removeDirectory data.failed',
      'removeFile backups/safety/pending.zip',
      'removeFile restore-check.started',
      'removeFile restore-rollback.json',
    ]);
    expect(dataSetAt(files.fileStat, DATA)).toBe('old');
    expect(startUpRow(files.fileStat)).toBe('normal');
    expect(reports).toEqual([
      FAILED_WRITE,
      { name: 'InjectedFailure', code: 'number', step: 'R12' },
    ]);
  });

  it.each<{ readonly name: string; readonly change: (files: Fixture['files']) => void }>([
    {
      name: 'the commit landed and the close brought it into the file',
      change: (files) => (files.databaseHeader = headerWith(CREATED_AT)),
    },
    {
      name: 'the log is not empty although the close reported no error',
      change: (files) => files.fileStat.addFile(real(`${STAGING}/home.db-wal`), 4152),
    },
  ])('renames nothing and asks for a restart if $name', async ({ change }) => {
    const { files, run, reports } = failingWrite();
    change(files);

    expect(await run()).toEqual(RESTART);

    expect(files.log.slice(5)).toEqual([WRITE_NUMBER, 'close 1', 'read-header data/home.db']);
    expect(startUpRow(files.fileStat)).toBe('R12');
    expectCompleteData(files.fileStat, 'R12', true);
    expect(sizeOf(files.fileStat, PENDING)).toBe(PENDING_ZIP_SIZE);
    expect(reports).toEqual([FAILED_WRITE]);
  });

  it.each<{ readonly name: string; readonly change: (files: Fixture['files']) => void }>([
    {
      name: 'the header',
      change: (files) => (files.databaseHeader = new InjectedFailure()),
    },
    {
      name: 'the size of the log',
      change: (files) => files.fileStat.failOn('lstat', LOG, new InjectedFailure()),
    },
  ])('asks for a restart if $name cannot be read', async ({ change }) => {
    const { files, run, reports } = failingWrite();
    change(files);

    expect(await run()).toEqual(RESTART);

    expect(startUpRow(files.fileStat)).toBe('R12');
    expect(reports).toEqual([FAILED_WRITE, { ...FAILED_WRITE, step: 'R12-read-number' }]);
  });

  it('asks for a restart if something else than a file sits at the name of the log', async () => {
    const { files, run } = failingWrite();
    files.fileStat.addDirectory(real(`${STAGING}/home.db-wal`));

    expect(await run()).toEqual(RESTART);
  });

  it('reads nothing while the connection may still be open', async () => {
    const { files, run, reports } = fixture(
      {},
      { numberError: new InjectedFailure(), closeError: new InjectedFailure() },
    );

    expect(await run()).toEqual({ ...RESTART, connectionMayBeOpen: true });

    expect(files.log.slice(5)).toEqual([WRITE_NUMBER, 'close 1']);
    expect(startUpRow(files.fileStat)).toBe('R12');
    expect(reports).toEqual([FAILED_WRITE, { ...FAILED_WRITE, step: 'close-before-restart' }]);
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

describe('swapRestoredData – data/ cannot be renamed (#396)', () => {
  const RENAME_FAILED = {
    name: 'InjectedFailure',
    code: 'restoreSwapStepFailed',
    step: 'R11-previous',
  };
  const RESTART = { status: 'restart-required', step: 'R11-previous', restored: false };

  /** Makes the rename of `data/` throw after `meanwhile` changed the folder. */
  function failRename({ files }: Fixture, meanwhile: () => void): void {
    const { rename } = files;
    files.rename = (from, to) => {
      if (from !== DATA) return rename(from, to);
      meanwhile();
      throw new InjectedFailure();
    };
  }

  it.each(['zip', 'folder'] as const)(
    'takes the marker back, then deletes what this restore wrote (safety: %s)',
    async (safety) => {
      const setup = fixture({ safety });
      setup.files.failOn('rename', DATA);

      expect(await setup.run()).toEqual({ status: 'undone', check: null });

      expect(setup.files.log).toEqual([
        'rename data data.previous',
        'removeFile restore.json',
        ...(safety === 'zip' ? ['removeFile backups/safety/pending.zip'] : []),
        'removeDirectory restore-staging',
      ]);
      const stat = setup.files.fileStat;
      expect(startUpRow(stat)).toBe('normal');
      expect([dataSetAt(stat, DATA), dataSetAt(stat, STAGING)]).toEqual(['old', 'missing']);
      expect(stat.lstat(PENDING)).toBeNull();
      expect(sizeOf(stat, SAFETY)).toBe(SAFETY_ZIP_SIZE);
      expect(setup.reports).toEqual([RENAME_FAILED]);
    },
  );

  it('leaves a pending.zip that is not from this restore', async () => {
    const setup = fixture({ safety: 'folder', pending: true });
    setup.files.failOn('rename', DATA);

    expect(await setup.run()).toEqual({ status: 'undone', check: null });

    expect(sizeOf(setup.files.fileStat, PENDING)).toBe(PENDING_ZIP_SIZE);
    expect(setup.files.fileStat.lstat(STAGING)).toBeNull();
  });

  it.each([
    { mutation: 'removeFile', path: PENDING, gone: STAGING, step: 'undo-pending-zip' },
    { mutation: 'removeDirectory', path: STAGING, gone: PENDING, step: 'undo-delete-staging' },
  ] as const)(
    'is undone all the same if $path cannot be deleted, and only reports it',
    async ({ mutation, path, gone, step }) => {
      const setup = fixture();
      setup.files.failOn('rename', DATA);
      setup.files.failOn(mutation, path);

      expect(await setup.run()).toEqual({ status: 'undone', check: null });

      const stat = setup.files.fileStat;
      expect(stat.lstat(path)).not.toBeNull();
      expect(stat.lstat(gone)).toBeNull();
      expect(dataSetAt(stat, DATA)).toBe('old');
      expect(setup.reports).toEqual([RENAME_FAILED, { ...RENAME_FAILED, step }]);
    },
  );

  it('leaves the old data and a known row wherever the app ends, for the cleanup to finish', async () => {
    for (const [landed, row] of (['R11', 'normal', 'normal', 'normal'] as const).entries()) {
      const setup = fixture();
      setup.files.crashAfter(landed);
      failRename(setup, () => undefined);

      await setup.run();

      const stat = setup.files.fileStat;
      expect([landed, startUpRow(stat)]).toEqual([landed, row]);
      expect(dataSetAt(stat, DATA)).toBe('old');
      if (row === 'R11') continue;
      setup.files.crashAfter(Number.POSITIVE_INFINITY);
      cleanUpAfterStart(setup.files, CREATED_AT + 1);
      expect([dataSetAt(stat, DATA), dataSetAt(stat, STAGING)]).toEqual(['old', 'missing']);
      expect([sizeOf(stat, PENDING), sizeOf(stat, SAFETY)]).toEqual([null, SAFETY_ZIP_SIZE]);
    }
  });

  it('keeps the marker if the rename landed although it reported a failure', async () => {
    const setup = fixture();
    const stat = setup.files.fileStat;
    failRename(setup, () => stat.move(real(DATA), real(PREVIOUS)));

    expect(await setup.run()).toEqual(RESTART);

    expect(setup.files.log).toEqual([]);
    expect(startUpRow(stat)).toBe('R11-second');
    expectCompleteData(stat, 'R11-second', false);
    expect(setup.reports).toEqual([
      RENAME_FAILED,
      { name: 'RestoreSwapPathRefusedError', code: 'restoreSwapStepFailed', step: 'undo-marker' },
    ]);
  });

  type Stat = Fixture['files']['fileStat'];
  it.each<[string, (stat: Stat) => void]>([
    ['data.previous/ is there next to data/', (stat) => stat.addDirectory(real(PREVIOUS))],
    ['restore-staging/ is missing', (stat) => stat.remove(real(STAGING))],
    [
      'data/ is a link now',
      (stat) => {
        stat.move(real(DATA), '/elsewhere/data');
        stat.addSymlink(real(DATA), '/elsewhere/data');
      },
    ],
    ['the marker is missing', (stat) => stat.remove(real(MARKER))],
    ['lstat of data/ fails', (stat) => stat.failOn('lstat', DATA, new InjectedFailure())],
    ['realpath of data/ fails', (stat) => stat.failOn('realpath', DATA, new InjectedFailure())],
    ['lstat of data.previous/ fails', (s) => s.failOn('lstat', PREVIOUS, new InjectedFailure())],
    ['realpath of the staging fails', (s) => s.failOn('realpath', STAGING, new InjectedFailure())],
  ])('deletes nothing if the state is unclear: %s', async (_name, change) => {
    const setup = fixture();
    failRename(setup, () => change(setup.files.fileStat));

    expect(await setup.run()).toEqual(RESTART);

    expect(setup.files.log).toEqual([]);
    expect(setup.reports).toHaveLength(2);
    expect(setup.reports[1]).toMatchObject({ step: 'undo-marker' });
  });

  it('asks for a restart if the marker cannot be deleted either', async () => {
    const setup = fixture();
    setup.files.failOn('rename', DATA);
    setup.files.failOn('removeFile', MARKER);

    expect(await setup.run()).toEqual(RESTART);

    expect(startUpRow(setup.files.fileStat)).toBe('R11');
    expectCompleteData(setup.files.fileStat, 'R11', false);
    expect(setup.reports).toEqual([RENAME_FAILED, { ...RENAME_FAILED, step: 'undo-marker' }]);
  });
});

describe('swapRestoredData – restore-staging/ cannot be renamed (#407)', () => {
  const RENAME_FAILED = {
    name: 'InjectedFailure',
    code: 'restoreSwapStepFailed',
    step: 'R11-staging',
  };
  const RESTART = { status: 'restart-required', step: 'R11-staging', restored: false };
  type Stat = Fixture['files']['fileStat'];

  /** Makes the rename of `restore-staging/` throw after `meanwhile` changed the folder. */
  function failRename({ files }: Fixture, meanwhile: (stat: Stat) => void): void {
    const { rename } = files;
    files.rename = (from, to) => {
      if (from !== STAGING) return rename(from, to);
      meanwhile(files.fileStat);
      throw new InjectedFailure();
    };
  }

  it('puts the old data back, then takes the marker back and deletes what it wrote', async () => {
    const setup = fixture();
    setup.files.failOn('rename', STAGING);

    expect(await setup.run()).toEqual({ status: 'undone', check: null });

    expect(setup.files.log).toEqual([
      'rename data data.previous',
      'rename restore-staging data',
      'rename data.previous data',
      'removeFile restore.json',
      'removeFile backups/safety/pending.zip',
      'removeDirectory restore-staging',
    ]);
    const stat = setup.files.fileStat;
    expect(startUpRow(stat)).toBe('normal');
    expect([dataSetAt(stat, DATA), dataSetAt(stat, STAGING)]).toEqual(['old', 'missing']);
    expect(sizeOf(stat, SAFETY)).toBe(SAFETY_ZIP_SIZE);
    expect(setup.reports).toEqual([RENAME_FAILED]);
  });

  it('leaves the old data whole wherever the app ends', async () => {
    const rows = ['R11', 'R11-second', 'R11', 'normal', 'normal', 'normal'] as const;
    for (const [landed, row] of rows.entries()) {
      const setup = fixture();
      setup.files.crashAfter(landed);
      failRename(setup, () => undefined);

      await setup.run();

      expect([landed, startUpRow(setup.files.fileStat)]).toEqual([landed, row]);
      expectCompleteData(setup.files.fileStat, row, false);
    }
  });

  it.each<[string, (stat: Stat) => void]>([
    ['the rename landed', (stat) => stat.move(real(STAGING), real(DATA))],
    ['the staging is gone', (stat) => stat.remove(real(STAGING))],
    ['something sits at data/', (stat) => stat.addDirectory(real(DATA))],
    ['the marker is missing', (stat) => stat.remove(real(MARKER))],
    ['lstat of data/ fails', (stat) => stat.failOn('lstat', DATA, new InjectedFailure())],
    ['the old data is unclear', (s) => s.failOn('realpath', PREVIOUS, new InjectedFailure())],
  ])('moves and deletes nothing if the state is unclear: %s', async (_label, change) => {
    const setup = fixture();
    failRename(setup, change);

    expect(await setup.run()).toEqual(RESTART);

    expect(setup.files.log).toEqual(['rename data data.previous']);
    expect(dataSetAt(setup.files.fileStat, PREVIOUS)).toBe('old');
    expect(setup.reports[0]).toEqual(RENAME_FAILED);
    expect(setup.reports[1]).toMatchObject({ step: 'undo-previous' });
  });

  it('asks for a restart if the old data cannot be put back, with both data sets whole', async () => {
    const setup = fixture();
    setup.files.failOn('rename', STAGING);
    setup.files.failOn('rename', PREVIOUS);

    expect(await setup.run()).toEqual(RESTART);

    expect(startUpRow(setup.files.fileStat)).toBe('R11-second');
    expectCompleteData(setup.files.fileStat, 'R11-second', false);
    expect(setup.reports).toEqual([RENAME_FAILED, { ...RENAME_FAILED, step: 'undo-previous' }]);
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
    { name: 'P1', mutation: 'rename', path: PREVIOUS, step: 'P1', restored: true, row: 'R12' },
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
    // Without a marker this is a normal start, whose cleanup sets the staging aside.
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

    expect(outcome).toEqual({
      status: 'restart-required',
      step: 'P1',
      restored: true,
      connectionMayBeOpen: true,
    });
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
      connectionMayBeOpen: true,
    });
    expect(setup.files.log.filter((entry) => entry.startsWith('close'))).toEqual(['close 1']);
    expect(startUpRow(setup.files.fileStat)).toBe('rollback-first');
    expectCompleteData(setup.files.fileStat, 'rollback-first', false);
  });

  it('moves no folder if a failed open could not show its connection closed', async () => {
    // Closing it later would delete `data/home.db-wal` by its path: then the old data's.
    const setup = fixture({}, { openError: new RestoredConnectionNotClosedError() });

    expect(await setup.run()).toEqual({
      status: 'restart-required',
      step: 'rollback-close',
      restored: false,
      connectionMayBeOpen: true,
    });
    expect(setup.files.log.at(-1)).toBe('rename restore.json restore-rollback.json');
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
    return complete.files.log.filter((entry) => !DATABASE_CALL.test(entry)).length;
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
    // Its name still leads the next start to the repair, which asks the latch first (ADR-0046 §5).
    const stat = await crashAfter(3, {}, {});
    expect(stat.lstat(CHECK_STARTED)).toEqual({ type: 'file', size: 0 });
  });
});
