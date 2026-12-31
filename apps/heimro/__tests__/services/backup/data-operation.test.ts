import { describe, expect, it, jest } from '@jest/globals';

import { i18n } from '../../../i18n';
import { createDataLock } from '../../../services/backup/data-lock';
import {
  blockedMessageKeys,
  runDataOperation,
  type DataOperationKind,
} from '../../../services/backup/data-operation';
import {
  EntryNotAFileError,
  LeftoverCleanupFailedError,
} from '../../../services/backup/leftover-cleanup';
import { START_CLEANUP_GUARD_FILE } from '../../../services/backup/start-cleanup-guard';
import { holdRestoreRecoveryFailed } from '../../../services/database/hold-restore-recovery-failed';
import {
  heldDatabase,
  holdDatabase,
  type SlotScope,
} from '../../../services/database/live-database-slot';
import type { StartedDatabase, SyncDatabase } from '../../../services/database/start-database';
import {
  createFakeLeftoverFiles,
  FAKE_DOCUMENT_DIRECTORY,
  type FakeLeftoverFiles,
} from '../../../test-support/fake-leftover-files';
import { storedZip } from '../../../test-support/stored-zip';

const PENDING_ZIP = `${FAKE_DOCUMENT_DIRECTORY}/backups/safety/pending.zip`;
const GUARD_FILE = `${FAKE_DOCUMENT_DIRECTORY}/${START_CLEANUP_GUARD_FILE}`;
/** Stands in for the guard's JSON record; its bytes only show whether the file was kept. */
const GUARD_RECORD = new Uint8Array([123, 125]);

function optionsFor(files: FakeLeftoverFiles, kind: DataOperationKind = 'backup') {
  return {
    kind,
    lock: createDataLock(),
    heldStart: () => undefined,
    cleanup: {
      files,
      now: () => 1_000,
      reportError: () => undefined,
      snapshotWritesSettled: () => true,
    },
  };
}

