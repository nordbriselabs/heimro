import { BackupScreen } from '../../../features/backup/backup-screen';
import type { BackupService } from '../../../features/backup/use-backup';
import { liveRepairProblem } from '../../../services/app-start/live-app-start';
import { deleteLiveDataFolderAside } from '../../../services/backup/expo-data-folder-aside-deletion';
import { liveDataFoldersAside } from '../../../services/backup/expo-data-folders-aside';
import {
  isLiveDataOpen,
  keptLiveManualBackups,
} from '../../../services/backup/expo-kept-manual-backups';
import {
  createLiveManualBackup,
  liveNoBackupReason,
  shareLiveManualBackup,
} from '../../../services/backup/expo-manual-backup';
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
  finishedSafetyBackups: finishedLiveSafetyBackups,
  copySafetyBackup: copyLiveSafetyBackup,
  shareSafetyBackupCopy: shareLiveSafetyBackupCopy,
  discardSafetyBackupCopy: discardLiveSafetyBackupCopy,
  writeSupportData: writeLiveSupportData,
  shareSupportData: shareLiveSupportData,
  discardSupportData: discardLiveSupportData,
  repairProblem: liveRepairProblem,
  contactSupport: (diagnosis) => contactSupport({ diagnosis }).then(() => undefined),
  openStorageSettings: storageSettingsOpener(),
};

/**
 * The backup (`/more/backup`), reached from the More tab: create a checked backup and share it
 * (#284). It works without a started database, so it never asks for the data access.
 */
export default function BackupRoute() {
  return <BackupScreen service={liveBackupService} />;
}
