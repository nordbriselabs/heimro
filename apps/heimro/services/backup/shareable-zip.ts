/**
 * What may go into the system's share dialog (ADR-0012 §6, ADR-0044 "Allowed use"): only a finished
 * backup ZIP whose end record was just read back intact. `expo-sharing` itself accepts any path the
 * app can read, `home.db` included, so the share adapter (`expo-share-zip.ts`) takes a
 * `ShareableZip`, never a string, and only the check here can create one.
 */
import { END_RECORDS_MAX_LENGTH, hasIntactEndRecord } from '@nordbrise/home-core';

import { joinPath, nameOf, parentOf } from '../database/paths';
import { BACKUPS_FOLDER, MANUAL_BACKUPS_FOLDER, ZIP_SUFFIX } from './backup-layout';
import type { LeftoverFiles } from './leftover-cleanup';
import { isManualBackupFolderName } from './manual-backup-folders';

/** The read-only file operations of the check; `kind` never follows a link. */
export type ShareableZipFiles = Pick<LeftoverFiles, 'documentDirectory' | 'kind' | 'readEnd'>;

/** The file may not be shared, or could not be checked. Holds no path and no `cause`. */
export class ZipNotShareableError extends Error {
  override readonly name = 'ZipNotShareableError';
  readonly code = 'zipNotShareable';

  constructor() {
    super('the file is no finished backup ZIP that may be shared');
  }
}

/** A finished ZIP that passed the check. The private constructor makes the check the only way in. */
export class ShareableZip {
  private constructor(
    /** The plain absolute path of the ZIP. */
    readonly path: string,
  ) {}

  /**
   * Checks `zipPath` right before it is shared: it is `backups/manual/<ms>/<name>.zip` in the
   * document directory, each of its folders is a folder and the ZIP a regular file (no link on the
   * way), and its end record is intact. Each manual backup has its own `<ms>` folder, so a path
   * that was shared once never holds other data later (ADR-0044).
   *
   * @throws {ZipNotShareableError} otherwise, also if a read failed.
   */
  static ofManualBackup(files: ShareableZipFiles, zipPath: string): ShareableZip {
    let shareable: boolean;
    try {
      shareable = isFinishedManualBackup(files, zipPath);
    } catch {
      // Dropped on purpose: an error of the platform can name the path (ADR-0012 §11).
      shareable = false;
    }
    if (!shareable) throw new ZipNotShareableError();
    return new ShareableZip(zipPath);
  }
}

function isFinishedManualBackup(files: ShareableZipFiles, zipPath: string): boolean {
  const backups = joinPath(files.documentDirectory, BACKUPS_FOLDER);
  const manual = joinPath(backups, MANUAL_BACKUPS_FOLDER);
  const folder = parentOf(zipPath);
  if (parentOf(folder) !== manual || !isManualBackupFolderName(nameOf(folder))) return false;
  if (!nameOf(zipPath).endsWith(ZIP_SUFFIX)) return false;
  if ([backups, manual, folder].some((path) => files.kind(path) !== 'directory')) return false;
  if (files.kind(zipPath) !== 'file') return false;
  const { size, tail } = files.readEnd(zipPath, END_RECORDS_MAX_LENGTH);
  return hasIntactEndRecord(tail, size);
}
