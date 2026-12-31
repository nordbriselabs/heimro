/**
 * Wiring: the start cleanup run on the device (ADR-0025), over the app's data lock and capture
 * lock, the held database start, expo-file-system, expo-constants, the link-safe support data
 * removal (#250), the link-safe emptying of `<cache>/photo-pipeline/`, `<cache>/ImagePicker/`,
 * `<cache>/Camera/` and `<cache>/ImageManipulator/` (ADR-0027 §8), the link-safe removal of shared
 * backup copies and picked files (ADR-0044) and document copies (ADR-0060 §8), the link-safe leftover
 * adapter (#175) and the iOS device backup exclusion (ADR-0039). The app start
 * (`services/app-start/`) calls `requestStartCleanup` directly after the database start, or after the
 * start repair unless its crash guard stopped it; the root layout calls `markFirstScreenShown` once the
 * screens are mounted, not for the notice about the repair.
 *
 * The native `FileStat` module is loaded only by the first `FileStat` call inside the run, through
 * the lazy loaders of `createExpoSupportDataFiles` and `createExpoLeftoverFiles` and step 3's own;
 * the native `BackupExclusion` module only by step 3's first call (ADR-0039 §3, amending ADR-0025
 * §2). Importing this file loads nothing.
 */
import { readStoredRestoreNumber } from '@nordbrise/home-core';
import Constants from 'expo-constants';
import { File, Paths } from 'expo-file-system';

import { loadStoredFileStat } from '../../modules/stored-file-stat';
import { createExpoDatabaseFiles, listDocumentNames } from '../database/expo-database-files';
import { heldDatabase } from '../database/live-database-slot';
import { fileUriToPath } from '../database/paths';
import { namesStrayConnection } from '../database/start-after-restore';
import type { StartedDatabase } from '../database/start-database';
import { removeLiveDocumentCopies } from '../documents/expo-document-copies';
import {
  applyDeviceBackupExclusionAtStart,
  type ReportDeviceBackup,
} from '../files/backup-exclusion';
import { createDeviceBackupExclusion } from '../files/expo-backup-exclusion';
import { livePickedCopies } from '../files/expo-picked-copies';
import { lazyFileStat } from '../files/lazy-file-stat';
import { appCaptureLock } from '../photos/capture-lock';
import {
  emptyCameraFolder,
  emptyImageManipulatorFolder,
  emptyImagePickerFolder,
  emptyPhotoPipelineFolder,
} from '../photos/photo-pipeline-cleanup';
import { RESTORE_INTERRUPTED_NOTICED_FILE, RESTORE_RECOVERY_GUARD_FILE } from './backup-layout';
import { appDataLock } from './data-lock';
import { readDatabaseHeader } from './expo-check-copy';
import { createExpoLeftoverFiles } from './expo-leftover-files';
import { endLiveDatabaseNote } from './expo-restore-blocked-note';
import { discardSafetyBackupCopyAtStart } from './expo-safety-backup-copy';
import { createExpoSupportDataFiles, discardSupportDataAtStart } from './expo-support-data';
import { runLeftoverCleanup } from './leftover-cleanup';
import {
  needsInterruptedRestoreNotice,
  raiseInterruptedRestoreNotice,
  showInterruptedRestoreNotice,
  type InterruptedRestoreNotice,
} from './restore-notice';
import { undoneInRuntime } from './restore-recovery-slot';
import {
  describeStartCleanupError,
  firstScreenSignal,
  runStartCleanup,
  startCleanupOnce,
  type StartCleanupOutcome,
} from './start-cleanup';
import { START_CLEANUP_GUARD_FILE, UNKNOWN_BUILD, type GuardFile } from './start-cleanup-guard';
import { stagingMayHoldEntries } from './staging-entries';

/**
 * Requests the start cleanup run once per runtime; a Fast Refresh re-run of the root layout gets
 * the same run. Never throws, and the returned promise never rejects; nothing at start needs to
 * wait for it, only the photo picker, the camera's shutter and the file dialog do
 * (`startCleanupEnded`).
 */
