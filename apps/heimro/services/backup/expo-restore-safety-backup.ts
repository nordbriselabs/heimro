/**
 * Wiring: R8 of a running restore on the device (`restore-safety-backup.ts`), over the database slot
 * and the steps of the manual backup (`expo-backup-steps.ts`). Importing this file opens nothing and
 * loads no native module of ours. The restore on the device runs it as its R8 (`expo-restore.ts`).
 */
import { setUpConnection } from '@nordbrise/home-core';
import { Paths } from 'expo-file-system';

import { loadStoredFileStat } from '../../modules/stored-file-stat';
import { DATA_FOLDER, fileUriToPath, joinPath } from '../database/paths';
import type { OpenedDatabase } from '../database/start-database';
import { createDeviceBackupExclusion } from '../files/expo-backup-exclusion';
import { lazyFileStat } from '../files/lazy-file-stat';
import type { CancelSignal } from './backup-service';
import { createExpoBackupSteps, createExpoManualBackupFiles } from './expo-backup-steps';
import { createLiveBlockedNote } from './expo-restore-blocked-note';
import { asOpenedDatabase, createExpoRestoredDatabase } from './expo-restored-database';
import { installedBuild } from './expo-start-cleanup';
import { confirmNamedEntry } from './named-entry';
import { reportRestoreInDevelopment } from './restore-recovery-log';
import {
  runRestoreSafetyBackup,
  type RestoreSafetyBackupOutcome,
  type UnreadableData,
} from './restore-safety-backup';
import { freeStorageOrNull } from './snapshot-files';
import { unreadableDatabaseKind } from './unreadable-database';

/** What the running restore passes to R8. */
export interface LiveRestoreSafetyBackupRequest {
  readonly signal: CancelSignal;
  /**
   * The check of the copy (`check-copy.ts`) or opening `data/home.db` hangs for good: R8 then never
   * settles.
   */
  readonly onStuck: () => void;
}

/**
 * R8 on the device, see `runRestoreSafetyBackup`. The caller holds the data lock, with writes
 * blocked.
 *
 * @throws {InvalidFileUriError} if the document directory is no `file://` URI, before anything is
 *   opened or written.
 */
export async function runLiveRestoreSafetyBackup({
  signal,
  onStuck,
}: LiveRestoreSafetyBackupRequest): Promise<RestoreSafetyBackupOutcome> {
  return runRestoreSafetyBackup({
    files: createExpoManualBackupFiles(),
    createSteps: (source) => createExpoBackupSteps({ ...source, onStuck, signal }),
    loadOpener: (onUnreadable) => loadOpener(onUnreadable, onStuck),
    blockedNote: createLiveBlockedNote(installedBuild()),
    isDataFolderInPlace,
    deviceBackup: {
      fileStat: lazyFileStat(loadStoredFileStat),
      exclusion: createDeviceBackupExclusion(),
    },
    signal,
    report: reportRestoreInDevelopment,
  });
}

/**
 * Whether `data/` is a folder at its own path, checked as R11 does before it renames it. False if
 * that cannot be found out.
 */
function isDataFolderInPlace(): boolean {
  try {
    const documentDirectory = fileUriToPath(Paths.document.uri);
    const path = joinPath(documentDirectory, DATA_FOLDER);
    const fileStat = loadStoredFileStat();
    return confirmNamedEntry({ fileStat, documentDirectory, path }).type === 'directory';
  } catch {
    return false;
  }
}

/**
 * Opens `data/home.db` as R12 does: only a non-empty regular file, on a connection of its own,
 * closed and confirmed closed if anything after opening fails. The setup is ADR-0011 point 5 alone:
 * no migration, since nothing may change the data before a safety backup exists (ADR-0013 §6).
 *
 * `onUnreadable` is told about a failure that says the file cannot be read, with the free storage at
 * that moment, before the connection is closed (ADR-0052, addendum points 2 and 3).
 */
function loadOpener(
  onUnreadable: (unreadable: UnreadableData) => void,
  onStuck: () => void,
): () => Promise<OpenedDatabase> {
  const database = createExpoRestoredDatabase({
    fileStat: loadStoredFileStat(),
    setUp: setUpConnection,
    onStuck,
    onOpenFailure: (step, error) => {
      const kind = unreadableDatabaseKind(step, error);
      if (kind === null) return;
      onUnreadable({ kind, bytesAvailable: freeStorageOrNull(() => Paths.availableDiskSpace) });
    },
  });
  return async () => asOpenedDatabase(await database.open());
}
