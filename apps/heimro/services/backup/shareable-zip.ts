/**
 * What may go into the system's share dialog (ADR-0012 §6, ADR-0044 "Allowed use"): only a finished
 * manual backup, one-time copy of a safety backup or support data ZIP whose end record was just read
 * back intact, never `safety.zip` or `pending.zip` themselves. `expo-sharing` itself accepts any
 * path the app can read, `home.db` included, so the share adapter (`expo-share-zip.ts`) takes a
 * `ShareableZip`, never a string, and only the checks here can create one.
 */
import { END_RECORDS_MAX_LENGTH, hasIntactEndRecord } from '@nordbrise/home-core';

import { joinPath, nameOf, parentOf } from '../database/paths';
import type { FileStat } from '../files/file-stat';
import { BACKUPS_FOLDER, MANUAL_BACKUPS_FOLDER, ZIP_SUFFIX } from './backup-layout';
import type { LeftoverFiles } from './leftover-cleanup';
import { isManualBackupFolderName } from './manual-backup-folders';
import { isSharedBackupZipPath } from './safety-backup-copy';
import { isSupportDataZipPath } from './support-data';

/** The read-only file operations of the check; `kind` never follows a link. */
export type ShareableZipFiles = Pick<LeftoverFiles, 'documentDirectory' | 'kind' | 'readEnd'>;

/** The read-only file operations of the checks of a ZIP that lies in the cache. */
export interface CachedZipFiles extends Pick<LeftoverFiles, 'readEnd'> {
  /** The app's cache directory, a plain absolute path without trailing `/`. */
  readonly cacheDirectory: string;
  readonly fileStat: FileStat;
}

/** The file may not be shared, or could not be checked. Holds no path and no `cause`. */
export class ZipNotShareableError extends Error {
  override readonly name = 'ZipNotShareableError';
  readonly code = 'zipNotShareable';

  constructor() {
    super('the file is no finished backup ZIP that may be shared');
  }
}

/** A finished ZIP that passed the check. The private constructor makes the checks the only way in. */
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
    return ShareableZip.ifTrue(() => isFinishedManualBackup(files, zipPath), zipPath);
  }

  /**
   * Checks `zipPath` right before it is shared: it is a finished support data ZIP in its own random
   * folder below `<cache>/support/`, reached without a link, and its end record is intact. Each
   * support data file has a new folder, so the path never holds other data later either.
   *
   * @throws {ZipNotShareableError} otherwise, also if a read failed.
   */
  static ofSupportData(files: CachedZipFiles, zipPath: string): ShareableZip {
    return ShareableZip.ifTrue(
      () => isSupportDataZipPath(files.cacheDirectory, zipPath) && isIntactInCache(files, zipPath),
      zipPath,
    );
  }

  /**
   * Checks `zipPath` right before it is shared: it is a finished one-time copy of a safety backup in
   * its own random folder below `<cache>/shared-backup/`, reached without a link, and its end record
   * is intact. `copySafetyBackup` gives a copy this name only after comparing its size and SHA-256
   * with the source's.
   *
   * @throws {ZipNotShareableError} otherwise, also if a read failed.
   */
  static ofSafetyBackupCopy(files: CachedZipFiles, zipPath: string): ShareableZip {
    return ShareableZip.ifTrue(
      () => isSharedBackupZipPath(files.cacheDirectory, zipPath) && isIntactInCache(files, zipPath),
      zipPath,
    );
  }

  private static ifTrue(check: () => boolean, zipPath: string): ShareableZip {
    let shareable: boolean;
    try {
      shareable = check();
    } catch {
      // Dropped on purpose: an error of the platform can name the path (ADR-0012 §11).
      shareable = false;
    }
    if (!shareable) throw new ZipNotShareableError();
    return new ShareableZip(zipPath);
  }
}

/** Whether a regular file with an intact ZIP end sits at `zipPath`, reached without a link. */
function isIntactInCache(files: CachedZipFiles, zipPath: string): boolean {
  const { cacheDirectory, fileStat } = files;
  // `lstat` sees a link at the ZIP itself, the real path one on the way to it.
  if (fileStat.lstat(zipPath)?.type !== 'file') return false;
  const namedPath = `${fileStat.realpath(cacheDirectory)}${zipPath.slice(cacheDirectory.length)}`;
  return fileStat.realpath(zipPath) === namedPath && endsIntact(files, zipPath);
}

function isFinishedManualBackup(files: ShareableZipFiles, zipPath: string): boolean {
  const backups = joinPath(files.documentDirectory, BACKUPS_FOLDER);
  const manual = joinPath(backups, MANUAL_BACKUPS_FOLDER);
  const folder = parentOf(zipPath);
  if (parentOf(folder) !== manual || !isManualBackupFolderName(nameOf(folder))) return false;
  if (!nameOf(zipPath).endsWith(ZIP_SUFFIX)) return false;
  if ([backups, manual, folder].some((path) => files.kind(path) !== 'directory')) return false;
  if (files.kind(zipPath) !== 'file') return false;
  return endsIntact(files, zipPath);
}

function endsIntact(files: Pick<LeftoverFiles, 'readEnd'>, zipPath: string): boolean {
  const { size, tail } = files.readEnd(zipPath, END_RECORDS_MAX_LENGTH);
  return hasIntactEndRecord(tail, size);
}
