// The live wiring of "Endgültig löschen" (#178): `purgeTrashGroupUnderLock` gets the app's data
// lock, the live database start, the app's clock, the document directory's names, the session's
// checkpoint miss counter, the close after `rollback-failed` and the file step of #188; errors are
// logged as fixed identifiers only.
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import {
  DatabaseError,
  type DeviceId,
  type MigratedDatabase,
  type TrashGroupSummary,
} from '@nordbrise/home-core';

import { appDataLock } from '../../../services/backup/data-lock';
import type { DataAccess } from '../../../services/data-access/data-access';
import { renewDataAccess } from '../../../services/data-access/data-access-slot';
import {
  closeLiveDatabaseAfterRollbackFailed,
  liveSyncDeps,
  startLiveDatabase,
} from '../../../services/database/live-database';
import { DirectoryListingFailedError } from '../../../services/database/expo-database-files';
import {
  DocumentCopiesCleanupFailedError,
  DocumentGrantsRevokeFailedError,
} from '../../../services/documents/document-copies';
import { createLivePurgedFilesStep } from '../../../services/housekeeping/expo-purged-files-step';
import { sessionKeptPurgedFiles } from '../../../services/housekeeping/kept-purged-files';
import { sessionWalCheckpointMisses } from '../../../services/housekeeping/wal-checkpoint-misses';
import {
  ManualPurgeStepFailedError,
  purgeTrashGroupUnderLock,
  type ManualPurgeOptions,
} from '../../../services/trash/manual-purge';
import { emptyTrashUnderLock, type EmptyTrashOptions } from '../../../services/trash/empty-trash';
import {
  describeManualPurgeError,
  emptyTrashLive,
  purgeTrashGroupLive,
} from '../../../services/trash/live-manual-purge';

/** What is there, and the names that listing the document directory reports. */
const mockEntries = ['file:///docs', 'file:///docs/data', 'file:///docs/restore.json'];
const mockNames = { current: ['data', 'restore.json'] };
jest.mock('expo-file-system', () => ({
  Paths: {
    document: { uri: 'file:///docs/', list: () => mockNames.current.map((name) => ({ name })) },
    info: (uri: string) => ({ exists: mockEntries.includes(uri), isDirectory: true }),
  },
}));
// The real start and file step open native modules; their wiring is tested on its own.
jest.mock('../../../services/database/live-database', () => ({
  startLiveDatabase: jest.fn(),
  closeLiveDatabaseAfterRollbackFailed: jest.fn(),
  liveSyncDeps: { clock: { now: () => new Date(0) }, newId: () => 'synthetic-id' },
}));
const mockFilesStep = jest.fn();
jest.mock('../../../services/housekeeping/expo-purged-files-step', () => ({
  createLivePurgedFilesStep: jest.fn(() => mockFilesStep),
}));
jest.mock('../../../services/trash/manual-purge', () => {
  const actual = jest.requireActual<typeof import('../../../services/trash/manual-purge')>(
    '../../../services/trash/manual-purge',
  );
  return {
    ...actual,
    purgeTrashGroupUnderLock: jest.fn(() =>
      Promise.resolve({ kind: 'purged', purgedRows: 1, filesStep: 'done', keptFiles: 0 }),
    ),
  };
});

jest.mock('../../../services/trash/empty-trash', () => ({
  emptyTrashUnderLock: jest.fn(() =>
    Promise.resolve({
      kind: 'emptied',
      purgedGroups: 1,
      blocked: [],
      failed: [],
      stopped: false,
      filesStep: 'done',
      keptFiles: 0,
    }),
  ),
}));

const emptyMock = jest.mocked(emptyTrashUnderLock);

function passedEmptyOptions(): EmptyTrashOptions {
  const call = emptyMock.mock.calls[0];
  if (call === undefined) throw new Error('expected a run');
  return call[0];
}

const CONFIRMED: TrashGroupSummary = {
  root: { entity: 'room', id: '019a0000-0000-7000-8000-000000000001' },
  deletedAt: Date.UTC(2026, 11, 15),
  counts: { room: 1 },
  labelPhotos: 0,
};

/** The data access the confirmation read through, held for `DATABASE`. */
const READ_FROM: DataAccess = { kind: 'unavailable', reason: 'unexpected' };
const DATABASE = {} as MigratedDatabase;

/** Holds `READ_FROM` as the app's data access over `DATABASE`. */
function holdReadFrom(): void {
  renewDataAccess(
    {
      kind: 'ready',
      database: DATABASE,
      deviceId: '019a0000-0000-7000-8000-0000000000aa' as DeviceId,
      snapshotPath: null,
    },
    () => READ_FROM,
  );
}

const purgeMock = jest.mocked(purgeTrashGroupUnderLock);

function passedOptions(): ManualPurgeOptions {
  const call = purgeMock.mock.calls[0];
  if (call === undefined) throw new Error('expected a purge');
  return call[1];
}

afterEach(() => {
  globalThis.__nordbriseWalloryDataLock = undefined;
  globalThis.__nordbriseHeimroDataAccess = undefined;
  jest.restoreAllMocks();
});

