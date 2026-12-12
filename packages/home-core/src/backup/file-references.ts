/**
 * The file reference rules of ADR-0012 R6 for a restore's staged copy: every stored path the
 * migrated copy references is staged with its manifest size or listed in `missing_files`, and
 * every path in `missing_files` is referenced. Pure: the caller reads the references from the copy
 * and passes the checked manifest. Internal: not exported from `src/index.ts`.
 *
 * The staged files are the manifest's file entries. R2 writes each of them, and nothing else, into
 * a new, empty `restore-staging/` with exactly the manifest's size, and R3 verifies its SHA-256, so
 * a file entry of the manifest is a staged file with its manifest size. Nothing here reads a file
 * system.
 */
import type { Result } from '../entities/validation';
import { reportableName } from './checks/check-failure';
import type { BackupCorruptedDetail } from './errors';
import { FILES_PREFIX } from './format';
import type { BackupManifest } from './manifest-types';

/** The distinct valid stored paths one file path column of the copy holds, trashed rows included. */
export interface ColumnFileReferences {
  readonly table: string;
  readonly column: string;
  readonly paths: readonly string[];
}

/**
 * Checks `references` against `manifest`, in this order; the first failure ends it:
 * 1. every path of every column is a staged file or in `missing_files`. A failure is
 *    `file-reference` with the first column, in the order given, that references a path that is
 *    neither, and how many distinct such paths it holds;
 * 2. every path in `missing_files` is referenced by some column. A failure is `file-reference`
 *    with how many are not, and no table or column.
 *
 * Neither failure names a path: a path is a stored value (ADR-0012 R6).
 *
 * @returns the staged stored paths (relative to `files/`) that no column references, sorted, for
 *   the app to delete; or the failure as `backup-corrupted`.
 */
export function checkFileReferences(
  references: readonly ColumnFileReferences[],
  manifest: Pick<BackupManifest, 'entries' | 'missingFiles'>,
): Result<readonly string[], BackupCorruptedDetail> {
  const staged = stagedPaths(manifest);
  const missing = new Set(manifest.missingFiles);
  for (const reference of references) {
    const unknown = reference.paths.filter((path) => !staged.has(path) && !missing.has(path));
    if (unknown.length > 0) {
      return fileReferenceFailure(unknown.length, reference);
    }
  }
  const referenced = new Set(references.flatMap((reference) => reference.paths));
  const unreferencedMissing = manifest.missingFiles.filter((path) => !referenced.has(path));
  if (unreferencedMissing.length > 0) return fileReferenceFailure(unreferencedMissing.length);
  const unreferencedStaged = [...staged].filter((path) => !referenced.has(path)).sort();
  return { ok: true, value: Object.freeze(unreferencedStaged) };
}

/** The stored paths of the manifest's file entries; the database entry is none of them. */
function stagedPaths(manifest: Pick<BackupManifest, 'entries'>): ReadonlySet<string> {
  return new Set(
    manifest.entries
      .filter((entry) => entry.path.startsWith(FILES_PREFIX))
      .map((entry) => entry.path.slice(FILES_PREFIX.length)),
  );
}

/**
 * `file-reference` with `count`, and the column's table and name where there is one and it is
 * reportable (`reportableName`).
 */
function fileReferenceFailure(
  count: number,
  column?: Pick<ColumnFileReferences, 'table' | 'column'>,
): { readonly ok: false; readonly error: BackupCorruptedDetail } {
  const table = reportableName(column?.table ?? null);
  const columnName = reportableName(column?.column ?? null);
  return {
    ok: false,
    error: Object.freeze({
      code: 'backup-corrupted',
      reason: 'file-reference',
      ...(table === null ? {} : { table }),
      ...(columnName === null ? {} : { column: columnName }),
      count,
    }),
  };
}
