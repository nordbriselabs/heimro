/**
 * The part of the backup screen's service that restores (#516), for tests of its other parts: a restore is
 * offered, and nothing may start one.
 *
 * Outside `__tests__/`, because Jest runs every file there as a test file. Import it from tests only.
 */
import type { BackupService } from '../features/backup/use-backup';
import type { RestoreService } from '../features/backup/use-restore';
import { copiesBeforeRestoreOf } from './copies-before-restore';

/**
 * What a fake `BackupService` adds for a test that knows only restores that replace data (#518), and no copies
 * from before one (#735).
 */
export const NO_RESTORE_WITHOUT_DATA: Pick<
  BackupService,
  | 'isRestoreWithoutDataOffered'
  | 'startRestoreWithoutData'
  | 'copiesBeforeRestore'
  | 'deleteCopiesBeforeRestore'
> = {
  copiesBeforeRestore: () => Promise.resolve(copiesBeforeRestoreOf([])),
  deleteCopiesBeforeRestore: () =>
    Promise.reject(new Error('test: no delete of copies from before a restore expected')),
  isRestoreWithoutDataOffered: () => false,
  startRestoreWithoutData: () => {
    throw new Error('test: no restore without existing data expected');
  },
};

/** What a fake `BackupService` adds for a test without a restore. */
export const NO_RESTORE: typeof NO_RESTORE_WITHOUT_DATA &
  Pick<
    RestoreService,
    | 'isRestoreOffered'
    | 'createFileChoice'
    | 'takeListedBackup'
    | 'startRestore'
    | 'forgetRestoreFailures'
  > = {
  ...NO_RESTORE_WITHOUT_DATA,
  isRestoreOffered: () => true,
  createFileChoice: () => ({
    choose: () => Promise.reject(new Error('test: no file dialog expected')),
    giveUp: () => undefined,
    leave: () => undefined,
  }),
  takeListedBackup: () => {
    throw new Error('test: no backup of the lists expected');
  },
  startRestore: () => {
    throw new Error('test: no restore expected');
  },
  forgetRestoreFailures: () => undefined,
};