export function requestStartCleanup(): Promise<StartCleanupOutcome> {
  return startCleanupOnce((firstScreen) =>
    runStartCleanup({
      lock: appDataLock(),
      firstScreenShown: firstScreen.shown,
      normalStart: () => heldDatabase()?.dataFolder === 'ready',
      guardFile: createExpoGuardFile(),
      build: installedBuild,
      documentNames: listDocumentNames,
      restoreUndone: () => undoneInRuntime(globalThis),
      stagingMayHoldEntries: () =>
        stagingMayHoldEntries({ ...createExpoDatabaseFiles(), readHeader: readDatabaseHeader }),
      openDataMayBeRestored: () => mayBeRestored(heldDatabase()),
      raiseRestoreNotice: (notice) => raiseInterruptedRestoreNotice(notice),
      removeSupportData: discardSupportDataAtStart,
      captureLock: appCaptureLock(),
      // The support data adapter has exactly the cache access step 1a needs: the cache directory,
      // a lazily loaded `FileStat`, `list`, the single-file delete and the empty-folder delete.
      emptyPhotoPipeline: () => emptyPhotoPipelineFolder(createExpoSupportDataFiles()),
      emptyImagePicker: () => emptyImagePickerFolder(createExpoSupportDataFiles()),
      emptyCamera: () => emptyCameraFolder(createExpoSupportDataFiles()),
      emptyImageManipulator: () => emptyImageManipulatorFolder(createExpoSupportDataFiles()),
      removeSharedBackups: discardSafetyBackupCopyAtStart,
      removeDocumentCopies: removeLiveDocumentCopies,
      emptyPickedCopies: () => livePickedCopies().empty(),
      endRestoreBlockedNote: () => endLiveDatabaseNote(heldDatabase()),
      runLeftoverCleanup: (reportError) => {
        const held = heldDatabase();
        return runLeftoverCleanup({
          files: createExpoLeftoverFiles(loadStoredFileStat),
          now: () => Date.now(),
          // The run's own wrapper of `reportInDevelopment`, which never throws, so a broken logger
          // cannot cut the cleanup short after its first reported error.
          reportError,
          // The database start, the only writer of `snapshots/*.partial`, has run by now.
          snapshotWritesSettled: () => heldDatabase() !== undefined,
          toleratedMarkers: held?.toleratedMarkers ?? [],
          connectionMayBeOpen: held !== undefined && namesStrayConnection(held),
        });
      },
      excludeFromDeviceBackup: excludeFromDeviceBackupAtStart,
      reportError: reportInDevelopment,
    }),
  );
}

/**
 * Whether the data of the held start may be that of a restore: false only if its header surely has no
 * number (ADR-0055 §1). Asked through the held connection, never by reading `data/home.db` as a file:
 * closing that would drop the locks the connection holds on it.
 *
 * @throws {DatabaseError} if the header cannot be read.
 */
function mayBeRestored(held: StartedDatabase | undefined): boolean {
  if (held === undefined || held.connection === null) return true;
  // Nothing uses such a connection any more (`StartedDatabase.connection`).
  if (held.status.kind === 'failed' && held.status.restartRequired) return true;
  return readStoredRestoreNumber(held.connection.database).status !== 'none';
}

/**
 * Step 3 of the run on the device (ADR-0039 §3): `applyDeviceBackupExclusionAtStart` over a
 * `FileStat` and a `BackupExclusion` that each load their native module on first use, inside the
 * run. Throws only if the document directory is no `file://` URI; the run reports that.
 */
export function excludeFromDeviceBackupAtStart(report: ReportDeviceBackup): void {
  applyDeviceBackupExclusionAtStart(
    {
      documentDirectory: fileUriToPath(Paths.document.uri),
      fileStat: lazyFileStat(loadStoredFileStat),
      exclusion: createDeviceBackupExclusion(),
    },
    report,
  );
}

/**
 * Subscribes the root layout to the notice about an interrupted restore (ADR-0025 §4): calls
 * `show` once the start cleanup run raised it, and only after `show` returned creates
 * `restore-interrupted.noticed`, so it is never recorded before it was shown. Like the result of the
 * repair, only if `restore-staging/` is still there: the notice can wait until the cleanup removed it.
 *
 * @returns the unsubscribe function.
 */
export function onInterruptedRestoreNotice(
  show: (notice: InterruptedRestoreNotice) => void,
): () => void {
  return showInterruptedRestoreNotice({ show, recordShown: recordRestoreMessageShown });
}

/**
 * Creates `restore-interrupted.noticed` as a single empty file with expo-file-system's `File`,
 * `create` without `overwrite` (ADR-0025 §5). Never throws: if it fails – an entry is already at
 * the name, or the write fails – the error is reported, and the notice may come again on the next
 * start, which is the safe side.
 */
