import { BackupScreen } from '../../../features/backup/backup-screen';
import { momentOf } from '../../../features/backup/moment';
import type { BackupService } from '../../../features/backup/use-backup';
import { i18n } from '../../../i18n';
import { liveRepairProblem } from '../../../services/app-start/live-app-start';
import { createLiveBackupFileChoice } from '../../../services/backup/expo-backup-file-choice';
import { listLiveCopiesBeforeRestore } from '../../../services/backup/expo-copies-before-restore';
import { deleteLiveCopiesBeforeRestore } from '../../../services/backup/expo-copies-before-restore-deletion';
import { deleteLiveDataFolderAside } from '../../../services/backup/expo-data-folder-aside-deletion';
import { liveDataFoldersAside } from '../../../services/backup/expo-data-folders-aside';
import { liveFolderFallbackQuestions } from '../../../services/backup/expo-folder-fallback-questions';
import {
  isLiveDataOpen,
  keptLiveManualBackups,
} from '../../../services/backup/expo-kept-manual-backups';
import { takeLiveListedBackup } from '../../../services/backup/expo-listed-backup';
import {
  createLiveManualBackup,
  liveNoBackupReason,
  shareLiveManualBackup,
} from '../../../services/backup/expo-manual-backup';
import { liveRestoreIsOffered, startLiveRestore } from '../../../services/backup/expo-restore';
import {
  liveRestoreWithoutDataIsOffered,
  startLiveRestoreWithoutData,
} from '../../../services/backup/expo-restore-without-data';
import {
  copyLiveSafetyBackup,
  discardLiveSafetyBackupCopy,
  finishedLiveSafetyBackups,
} from '../../../services/backup/expo-safety-backup-copy';
import { deleteLiveSafetyBackup } from '../../../services/backup/expo-safety-backup-deletion';
import { liveSafetyBackups } from '../../../services/backup/expo-safety-backup-list';
import { shareLiveSafetyBackupCopy } from '../../../services/backup/expo-share-safety-backup';
import { shareLiveSupportData } from '../../../services/backup/expo-share-support-data';
import { deleteLiveManualBackup } from '../../../services/backup/expo-shown-backup-deletion';
import {
  discardLiveSupportData,
  writeLiveSupportData,
} from '../../../services/backup/expo-support-data';
import { forgetRestoreFailures } from '../../../services/backup/shown-restore';
import { storageSettingsOpener } from '../../../services/storage-settings';
import { contactSupport } from '../../../services/support/contact-support';

/** The backup screen's service on the device; stable, as its hook needs. */
const liveBackupService: BackupService = {
  noBackupReason: liveNoBackupReason,
  create: createLiveManualBackup,
  share: shareLiveManualBackup,
  keptBackups: keptLiveManualBackups,
  isDataOpen: isLiveDataOpen,
  deleteBackup: deleteLiveManualBackup,
  safetyBackups: liveSafetyBackups,
  deleteSafetyBackup: deleteLiveSafetyBackup,
  dataFoldersAside: liveDataFoldersAside,
  deleteDataFolderAside: deleteLiveDataFolderAside,
  copiesBeforeRestore: listLiveCopiesBeforeRestore,
  deleteCopiesBeforeRestore: deleteLiveCopiesBeforeRestore,
  finishedSafetyBackups: finishedLiveSafetyBackups,
  copySafetyBackup: copyLiveSafetyBackup,
  shareSafetyBackupCopy: shareLiveSafetyBackupCopy,
  discardSafetyBackupCopy: discardLiveSafetyBackupCopy,
  writeSupportData: writeLiveSupportData,
  shareSupportData: shareLiveSupportData,
  discardSupportData: discardLiveSupportData,
  isRestoreOffered: liveRestoreIsOffered,
  createFileChoice: createLiveBackupFileChoice,
  takeListedBackup: takeLiveListedBackup,
  startRestore: ({ picked, source }, actions) =>
    startLiveRestore(
      {
        picked,
        source,
        questions: (signal) =>
          liveFolderFallbackQuestions(signal, {
            t: i18n.t,
            formatMoment: (ms) => momentOf(ms, i18n.t),
          }),
      },
      actions,
    ),
  isRestoreWithoutDataOffered: liveRestoreWithoutDataIsOffered,
  startRestoreWithoutData: startLiveRestoreWithoutData,
  forgetRestoreFailures: () => forgetRestoreFailures(),
  repairProblem: liveRepairProblem,
  contactSupport: (diagnosis) => contactSupport({ diagnosis }).then(() => undefined),
  openStorageSettings: storageSettingsOpener(),
};

/**
 * The backup (`/more/backup`), reached from the More tab: create a checked backup and share it
 * (#284), and restore one from a file (#516) or from its lists (#517). It works without a started database,
 * so it never asks for the data access.
 */
export default function BackupRoute() {
  return <BackupScreen service={liveBackupService} />;
}
