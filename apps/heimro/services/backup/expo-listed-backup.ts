/**
 * Wiring: a backup of the backup screen's lists as the source of a restore on the device
 * (`listed-backup.ts`, #517), read-only. Importing this file loads no native module of ours; the first file
 * call does.
 */
import { loadStoredFileStat } from '../../modules/stored-file-stat';
import { lazyFileStat } from '../files/lazy-file-stat';
import type { ChosenBackupFile } from './backup-file-choice';
import { reportBackupInDevelopment } from './backup-service';
import { createExpoManualBackupFiles } from './expo-backup-steps';
import { takeListedBackup, type ListedBackup } from './listed-backup';
import { createNobleSha256 } from './sha256';

/**
 * The backup `listed` on the device, see `takeListedBackup`.
 *
 * @throws {InvalidFileUriError} if the document directory is no `file://` URI. Its text may hold a path.
 */
export function takeLiveListedBackup(listed: ListedBackup): ChosenBackupFile | null {
  const files = createExpoManualBackupFiles();
  return takeListedBackup(listed, {
    files,
    fileStat: lazyFileStat(loadStoredFileStat),
    createSha256: createNobleSha256,
    openForReading: (path) => files.openForReading(path),
    report: reportBackupInDevelopment,
  });
}
