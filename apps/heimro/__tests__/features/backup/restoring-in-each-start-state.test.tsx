// In which states "Backup wiederherstellen" is on the backup screen (#516): the real screen over what the
// real wiring says about the start the database slot holds. A missing button where a restore could help
// costs the user their way back; one where every restore is refused, or where the start repair has to come
// first, must not be there (ADR-0051 §6, ADR-0056). Synthetic states only.
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { act, render, screen } from '@testing-library/react-native';

import type { BackupService } from '../../../features/backup/use-backup';
import type {
  StartedDatabase,
  StartFailureReason,
} from '../../../services/database/start-database';
import { keptBackupsOf } from '../../../test-support/kept-backups';
import { NO_RESTORE } from '../../../test-support/no-restore-service';
import type { NodeContainer } from '../../../test-support/node-expo-platform';
import { safetyBackupsOf } from '../../../test-support/safety-backups';

type Platform = typeof import('../../../test-support/node-expo-platform');

/** The module mocks below read it on every call. */
const mockCurrent: { container: NodeContainer | null } = { container: null };

jest.mock('expo-router', () => ({
  router: { push: jest.fn(), navigate: jest.fn() },
  useFocusEffect: jest.requireActual<typeof import('../../../test-support/fake-focus')>(
    '../../../test-support/fake-focus',
  ).fakeUseFocusEffect,
}));
jest.mock('expo-file-system', () => {
  const platform = jest.requireActual<Platform>('../../../test-support/node-expo-platform');
  mockCurrent.container ??= platform.createNodeContainer();
  return platform.createNodeFileSystem(mockCurrent.container);
});
jest.mock('expo-sqlite', () =>
  jest.requireActual<Platform>('../../../test-support/node-expo-platform').createNodeSqlite(),
);
jest.mock('expo-crypto', () => ({ getRandomValues: jest.fn() }));

const { BackupScreen } = jest.requireActual<
  typeof import('../../../features/backup/backup-screen')
>('../../../features/backup/backup-screen');
const { liveNoBackupReason } = jest.requireActual<
  typeof import('../../../services/backup/expo-manual-backup')
>('../../../services/backup/expo-manual-backup');
const { liveRestoreIsOffered } = jest.requireActual<
  typeof import('../../../services/backup/expo-restore')
>('../../../services/backup/expo-restore');
const { liveRepairProblem } = jest.requireActual<
  typeof import('../../../services/app-start/live-app-start')
>('../../../services/app-start/live-app-start');
const { markCheckStuck } = jest.requireActual<
  typeof import('../../../services/backup/stuck-check')
>('../../../services/backup/stuck-check');
const { holdDatabase } = jest.requireActual<
  typeof import('../../../services/database/live-database-slot')
>('../../../services/database/live-database-slot');

const RESTORE = 'Backup wiederherstellen';

const service: BackupService = {
  ...NO_RESTORE,
  noBackupReason: liveNoBackupReason,
  isRestoreOffered: liveRestoreIsOffered,
  repairProblem: liveRepairProblem,
  create: () => Promise.reject(new Error('test: no backup expected')),
  share: () => Promise.resolve(),
  keptBackups: () => Promise.resolve(keptBackupsOf([])),
  isDataOpen: () => false,
  deleteBackup: () => Promise.reject(new Error('test: no delete expected')),
  finishedSafetyBackups: () => [],
  safetyBackups: () => Promise.resolve(safetyBackupsOf([])),
  deleteSafetyBackup: () => Promise.reject(new Error('test: no delete expected')),
  dataFoldersAside: () => Promise.resolve({ status: 'read', folders: [] }),
  deleteDataFolderAside: () => Promise.reject(new Error('test: no delete expected')),
  copySafetyBackup: () => Promise.reject(new Error('test: no copy expected')),
  shareSafetyBackupCopy: () => Promise.reject(new Error('test: no copy expected')),
  discardSafetyBackupCopy: () => Promise.resolve(),
  writeSupportData: () => Promise.reject(new Error('test: no support data expected')),
  shareSupportData: () => Promise.reject(new Error('test: no support data expected')),
  discardSupportData: () => Promise.resolve(),
  contactSupport: () => Promise.resolve(),
  openStorageSettings: null,
};

