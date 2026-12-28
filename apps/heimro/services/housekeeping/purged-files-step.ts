/**
 * The purge's file step (ADR-0026 §4; #188, part 3 of #51): after a purge committed, deletes the
 * files of the purged rows that no file path column names any more. It fills both slots that wait
 * for it – `HousekeepingSlots.deletePurgedFiles` (the automatic purge) and
 * `ManualPurgeOptions.deletePurgedFiles` ("Endgültig löschen") – and adds no lock or check of its
 * own: both callers run it after the purge's last `COMMIT`, still under the data lock, in normal
 * mode only, and never while a restore marker exists.
 *
 * First, if a purged row named a path under `document/`, `<cache>/document-out/` is emptied as a whole
 * (ADR-0060 §8), since the name of a copy does not say which document it came from. It comes first so
 * that it happens whatever becomes of the stored files. Its failure is only reported and changes
 * neither the steps below nor the counts; step 1b of the next start empties the folder then.
 *
 * Then the steps, all synchronous, so nothing can run between the decision and the last unlink while
 * the caller holds the lock:
 * 1. `selectPurgedFilesToDelete` (home-core, #184) once, with the purge's `filePaths` as the only
 *    candidates – never a folder listing, so the orphan cleanup's D4/D5 are never bypassed. It
 *    applies D1's conditions; while one holds, it frees nothing. The step never trusts
 *    `filePaths` blindly: it deletes only what this selection returns.
 * 2. Only if something is deletable: the data folder and the `FileTree` (`stored-file-stat`).
 * 3. `deleteStoredFile` (#185) for each freed path, one after the other. Its result is a code; a
 *    file it could not delete never stops the others.
 *
 * A throw in step 1 or 2 deletes no stored file and goes to the caller, which reports it through
 * `HousekeepingStepFailedError` or `ManualPurgeStepFailedError` (codes only,
 * `describeHousekeepingError`). Nothing here undoes the purge: the rows are gone, and a file left
 * behind – by a throw, a failed delete or a crash between `COMMIT` and unlink – is an orphan for
 * the cleanup (ADR-0026 §5, #50). The order never leaves a row without its file: the purge
 * committed before this step starts, and a path any row still names is never freed.
 *
 * Derived copies (ADR-0026 §4): besides `document-out/` no preview, thumbnail or share copy of a
 * stored file exists outside `<cache>/photo-pipeline/`, which the start cleanup empties on its own
 * (ADR-0027 §8). A feature that adds such a copy must delete it in this step or sweep its folder by
 * a rule of its own.
 *
 * The step reports only the fixed errors of that emptying and returns counts only: no path, no ID,
 * no table, no platform message.
 */
import {
  selectPurgedFilesToDelete,
  type OpenScratchDatabase,
  type PurgedFilesHold,
  type RepositoryContext,
} from '@nordbrise/home-core';

import {
  removeDocumentCopiesSafely,
  type ReportDocumentCopiesError,
} from '../documents/document-copies';
import type { FileTree } from '../files/file-stat';
import { deleteStoredFile } from '../files/stored-file-delete';

/** The start of the stored path of every file of a document, below `data/files/`. */
const DOCUMENT_FOLDER_PREFIX = 'document/';

/** What the step needs; the live values come from `createLivePurgedFilesStep`. */
export interface PurgedFilesStepDeps {
  /** Opens the scratch database for the reference schema (`openExpoScratchDatabase`). */
  readonly openScratchDatabase: OpenScratchDatabase;
  /**
   * `<document>/data` as a plain absolute path without trailing `/`. Called only when a file is
   * deletable. May throw: then no file is deleted.
   */
  readonly dataFolder: () => string;
  /**
   * Loads the `FileTree` (`loadStoredFileStat`). Called only when a file is deletable. May throw
   * (`FileStatUnavailableError`): then no file is deleted.
   */
  readonly loadFileTree: () => FileTree;
  /**
   * Empties `<cache>/document-out/` (`removeLiveDocumentCopies`). Called once per run whose purged
   * rows named a document. May throw: that is reported, and the step goes on.
   */
  readonly removeDocumentCopies: (reportError: ReportDocumentCopiesError) => void;
  /** Receives what went wrong in that emptying, for development logs. */
  readonly reportError: ReportDocumentCopiesError;
}

/** What the step gets: the purge's write context and its candidate paths. Never logged. */
export interface PurgedFilesStepArgs {
  readonly context: RepositoryContext;
  /** `TrashPurgeResult` or `TrashGroupPurgeResult`: only `filePaths`, the candidates, is read. */
  readonly purge: { readonly filePaths: readonly string[] };
}

/**
 * What the step did, in distinct candidate paths. Counts and a code only: no path, no ID. #167
 * builds the calm note from `kept + failed`.
 */
export interface PurgedFilesCounts {
  /** Files unlinked. */
  readonly deleted: number;
  /** Candidates no file stood at any more (already gone); nothing to delete. */
  readonly missing: number;
  /** Candidates kept on purpose: still named by a row, breaking the path rule, or held by D1. */
  readonly kept: number;
  /**
   * Freed candidates whose delete did not succeed (`failed`, `not-a-file`, `outside-files`,
   * `invalid-path`): the entry stays, an orphan for the cleanup.
   */
  readonly failed: number;
  /** The D1 condition that kept every candidate, or null if none held. */
  readonly heldBy: PurgedFilesHold | null;
}

/** The file step over `deps`, to pass as `deletePurgedFiles` to the round or the manual purge. */
export function createPurgedFilesStep(
  deps: PurgedFilesStepDeps,
): (input: PurgedFilesStepArgs) => PurgedFilesCounts {
  return ({ context, purge }) => {
    if (purge.filePaths.some((path) => path.startsWith(DOCUMENT_FOLDER_PREFIX))) {
      removeDocumentCopiesSafely(deps.removeDocumentCopies, deps.reportError);
    }
    const selection = selectPurgedFilesToDelete(context.db, purge.filePaths, {
      openScratchDatabase: deps.openScratchDatabase,
    });
    const counts = { deleted: 0, missing: 0, kept: selection.kept, failed: 0 };
    if (selection.deletable.length > 0) {
      const dataFolder = deps.dataFolder();
      const tree = deps.loadFileTree();
      for (const path of selection.deletable) {
        const result = deleteStoredFile(tree, dataFolder, path);
        if (result === 'deleted') counts.deleted += 1;
        else if (result === 'missing') counts.missing += 1;
        else counts.failed += 1;
      }
    }
    return Object.freeze({ ...counts, heldBy: selection.heldBy });
  };
}