function createNoticedFile(): void {
  try {
    new File(Paths.document, RESTORE_INTERRUPTED_NOTICED_FILE).create();
  } catch (error) {
    reportInDevelopment(error);
  }
}

/**
 * After the app told the user the result of the start repair, or showed the notice about an
 * interrupted restore: creates `restore-interrupted.noticed`, so no later start shows the notice for
 * the same restore (ADR-0046 §6). Only if `restore-staging/` is still there, checked in the same
 * synchronous step: without it the file would outlive its restore and hide a later notice. Never
 * throws; an error is reported, and the notice may then come on the next start, which is the safe
 * side.
 */
export function recordRestoreMessageShown(): void {
  let owed: boolean;
  try {
    owed = needsInterruptedRestoreNotice(listDocumentNames());
  } catch (error) {
    reportInDevelopment(error);
    return;
  }
  if (owed) createNoticedFile();
}

/** Gives the run the "first screen shown" signal. Safe to call more than once. */
export function markFirstScreenShown(): void {
  firstScreenSignal().markShown();
}

/** Separates the app version from the iOS build number in the build identifier. */
const BUILD_NUMBER_SEPARATOR = '+';

/**
 * The identifier of the installed build for the crash guard (founder decision 2026-12-06): the app
 * version from the app config embedded in the build (`expoConfig.version`), and on iOS the native
 * build number after a `+` (`platform.ios.buildNumber`, `CFBundleVersion`), e.g. `1.4.0+12`.
 *
 * Android limit: expo-constants 58 gives no `versionCode` (its `platform.android` is empty), and no
 * new dependency is added for it, so on Android the identifier is the app version only. A build
 * that fixes a crash of the start cleanup on Android therefore needs a version bump: with the same
 * version, a device that hit the bound keeps skipping the run.
 * Without a build number (Android, Expo Go) the version stands alone; without an app config it is
 * a fixed placeholder, and the bound of two unfinished runs still holds.
 */
export function installedBuild(): string {
  const version = Constants.expoConfig?.version ?? UNKNOWN_BUILD;
  const iosBuildNumber = Constants.platform?.ios?.buildNumber;
  if (!iosBuildNumber) return version;
  return `${version}${BUILD_NUMBER_SEPARATOR}${iosBuildNumber}`;
}

/** The names of the guard files, the only ones the adapter below writes or deletes. */
export type GuardFileName = typeof START_CLEANUP_GUARD_FILE | typeof RESTORE_RECOVERY_GUARD_FILE;

/**
 * The guard file `name`, by default the start cleanup's; the start repair's has its own name
 * (ADR-0046 §3). A single file in the document directory, with expo-file-system's `File`:
 * `create` without `overwrite`, `writeSync`, `textSync`, `delete` (ADR-0025 §5). The location is
 * resolved on each call, so creating this adapter cannot throw at start.
 *
 * `exists` follows a link and is false for a folder, so a folder or a dangling link at the name
 * reads as absent. A folder makes `create` fail on both platforms, which skips the run. A dangling
 * link differs (expo-file-system 58.0.15): on iOS `create` runs `try? removeItem` and then
 * `createFile`, so the link itself is replaced by a regular file and the run goes on with the guard
 * as usual; on Android `createNewFile` fails on it, so `create` throws and the run is skipped.
 */
export function createExpoGuardFile(name: GuardFileName = START_CLEANUP_GUARD_FILE): GuardFile {
  const file = (): File => new File(Paths.document, name);
  return {
    read: () => {
      const guard = file();
      return guard.exists ? guard.textSync() : null;
    },
    create: (text) => {
      const guard = file();
      guard.create();
      guard.writeSync(text);
    },
    remove: () => {
      const guard = file();
      // This check must stay: it is what keeps `remove` to a single file. `exists` is false for a
      // folder, and `delete` on a folder deletes it recursively (Android `deleteRecursively`, iOS
      // `removeItem`), so without the check a folder at the name would be deleted with everything
      // in it. Not the native `unlink` (#577): this file guards against a crash of that very module, so
      // it has to work without it, also before its first call (ADR-0025 §5, ADR-0046 §3).
      if (guard.exists) guard.delete();
    },
  };
}

/**
 * Logs fixed identifiers of an error in development builds only (ADR-0025 §6); release builds log
 * nothing from the run.
 */
function reportInDevelopment(error: unknown): void {
  if (__DEV__) console.error('Start cleanup reported an error', describeStartCleanupError(error));
}