/** Every reason a start can fail for, with whether the button is there; a missing one fails the type check. */
const OFFERED: Readonly<Record<StartFailureReason, boolean>> = {
  'data-folder-unexpected': false,
  'restore-recovery-failed': false,
  unexpected: true,
  'connection-setup-failed': true,
  'database-newer-than-app': true,
  'migration-history-mismatch': true,
  'migration-failed': true,
  'snapshot-failed': true,
  'snapshot-damaged': true,
  'unknown-enum-value': true,
  'invalid-stored-value': true,
  'device-id-invalid': true,
  'write-failed': true,
  'entity-not-found': true,
  'entity-deleted': true,
  'entity-exists': true,
  'order-mismatch': true,
  'assignment-mismatch': true,
  'read-failed': true,
  'purge-blocked': true,
  'restore-blocked': true,
  'rollback-failed': true,
  'checkpoint-failed': true,
  'restore-number-failed': true,
};
const REASONS = Object.keys(OFFERED) as StartFailureReason[];

type Failed = Extract<StartedDatabase['status'], { readonly kind: 'failed' }>;

function started(
  reason: StartFailureReason,
  status: Partial<Failed> = {},
  hasConnection = false,
): StartedDatabase {
  return {
    status: {
      kind: 'failed',
      reason,
      restartRequired: false,
      storageFull: false,
      bytesNeeded: null,
      ...status,
    },
    connection: hasConnection ? ({} as StartedDatabase['connection']) : null,
    dataFolder: 'ready',
  };
}

async function hasButton(held: StartedDatabase | null): Promise<boolean> {
  if (held !== null) holdDatabase(held);
  await render(<BackupScreen service={service} />);
  await act(async () => undefined);
  return screen.queryByRole('button', { name: RESTORE }) !== null;
}

afterEach(() => {
  globalThis.__nordbriseWalloryLiveDatabase = undefined;
  globalThis.__nordbriseHeimroStuckCheck = undefined;
  globalThis.__nordbriseHeimroAppStart = undefined;
});

describe('"Backup wiederherstellen"', () => {
  it('is there while the data is open', async () => {
    const ready = { status: { kind: 'ready' }, connection: {}, dataFolder: 'ready' };

    expect(await hasButton(ready as unknown as StartedDatabase)).toBe(true);
  });

  it.each(REASONS)('is there exactly if a restore can start after: %s', async (reason) => {
    expect(await hasButton(started(reason))).toBe(OFFERED[reason]);
  });

  it.each(REASONS)('is the same in safe mode with a connection: %s', async (reason) => {
    expect(await hasButton(started(reason, {}, true))).toBe(OFFERED[reason]);
  });

  it.each(REASONS)('is missing once only a restart helps: %s', async (reason) => {
    expect(await hasButton(started(reason, { restartRequired: true }))).toBe(false);
  });

  it.each([true, false])(
    'is missing with unexpected folders whatever else the start says (storage full: %s)',
    async (storageFull) => {
      expect(await hasButton(started('data-folder-unexpected', { storageFull }, true))).toBe(false);
    },
  );

  it('is there if the storage is full: the restore then says how much it needs', async () => {
    const status = { storageFull: true, bytesNeeded: 1 };

    expect(await hasButton(started('write-failed', status))).toBe(true);
  });

  it('is missing after a repair that asked for a restart, also if the data looks open', async () => {
    globalThis.__nordbriseHeimroAppStart = {
      begun: true,
      phase: { kind: 'started' },
      repair: null,
      repairFailure: null,
      repairResult: null,
      restoreSinceResult: false,
      restartRequired: true,
      listeners: new Set(),
    };
    const ready = { status: { kind: 'ready' }, connection: {}, dataFolder: 'ready' };

    expect(await hasButton(ready as unknown as StartedDatabase)).toBe(false);
  });

  it('is missing while a backup or restore hangs', async () => {
    markCheckStuck();

    expect(await hasButton(started('unexpected'))).toBe(false);
  });

  it('is not offered before a start ran', () => {
    expect(liveRestoreIsOffered()).toBe(false);
  });
});
