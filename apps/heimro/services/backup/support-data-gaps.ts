/**
 * What support data could not pack (ADR-0050, #339): counts for the manifest and the screen, never a
 * path, a name or an error. The size estimate of the safety backup counts the same gaps, to know
 * whether it is only a lower bound (`safety-backup-estimate.ts`).
 */
import type { SupportDataSourceFiles } from './support-data-sources';

/** What is missing in one support data file. All 0: everything found was packed. */
export interface MissingSupportData {
  /** `home.db` files, and copies in `snapshots/` (ADR-0051; ADR-0061 §3), that are there but missing. */
  readonly databaseFiles: number;
  /** `home.db-wal` files that are there but could not be packed. */
  readonly walFiles: number;
  /** Known entries in `files/` that could not be packed. */
  readonly storedFiles: number;
  /** Folders whose content is not fully known, so more may be missing than the counts say. */
  readonly folders: number;
}

/** The part of the support data a gap belongs to. */
export type GapKind = keyof MissingSupportData;

/** What the walk of `support-data-sources.ts` does with what it cannot pack. */
export interface SourceGaps {
  /** Reading an entry threw `error`. Returning means: go on without it. */
  unreadable(kind: GapKind, error: unknown): void;
  /** An entry is there but is nothing support data packs: a link, another type, a bad name. */
  leftOut(kind: GapKind): void;
  /** A file's real path lies outside its data folder: throw `error`, or go on without the file. */
  leadsOutside(kind: GapKind, error: Error): void;
  /** Listing the folder `path` threw `error`: the names to go on with. */
  listFailed(path: string, error: unknown): readonly string[];
}

/** The file access counting gaps needs. */
export interface GapTolerantFiles extends SupportDataSourceFiles {
  /**
   * The names in the folder `path` as far as the system gives them, without looking at the entries.
   * May lack names, or be empty, without any error: only for a folder `list` failed for.
   */
  listPossiblyIncomplete(path: string): readonly string[];
}

/** Counts every gap and goes on, except after a file that leads outside its data folder. */
export class CountedGaps implements SourceGaps {
  private readonly counts = { databaseFiles: 0, walFiles: 0, storedFiles: 0, folders: 0 };

  constructor(private readonly files: Pick<GapTolerantFiles, 'listPossiblyIncomplete'>) {}

  /** The error is dropped: it can name a path (ADR-0012 §11). */
  unreadable(kind: GapKind): void {
    this.counts[kind] += 1;
  }

  leftOut(kind: GapKind): void {
    this.counts[kind] += 1;
  }

  /** Ends the walk: support data never holds a file from elsewhere in the sandbox. */
  leadsOutside(_kind: GapKind, error: Error): void {
    throw error;
  }

  listFailed(path: string): readonly string[] {
    this.counts.folders += 1;
    try {
      return this.files.listPossiblyIncomplete(path);
    } catch {
      return [];
    }
  }

  /** The counts so far. */
  read(): MissingSupportData {
    return { ...this.counts };
  }
}

/** Whether anything is missing, or may be. */
export function isIncomplete(missing: MissingSupportData): boolean {
  return lacksDatabaseFile(missing) || missing.storedFiles > 0 || missing.folders > 0;
}

/** Whether a `home.db` or `home.db-wal` is missing, so entries or the latest changes may be too. */
export function lacksDatabaseFile(missing: MissingSupportData): boolean {
  return missing.databaseFiles > 0 || missing.walFiles > 0;
}
