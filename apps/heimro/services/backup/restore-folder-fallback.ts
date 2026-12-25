/**
 * The folder fallback of a restore, from the offer of R8 to the marker of R9 (ADR-0013 §6, ADR-0048 §1,
 * ADR-0052): there is no safety backup, so P1 keeps the old data as `data.damaged-<created_at>/`. It has
 * two steps:
 *
 * 1. `askFolderFallback`: the second, explicit confirmation. Each reason of the offer has its own
 *    question. Without a "yes" the restore ends, and nothing was written; that is no error.
 * 2. `commitFolderFallback`, only after the "yes": first every manual backup that may be restorable gets
 *    a `keep.mark`, then R9 writes the marker with `safety` `folder`. A backup that cannot be protected
 *    is only reported and named in the result (ADR-0054, addendum point 4): the restore deletes no
 *    manual backup.
 *
 * A cancel counts up to the start of step 2, and not after it. If the app ends while the backups are
 * being protected, there is no marker, and an offer because of unreadable data still counts for the
 * next try: the note of the blocked restore is only touched after that.
 *
 * `data/` is never touched here. The caller ran R0 to R8 and holds the same data lock, with writes
 * blocked, from R8 to the end of R9, also while the user is asked: `restore-to-marker.ts`, which
 * also looks at the cancel signal one last time between the two steps.
 */
import { reportingThatNeverThrows } from '../report-safely';
import {
  CANCELLED,
  protectWithoutSafetyBackup,
  type BackupStepFiles,
  type CancelSignal,
  type ProtectionWithoutSafetyBackup,
  type ReportBackup,
} from './backup-service';
import { commitChosenFolder, type CommitChosenFolderOptions } from './restore-chosen-folder';
import { commitRestore, type CommitRestoreOutcome } from './restore-commit';
import type { ChosenFolderOffer, RestoreSafetyBackupOutcome } from './restore-safety-backup';

/** An offer of R8, for either reason. */
export type FolderFallbackOffer = Extract<
  RestoreSafetyBackupOutcome,
  { readonly status: 'folder-fallback-offered' }
>;

/** R8's offer because SQLite cannot read `data/home.db`. */
type NoHandleOffer = Exclude<FolderFallbackOffer, ChosenFolderOffer>;

/**
 * The question for each reason. Each resolves to true only for an explicit "yes" to exactly this
 * question. The data lock stays held until it settles, so it has to settle, too, if the user cancels
 * or leaves the screen.
 */
export interface FolderFallbackQuestions {
  readonly 'no-handle': (offer: NoHandleOffer) => Promise<boolean>;
  /** Says what cannot be read, and never "damaged" (`ChosenFolderOffer`). */
  readonly unreadable: (offer: ChosenFolderOffer) => Promise<boolean>;
}

/** What `askFolderFallback` needs. */
export interface AskFolderFallbackOptions {
  readonly offer: FolderFallbackOffer;
  readonly questions: FolderFallbackQuestions;
  readonly signal: CancelSignal;
  readonly report: ReportBackup;
}

/** The user said yes to this offer. */
export interface ConfirmedFolderFallback {
  readonly status: 'confirmed';
  readonly offer: FolderFallbackOffer;
}

/** How the second confirmation ended. After every end but `confirmed` the restore ends, too. */
export type FolderFallbackAnswer =
  | ConfirmedFolderFallback
  /** No explicit "yes". */
  | { readonly status: 'declined' }
  | { readonly status: 'cancelled' };

/** Reported if a question fails: only fixed names, since its error can be anything. */
const QUESTION_FAILED = Object.freeze({
  name: 'FolderFallbackQuestionFailed',
  code: 'folderFallbackQuestionFailed',
  step: 'R8-confirm',
});

/**
 * Asks the question for the reason of `offer`. A cancel wins over the answer. Never rejects: a
 * question that fails is reported and is no "yes", and what `report` throws is dropped.
 */
export async function askFolderFallback({
  offer,
  questions,
  signal,
  report,
}: AskFolderFallbackOptions): Promise<FolderFallbackAnswer> {
  if (signal.aborted) return CANCELLED;
  let saidYes = false;
  try {
    saidYes =
      offer.reason === 'no-handle'
        ? await questions['no-handle'](offer)
        : await questions.unreadable(offer);
  } catch {
    reportingThatNeverThrows(() => report(QUESTION_FAILED))(QUESTION_FAILED);
  }
  if (signal.aborted) return CANCELLED;
  return saidYes ? { status: 'confirmed', offer } : { status: 'declined' };
}

/** What `commitFolderFallback` needs. */
export interface CommitFolderFallbackOptions {
  /** What `askFolderFallback` returned for the offer of this restore's R8. */
  readonly confirmed: ConfirmedFolderFallback;
  readonly files: BackupStepFiles;
  readonly blockedNote: CommitChosenFolderOptions['blockedNote'];
  /** R9; its `safety` is always `folder` here. Its `report` gets the failed protections, too. */
  readonly commit: CommitChosenFolderOptions['commit'];
}

/** How step 2 ended. What was protected stays protected, whatever R9 did. */
export interface FolderFallbackResult extends ProtectionWithoutSafetyBackup {
  /** How R9 ended; it means what it means after `commitRestore`. */
  readonly commit: CommitRestoreOutcome;
}

/**
 * Protects the manual backups, then writes the marker, see the module comment.
 *
 * Never rejects: every failure is in the result, and what `report` throws is dropped.
 */
export async function commitFolderFallback({
  confirmed: { offer },
  files,
  blockedNote,
  commit,
}: CommitFolderFallbackOptions): Promise<FolderFallbackResult> {
  const report: ReportBackup = (entry) =>
    reportingThatNeverThrows(() => commit.report(entry))(entry);
  const protection = await protectWithoutSafetyBackup({ files, report });
  const outcome =
    offer.reason === 'no-handle'
      ? await commitRestore({ ...commit, safety: 'folder' })
      : await commitChosenFolder({ offer, blockedNote, files, commit });
  return { ...protection, commit: outcome };
}