describe('runDataOperation', () => {
  it('runs the operation after the leftover cleanup', async () => {
    const files = createFakeLeftoverFiles();
    files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/backup-work/database.sqlite`);
    let seen: readonly string[] = [];

    const outcome = await runDataOperation(optionsFor(files), async () => {
      seen = files.entries();
      return 'backed up';
    });

    expect(outcome).toEqual({ status: 'done', value: 'backed up' });
    expect(seen).toEqual([]);
  });

  it.each(['restore.json', 'restore-rollback.json'])(
    'starts nothing while %s exists and keeps pending.zip',
    async (marker) => {
      const files = createFakeLeftoverFiles();
      files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/${marker}`);
      files.addFile(PENDING_ZIP, new Uint8Array([9]));
      const operation = jest.fn(async () => 'backed up');

      const outcome = await runDataOperation(optionsFor(files), operation);

      expect(outcome).toEqual({ status: 'restart-required' });
      expect(operation).not.toHaveBeenCalled();
      expect(files.bytesOf(PENDING_ZIP)).toEqual(new Uint8Array([9]));
    },
  );

  describe('after a start next to a marker that cannot be deleted (#430)', () => {
    const heldStart = (): StartedDatabase => ({
      status: {
        kind: 'failed',
        reason: 'unexpected',
        restartRequired: false,
        storageFull: false,
        bytesNeeded: null,
      },
      connection: null,
      dataFolder: 'ready',
      toleratedMarkers: ['restore.json'],
    });
    const deviceWith = (...names: readonly string[]): FakeLeftoverFiles => {
      const files = createFakeLeftoverFiles();
      for (const name of ['data/home.db', 'backup-work/database.sqlite', ...names]) {
        files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/${name}`);
      }
      files.addFile(PENDING_ZIP);
      return files;
    };

    it('runs a backup after the cleanup, and the marker stays', async () => {
      const files = deviceWith('restore.json');

      const outcome = await runDataOperation(
        { ...optionsFor(files), heldStart },
        async () => 'backed up',
      );

      expect(outcome).toEqual({ status: 'done', value: 'backed up' });
      expect(files.entries()).toContain('restore.json');
      expect(files.entries()).not.toContain('backup-work');
    });

    it.each([
      ['the marker is there', ['restore.json']],
      // A new restore would write one with the name this start tolerates.
      ['the marker is gone by now', []],
    ])('starts no restore and touches nothing: %s', async (_label, names) => {
      const files = deviceWith(...names);
      const before = files.entries();
      const operation = jest.fn(async () => 'restored');
      const reported: LeftoverCleanupFailedError[] = [];
      const options = optionsFor(files, 'restore');
      const cleanup = {
        ...options.cleanup,
        reportError: (error: LeftoverCleanupFailedError) => reported.push(error),
      };

      expect(await runDataOperation({ ...options, cleanup, heldStart }, operation)).toEqual({
        status: 'cleanup-failed',
        code: 'leftoverCleanupFailed',
        failedSteps: ['restore-marker'],
      });
      expect(operation).not.toHaveBeenCalled();
      expect(files.entries()).toEqual(before);
      expect(reported.map(({ step }) => step)).toEqual(['restore-marker']);
    });

    it.each(['restore-rollback.json', 'data.previous/home.db'])(
      'starts nothing next to a rest that start did not see: %s',
      async (other) => {
        const files = deviceWith('restore.json', other);
        const before = files.entries();

        expect(
          await runDataOperation({ ...optionsFor(files), heldStart }, async () => 'backed up'),
        ).toEqual({ status: 'restart-required' });
        expect(files.entries()).toEqual(before);
      },
    );

    it.each([
      ['alone', ['data.previous'], ['data-previous']],
      ['with a marker', ['data.previous', 'restore.json'], ['data-previous', 'restore-marker']],
    ])(
      'runs a backup but no restore next to a data.previous/ that cannot be set aside, %s',
      async (_label, toleratedMarkers, failedSteps) => {
        const files = deviceWith('data.previous/home.db', ...toleratedMarkers.slice(1));
        const held = { heldStart: () => ({ ...heldStart(), toleratedMarkers }) };
        const before = files.entries();
        const operation = jest.fn(async () => 'done');

        expect(
          await runDataOperation({ ...optionsFor(files, 'restore'), ...held }, operation),
        ).toEqual({ status: 'cleanup-failed', code: 'leftoverCleanupFailed', failedSteps });
        expect(operation).not.toHaveBeenCalled();
        expect(files.entries()).toEqual(before);

        expect(await runDataOperation({ ...optionsFor(files), ...held }, operation)).toEqual({
          status: 'done',
          value: 'done',
        });
        expect(files.entries()).toEqual(
          expect.arrayContaining(['data.previous/home.db', ...toleratedMarkers]),
        );
      },
    );
  });

  it.each([
    ['backup', true, true, { status: 'done', value: 'ran' }],
    [
      'restore',
      true,
      true,
      {
        status: 'cleanup-failed',
        code: 'leftoverCleanupFailed',
        failedSteps: ['restore-check-started'],
      },
    ],
    ['backup', false, false, { status: 'done', value: 'ran' }],
    ['restore', false, false, { status: 'done', value: 'ran' }],
  ] as const)(
    'before a %s, next to a named connection and restartRequired %s, keeps restore-check.started: %s (#459)',
    async (kind, restartRequired, isKept, outcome) => {
      const files = createFakeLeftoverFiles();
      files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/restore-check.started`);
      const heldStart = (): StartedDatabase => ({
        status: {
          kind: 'failed',
          reason: 'rollback-failed',
          restartRequired,
          storageFull: false,
          bytesNeeded: null,
        },
        connection: { database: {} as SyncDatabase, close: () => undefined },
        dataFolder: 'ready',
      });

      expect(
        await runDataOperation({ ...optionsFor(files, kind), heldStart }, async () => 'ran'),
      ).toEqual(outcome);

      expect(files.entries().includes('restore-check.started')).toBe(isKept);
    },
  );

  it.each(['backup', 'restore'] as const)(
    'starts no %s and keeps restore-staging/ while data/ is missing (#390)',
    async (kind) => {
      const files = createFakeLeftoverFiles();
      files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/restore-staging/home.db`);
      files.addFile(PENDING_ZIP);
      files.addFile(GUARD_FILE, GUARD_RECORD);
      const before = files.entries();
      const operation = jest.fn(async () => kind);

      expect(await runDataOperation(optionsFor(files, kind), operation)).toEqual({
        status: 'cleanup-failed',
        code: 'leftoverCleanupFailed',
        failedSteps: ['restore-staging'],
      });
      expect(operation).not.toHaveBeenCalled();
      expect(files.entries()).toEqual(before);
    },
  );

  it('starts nothing when the cleanup fails', async () => {
    const files = createFakeLeftoverFiles();
    files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/backup-work/database.sqlite`);
    files.failOn('removeDirectory', `${FAKE_DOCUMENT_DIRECTORY}/backup-work`);
    const operation = jest.fn(async () => 'backed up');

    const outcome = await runDataOperation(optionsFor(files), operation);

    expect(outcome).toEqual({
      status: 'cleanup-failed',
      code: 'leftoverCleanupFailed',
      failedSteps: ['backup-work'],
    });
    expect(operation).not.toHaveBeenCalled();
  });

  it('runs the backup when an orphaned snapshot partial cannot be removed, and reports it', async () => {
    const files = createFakeLeftoverFiles();
    const partial = `${FAKE_DOCUMENT_DIRECTORY}/snapshots/pre-migration-1-2-1000.db.partial`;
    files.addFile(partial);
    files.failOn('removeFile', partial);
    const reported: unknown[] = [];
    const options = optionsFor(files);

    const outcome = await runDataOperation(
      { ...options, cleanup: { ...options.cleanup, reportError: (error) => reported.push(error) } },
      async () => 'backed up',
    );

    expect(outcome).toEqual({ status: 'done', value: 'backed up' });
    expect(reported).toEqual([expect.objectContaining({ step: 'snapshot-partial' })]);
    expect((reported[0] as Error).message).not.toContain('/');
  });

  it.each(['backup', 'restore'] as const)(
    'runs the %s when the guard file of the start repair cannot be deleted (ADR-0046 §3)',
    async (kind) => {
      const files = createFakeLeftoverFiles();
      const guard = `${FAKE_DOCUMENT_DIRECTORY}/restore-recovery.started`;
      files.addFile(guard);
      files.failOn('removeFile', guard);
      const reported: LeftoverCleanupFailedError[] = [];
      const options = optionsFor(files, kind);

      const outcome = await runDataOperation(
        {
          ...options,
          cleanup: { ...options.cleanup, reportError: (error) => reported.push(error) },
        },
        async () => kind,
      );

      expect(outcome).toEqual({ status: 'done', value: kind });
      expect(reported.map((error) => error.step)).toEqual(['restore-recovery-guard']);
    },
  );

  it.each([
    ['restore-staging', 'restore-staging'],
    ['data.discard', 'data-discard'],
    ['data.failed', 'data-failed'],
  ])(
    'runs a backup but no restore while %s/ stays next to data/ (#407)',
    async (folder, failedStep) => {
      for (const kind of ['backup', 'restore'] as const) {
        const files = createFakeLeftoverFiles();
        files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/data/home.db`, new Uint8Array([1]));
        files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/${folder}/home.db`);
        files.failOn('rename', `${FAKE_DOCUMENT_DIRECTORY}/${folder}`);
        const before = files.entries();
        const operation = jest.fn(async () => kind);

        const outcome = await runDataOperation(optionsFor(files, kind), operation);

        expect(outcome).toEqual(
          kind === 'backup'
            ? { status: 'done', value: kind }
            : {
                status: 'cleanup-failed',
                code: 'leftoverCleanupFailed',
                failedSteps: [failedStep],
              },
        );
        expect(operation).toHaveBeenCalledTimes(kind === 'backup' ? 1 : 0);
        expect(files.entries()).toEqual(before);
      }
    },
  );

  // The backup never looks at them; the restore ends in R8 (`safety-backup.test.ts`).
  it.each(['backup', 'restore'] as const)(
    'runs the %s when neither pending ZIP can be renamed, and keeps both (ADR-0055 §4)',
    async (kind) => {
      const files = createFakeLeftoverFiles();
      const reported: LeftoverCleanupFailedError[] = [];
      for (const path of [PENDING_ZIP, `${PENDING_ZIP}.partial`]) {
        files.addFile(path, storedZip());
        files.failOn('rename', path);
      }
      const before = files.entries();
      const options = optionsFor(files, kind);

      const outcome = await runDataOperation(
        {
          ...options,
          cleanup: { ...options.cleanup, reportError: (error) => reported.push(error) },
        },
        async () => kind,
      );

      expect(outcome).toEqual({ status: 'done', value: kind });
      expect(reported.map(({ step }) => step)).toEqual(['pending-zip-partial', 'pending-zip']);
      expect(files.entries()).toEqual(before);
    },
  );

  it.each(['backup', 'restore'] as const)(
    'runs the %s next to a data.damaged-<ms>/ folder nobody can read (ADR-0055 §4)',
    async (kind) => {
      const files = createFakeLeftoverFiles();
      const damaged = `${FAKE_DOCUMENT_DIRECTORY}/data.damaged-1000`;
      files.addFile(`${damaged}/home.db`);
      for (const operation of ['kind', 'list', 'size', 'readEnd'] as const) {
        files.failOn(operation, damaged);
      }
      files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/data/home.db`, new Uint8Array([1]));
      files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/data.discard/home.db`);

      const outcome = await runDataOperation(optionsFor(files, kind), async () => kind);

      expect(outcome).toEqual({ status: 'done', value: kind });
      expect(files.entries()).toEqual([
        'data',
        'data.damaged-1000',
        'data.damaged-1000/home.db',
        'data.damaged-1001',
        'data.damaged-1001/home.db',
        'data/home.db',
      ]);
    },
  );

  it.each(['backup', 'restore'] as const)(
    'runs no %s and touches nothing next to a rest of a restore without the data (#393)',
    async (kind) => {
      const files = createFakeLeftoverFiles();
      files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/data/files/photo/a.jpg`);
      files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/data.discard/home.db`);
      files.addFile(PENDING_ZIP, storedZip());
      const before = files.entries();
      const operation = jest.fn(async () => kind);

      const outcome = await runDataOperation(optionsFor(files, kind), operation);

      expect(outcome).toMatchObject({ status: 'cleanup-failed', failedSteps: ['data-discard'] });
      expect(operation).not.toHaveBeenCalled();
      expect(files.entries()).toEqual(before);
    },
  );

  it('passes every cleanup error on to the caller’s reportError', async () => {
    const files = createFakeLeftoverFiles();
    files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/backup-work/database.sqlite`);
    files.failOn('removeDirectory', `${FAKE_DOCUMENT_DIRECTORY}/backup-work`);
    const reported: unknown[] = [];
    const options = optionsFor(files);

    await runDataOperation(
      { ...options, cleanup: { ...options.cleanup, reportError: (error) => reported.push(error) } },
      async () => 'backed up',
    );

    expect(reported).toEqual([expect.any(LeftoverCleanupFailedError)]);
  });

  it('holds the lock until the operation has settled', async () => {
    const files = createFakeLeftoverFiles();
    const options = optionsFor(files);
    let release: () => void = () => undefined;
    const running = runDataOperation(
      options,
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    await Promise.resolve();

    expect(options.lock.isBusy()).toBe(true);
    release();
    await running;
    expect(options.lock.isBusy()).toBe(false);
  });

  it('blocks writes while a restore runs, from the leftover cleanup on, and frees them after (R0)', async () => {
    const files = createFakeLeftoverFiles();
    const options = optionsFor(files, 'restore');
    let blockedDuringCleanup = false;
    const blockedDuringOperation: boolean[] = [];

    const outcome = await runDataOperation(
      {
        ...options,
        cleanup: {
          ...options.cleanup,
          snapshotWritesSettled: () => {
            blockedDuringCleanup = options.lock.writesBlocked();
            return true;
          },
        },
      },
      async () => {
        blockedDuringOperation.push(options.lock.writesBlocked());
        return 'restored';
      },
    );

    expect(outcome).toEqual({ status: 'done', value: 'restored' });
    expect(blockedDuringCleanup).toBe(true);
    expect(blockedDuringOperation).toEqual([true]);
    expect(options.lock.writesBlocked()).toBe(false);
  });

  it('never blocks writes during a backup', async () => {
    const options = optionsFor(createFakeLeftoverFiles(), 'backup');
    const blockedDuringOperation: boolean[] = [];

    await runDataOperation(options, async () => {
      blockedDuringOperation.push(options.lock.writesBlocked());
    });

    expect(blockedDuringOperation).toEqual([false]);
  });

  it('passes an error of the operation on and releases the lock', async () => {
    const options = optionsFor(createFakeLeftoverFiles());
    const error = new Error('write failed');

    await expect(runDataOperation(options, () => Promise.reject(error))).rejects.toBe(error);
    expect(options.lock.isBusy()).toBe(false);
  });
});

describe('runDataOperation and the start cleanup guard (ADR-0025 §5)', () => {
  /** Runs a backup that records which entries it saw and what was reported. */
  async function runRecording(files: FakeLeftoverFiles) {
    const reported: LeftoverCleanupFailedError[] = [];
    const options = optionsFor(files);
    let seen: readonly string[] | null = null;
    const outcome = await runDataOperation(
      { ...options, cleanup: { ...options.cleanup, reportError: (error) => reported.push(error) } },
      async () => {
        seen = files.entries();
        return 'backed up';
      },
    );
    return { outcome, reported, seen };
  }

  it.each(['backup', 'restore'] as const)(
    'deletes the guard file after a done cleanup, before the %s runs',
    async (kind) => {
      const files = createFakeLeftoverFiles();
      files.addFile(GUARD_FILE, GUARD_RECORD);
      let seen: readonly string[] = [];

      const outcome = await runDataOperation(optionsFor(files, kind), async () => {
        seen = files.entries();
        return kind;
      });

      expect(outcome).toEqual({ status: 'done', value: kind });
      expect(seen).toEqual([]);
    },
  );

  it('deletes the guard file when the cleanup only reported an error', async () => {
    const files = createFakeLeftoverFiles();
    const partial = `${FAKE_DOCUMENT_DIRECTORY}/snapshots/pre-migration-1-2-1000.db.partial`;
    files.addFile(partial);
    files.failOn('removeFile', partial);
    files.addFile(GUARD_FILE, GUARD_RECORD);

    const { outcome, reported, seen } = await runRecording(files);

    expect(outcome).toEqual({ status: 'done', value: 'backed up' });
    expect(reported.map((error) => error.step)).toEqual(['snapshot-partial']);
    expect(seen).not.toContain(START_CLEANUP_GUARD_FILE);
  });

  it('keeps the guard file when a restore marker exists', async () => {
    const files = createFakeLeftoverFiles();
    files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/restore.json`);
    files.addFile(GUARD_FILE, GUARD_RECORD);

    const outcome = await runDataOperation(optionsFor(files), async () => 'backed up');

    expect(outcome).toEqual({ status: 'restart-required' });
    expect(files.bytesOf(GUARD_FILE)).toEqual(GUARD_RECORD);
  });

  it('keeps the guard file when the cleanup fails', async () => {
    const files = createFakeLeftoverFiles();
    files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/backup-work/database.sqlite`);
    files.failOn('removeDirectory', `${FAKE_DOCUMENT_DIRECTORY}/backup-work`);
    files.addFile(GUARD_FILE, GUARD_RECORD);

    const outcome = await runDataOperation(optionsFor(files), async () => 'backed up');

    expect(outcome).toMatchObject({ status: 'cleanup-failed', failedSteps: ['backup-work'] });
    expect(files.bytesOf(GUARD_FILE)).toEqual(GUARD_RECORD);
  });

  it('runs the operation and reports nothing when there is no guard file', async () => {
    const { outcome, reported } = await runRecording(createFakeLeftoverFiles());

    expect(outcome).toEqual({ status: 'done', value: 'backed up' });
    expect(reported).toEqual([]);
  });

  it('never deletes a folder at the guard name, reports it and still runs the operation', async () => {
    const files = createFakeLeftoverFiles();
    files.addFile(`${GUARD_FILE}/kept.txt`, new Uint8Array([7]));

    const { outcome, reported, seen } = await runRecording(files);

    expect(outcome).toEqual({ status: 'done', value: 'backed up' });
    expect(seen).toEqual([START_CLEANUP_GUARD_FILE, `${START_CLEANUP_GUARD_FILE}/kept.txt`]);
    expect(reported).toEqual([expect.objectContaining({ step: 'start-cleanup-guard' })]);
    expect(reported[0]?.cause).toBeInstanceOf(EntryNotAFileError);
  });

  it.each(['kind', 'removeFile'] as const)(
    'keeps the guard file when %s fails, reports it and still runs the operation',
    async (operation) => {
      const files = createFakeLeftoverFiles();
      files.addFile(GUARD_FILE, GUARD_RECORD);
      files.failOn(operation, GUARD_FILE);

      const { outcome, reported } = await runRecording(files);

      expect(outcome).toEqual({ status: 'done', value: 'backed up' });
      expect(files.bytesOf(GUARD_FILE)).toEqual(GUARD_RECORD);
      expect(reported).toEqual([expect.objectContaining({ step: 'start-cleanup-guard' })]);
      expect(reported[0]?.message).not.toContain('/');
    },
  );
});

describe('runDataOperation after a restore that could not be finished (#350)', () => {
  const CHECK_STARTED = `${FAKE_DOCUMENT_DIRECTORY}/restore-check.started`;

  it.each([
    ['backup', true],
    ['backup', false],
    ['restore', true],
    ['restore', false],
  ] as const)(
    'deletes nothing when the data was locked while the %s waited (restart required: %s)',
    async (kind, restartRequired) => {
      const files = createFakeLeftoverFiles();
      files.addFile(CHECK_STARTED);
      files.addFile(GUARD_FILE, GUARD_RECORD);
      const before = files.entries();
      const scope: SlotScope = {};
      const options = { ...optionsFor(files, kind), heldStart: () => heldDatabase(scope) };
      const operation = jest.fn(async () => kind);
      let release: () => void = () => undefined;
      const other = options.lock.runExclusive(
        () => new Promise<void>((resolve) => (release = resolve)),
        { blocksWrites: false },
      );

      const waiting = runDataOperation(options, operation);
      await Promise.resolve();
      holdRestoreRecoveryFailed({ restartRequired, scope });
      release();
      await other;

      expect(await waiting).toEqual({ status: 'restart-required' });
      expect(operation).not.toHaveBeenCalled();
      expect(files.entries()).toEqual(before);
      expect(options.lock.isBusy()).toBe(false);
    },
  );

  it.each(['backup', 'restore'] as const)(
    'cleans up and runs the %s after another failed start without a connection',
    async (kind) => {
      const files = createFakeLeftoverFiles();
      files.addFile(CHECK_STARTED);
      const scope: SlotScope = {};
      holdDatabase(
        {
          status: {
            kind: 'failed',
            reason: 'unexpected',
            restartRequired: true,
            storageFull: false,
            bytesNeeded: null,
          },
          connection: null,
          dataFolder: 'ready',
        },
        scope,
      );

      const outcome = await runDataOperation(
        { ...optionsFor(files, kind), heldStart: () => heldDatabase(scope) },
        async () => files.entries(),
      );

      expect(outcome).toEqual({ status: 'done', value: [] });
    },
  );
});

describe('runDataOperation with checks of its own (`refuse`, #361)', () => {
  it('asks under the lock and before the cleanup, and touches nothing after a refusal', async () => {
    const files = createFakeLeftoverFiles();
    files.addFile(PENDING_ZIP);
    files.addFile(GUARD_FILE, GUARD_RECORD);
    const before = files.entries();
    const options = optionsFor(files, 'restore');
    const operation = jest.fn(async () => 'restored');
    const refuse = jest.fn(() => {
      expect(options.lock.writesBlocked()).toBe(true);
      return 'no';
    });

    const outcome = await runDataOperation({ ...options, refuse }, operation);

    expect(outcome).toEqual({ status: 'refused', refusal: 'no' });
    expect(refuse).toHaveBeenCalledTimes(1);
    expect(operation).not.toHaveBeenCalled();
    expect(files.entries()).toEqual(before);
    expect(options.lock.isBusy()).toBe(false);
  });

  it('goes on as without it when nothing speaks against the operation', async () => {
    const files = createFakeLeftoverFiles();
    files.addFile(PENDING_ZIP);

    const outcome = await runDataOperation(
      { ...optionsFor(files, 'restore'), refuse: () => null },
      async () => files.kind(PENDING_ZIP),
    );

    expect(outcome).toEqual({ status: 'done', value: 'missing' });
  });
});

describe('blockedMessageKeys', () => {
  it('asks for a restart without a retry while a restore marker exists', () => {
    const keys = blockedMessageKeys('restart-required', 'restore');

    expect(keys.retry).toBeNull();
    expect(keys.support).toBeNull();
    expect(i18n.t(keys.title)).toBe('Bitte Heimro neu starten');
    expect(i18n.t(keys.message)).toContain('Die Daten sind sicher.');
    expect(i18n.t(keys.message)).toContain(
      'die App-Übersicht öffnen und Heimro nach oben wegwischen',
    );
  });

  it.each([
    ['backup', 'Backup nicht gestartet'],
    ['restore', 'Wiederherstellung nicht gestartet'],
  ] as const)('names the %s that did not start after a failed cleanup', (operation, title) => {
    expect(i18n.t(blockedMessageKeys('cleanup-failed', operation).title)).toBe(title);
  });

  it('offers to try again and then support after a failed cleanup', () => {
    const keys = blockedMessageKeys('cleanup-failed', 'backup');

    // Not "unverändert": `data/` can be missing, and then nobody knows what became of it (#393).
    expect(i18n.t(keys.message)).toContain('An den Daten hat Heimro dabei nichts geändert.');
    expect(i18n.t(keys.message)).not.toContain('unverändert');
    expect(i18n.t(keys.message)).toContain('Die App nicht löschen und nicht neu installieren');
    expect(i18n.t(keys.message)).toContain('Hilft auch das nicht, den Support kontaktieren.');
    expect(keys.retry).toBe('dataOperation.cleanupFailed.retry');
    expect(i18n.t('dataOperation.cleanupFailed.retry')).toBe('Erneut versuchen');
    expect(keys.support).toBe('dataOperation.cleanupFailed.support');
    expect(i18n.t('dataOperation.cleanupFailed.support')).toBe('Support kontaktieren');
  });
});