describe('purgeTrashGroupLive', () => {
  it('purges under the app data lock with the live dependencies and the file step of #188', async () => {
    await expect(purgeTrashGroupLive(CONFIRMED, READ_FROM)).resolves.toEqual({
      kind: 'purged',
      purgedRows: 1,
      filesStep: 'done',
      keptFiles: 0,
    });

    expect(purgeMock).toHaveBeenCalledWith(CONFIRMED, expect.anything());
    const options = passedOptions();
    expect(options.lock).toBe(appDataLock());
    expect(options.databaseStatus).toBe(startLiveDatabase);
    expect(options.clock).toBe(liveSyncDeps.clock);
    expect(options.documentNames()).toEqual(['data', 'restore.json']);
    expect(options.deletePurgedFiles).toBe(mockFilesStep);
    // The step reports to the same log as the purge.
    expect(createLivePurgedFilesStep).toHaveBeenCalledWith(options.reportError);
    expect(options.checkpointMisses).toBe(sessionWalCheckpointMisses);
    expect(options.keptFiles).toBe(sessionKeptPurgedFiles);
    expect(options.onRollbackFailed).toBe(closeLiveDatabaseAfterRollbackFailed);
  });

  it.each([
    ['listed as empty (#333)', []],
    ['listed without its marker (#335)', ['data']],
  ])('does not trust a document directory %s', async (_label, names) => {
    await purgeTrashGroupLive(CONFIRMED, READ_FROM);
    await emptyTrashLive([CONFIRMED], READ_FROM);
    mockNames.current = names;
    try {
      expect(() => passedOptions().documentNames()).toThrow(DirectoryListingFailedError);
      expect(() => passedEmptyOptions().documentNames()).toThrow(DirectoryListingFailedError);
    } finally {
      mockNames.current = ['data', 'restore.json'];
      emptyMock.mockClear();
    }
  });

  it('asks the held start for the markers it tolerates, in both operations (#430)', async () => {
    purgeMock.mockClear();
    emptyMock.mockClear();
    await purgeTrashGroupLive(CONFIRMED, READ_FROM);
    await emptyTrashLive([CONFIRMED], READ_FROM);

    for (const options of [passedOptions(), passedEmptyOptions()]) {
      expect(options.toleratedMarkers?.()).toEqual([]);
      globalThis.__nordbriseWalloryLiveDatabase = {
        status: {
          kind: 'ready',
          database: DATABASE,
          deviceId: '019a0000-0000-7000-8000-0000000000aa' as DeviceId,
          snapshotPath: null,
        },
        connection: null,
        dataFolder: 'ready',
        toleratedMarkers: ['restore.json'],
      };
      expect(options.toleratedMarkers?.()).toEqual(['restore.json']);
      globalThis.__nordbriseWalloryLiveDatabase = undefined;
    }
    emptyMock.mockClear();
  });

  it('binds both operations to the database of the data access they were confirmed over (#354)', async () => {
    purgeMock.mockClear();
    emptyMock.mockClear();
    holdReadFrom();
    await purgeTrashGroupLive(CONFIRMED, READ_FROM);
    await emptyTrashLive([CONFIRMED], READ_FROM);

    for (const options of [passedOptions(), passedEmptyOptions()]) {
      expect(options.isConfirmedDatabase(DATABASE)).toBe(true);
      expect(options.isConfirmedDatabase({} as MigratedDatabase)).toBe(false);
    }
    emptyMock.mockClear();
  });

  it('logs only fixed identifiers of an error', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    await purgeTrashGroupLive(CONFIRMED, READ_FROM);

    passedOptions().reportError(new ManualPurgeStepFailedError('purge', new Error('/secret/path')));

    expect(log).toHaveBeenCalledWith('Manual purge reported an error', {
      name: 'ManualPurgeStepFailedError',
      code: 'manualPurgeStepFailed',
      step: 'purge',
    });
    expect(JSON.stringify(log.mock.calls)).not.toContain('secret');
  });
});

describe('emptyTrashLive', () => {
  it('empties the trash with the same live wiring as "Endgültig löschen"', async () => {
    const onProgress = jest.fn<() => void>();

    await expect(emptyTrashLive([CONFIRMED], READ_FROM, onProgress)).resolves.toMatchObject({
      kind: 'emptied',
    });

    const options = passedEmptyOptions();
    expect(options.confirmed).toEqual([CONFIRMED]);
    expect(options.lock).toBe(appDataLock());
    expect(options.databaseStatus).toBe(startLiveDatabase);
    expect(options.clock).toBe(liveSyncDeps.clock);
    expect(options.documentNames()).toEqual(['data', 'restore.json']);
    expect(options.deletePurgedFiles).toBe(mockFilesStep);
    expect(options.checkpointMisses).toBe(sessionWalCheckpointMisses);
    expect(options.onRollbackFailed).toBe(closeLiveDatabaseAfterRollbackFailed);
    expect(options.keptFiles).toBe(sessionKeptPurgedFiles);
    expect(options.onProgress).toBe(onProgress);
  });

  it('passes no progress callback when it gets none', async () => {
    emptyMock.mockClear();

    await emptyTrashLive([CONFIRMED], READ_FROM);

    expect(passedEmptyOptions()).not.toHaveProperty('onProgress');
  });
});

describe('describeManualPurgeError', () => {
  it('adds the code of a database error that caused the step to fail', () => {
    const cause = new DatabaseError({
      code: 'write-failed',
      step: 'commit',
      reason: 'error',
      entity: 'room',
    });
    expect(describeManualPurgeError(new ManualPurgeStepFailedError('purge', cause))).toEqual({
      name: 'ManualPurgeStepFailedError',
      code: 'manualPurgeStepFailed',
      step: 'purge',
      causeCode: 'write-failed',
    });
  });

  it.each([new DocumentCopiesCleanupFailedError(), new DocumentGrantsRevokeFailedError()])(
    'keeps the fixed identifiers of $name (ADR-0060 §8)',
    (error) => {
      const { name, code, step } = error;
      expect(describeManualPurgeError(error)).toEqual({ name, code, step });
    },
  );

  it('names any other error only by its kind', () => {
    expect(describeManualPurgeError(new TypeError('/secret'))).toEqual({ name: 'Error' });
    expect(describeManualPurgeError('text')).toEqual({ name: 'string' });
  });
});
