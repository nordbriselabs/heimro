/**
 * The end of the chosen folder way (ADR-0052, addendum points 2 and 4): R9 without a safety backup,
 * after R8 offered to keep unreadable data as a folder and the user explicitly said yes. It is the
 * only way to a marker after such an offer. In this order:
 *
 * 1. The note of the blocked restore (`restore-blocked-note.ts`) is deleted and shown to be gone.
 *    One that stayed would count against the restored data. This runtime forgets the failure, too.
 * 2. `pending.zip` and `pending.zip.partial` are free. R8 may have left a partial file it could not
 *    delete, and with `safety` `folder` in the marker no such file may be there.
 * 3. `commitRestore` with `safety` `folder`.
 *
 * If 1 or 2 fails, there is no marker, and R9 was never asked. If the restore ends before the marker,
 * the note is written anew and this runtime may offer again. Two ends leave neither, since the next
 * start may change `data/`: a marker that may exist, and an end that needs a restart, because then an
 * earlier restore holds the latch or left its marker.
 *
 * `data/` is never touched here. The caller holds the data lock, with writes blocked, ran R0 to R8 and
 * protected the manual backups (ADR-0048 §1); `restore-folder-fallback.ts` does that last part.
 */
import { reportingThatNeverThrows } from '../report-safely';
import {
  commitRestore,
  MARKER_NOT_WRITTEN,
  type CommitRestoreOptions,
  type CommitRestoreOutcome,
} from './restore-commit';
import type { BlockedNotePort, ChosenFolderOffer } from './restore-safety-backup';
import { arePendingNamesFree, type SafetyBackupOptions } from './safety-backup';

/** What `commitChosenFolder` needs. */
export interface CommitChosenFolderOptions {
  /** The offer of this restore's R8 that the user explicitly said yes to. */
  readonly offer: ChosenFolderOffer;
  readonly blockedNote: Pick<BlockedNotePort, 'end' | 'write' | 'rememberOutlived'>;
  readonly files: Pick<SafetyBackupOptions['files'], 'documentDirectory' | 'kind'>;
  /** R9; its `safety` is always `folder` here. */
  readonly commit: Omit<CommitRestoreOptions, 'safety'>;
}

/**
 * Writes the marker for the chosen folder way, see the module comment. The outcomes mean what they
 * mean after `commitRestore`; the caller treats them the same way.
 *
 * Never rejects: every failure is in the outcome, and what `report` throws is dropped.
 */
export async function commitChosenFolder({
  offer,
  blockedNote,
  files,
  commit,
}: CommitChosenFolderOptions): Promise<CommitRestoreOutcome> {
  const { kind } = offer.unreadable;
  const refuse = (step: string): CommitRestoreOutcome => {
    const entry = { ...MARKER_NOT_WRITTEN, step: `R9-${step}` };
    reportingThatNeverThrows(() => commit.report(entry))(entry);
    return { status: 'not-written', restartRequired: false };
  };

  if (!blockedNote.end()) {
    // Whatever still sits at the name stays as it is.
    blockedNote.rememberOutlived(kind);
    return refuse('note-left');
  }
  const taken = whyNamesAreNotFree(files);
  const outcome =
    taken === null ? await commitRestore({ ...commit, safety: 'folder' }) : refuse(taken);
  if (outcome.status === 'not-written' && !outcome.restartRequired) {
    blockedNote.write(kind);
    blockedNote.rememberOutlived(kind);
  }
  return outcome;
}

/** The step to report, or null if nothing sits at the names of a pending safety backup. */
function whyNamesAreNotFree(files: CommitChosenFolderOptions['files']): string | null {
  try {
    return arePendingNamesFree(files) ? null : 'pending-taken';
  } catch {
    return 'pending-unknown';
  }
}
