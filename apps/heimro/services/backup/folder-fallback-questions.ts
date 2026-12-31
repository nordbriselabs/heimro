/**
 * The second question of a running restore, one dialog for each reason R8 can offer the folder fallback
 * for (#511, ADR-0013 §6, ADR-0052 with its addendum, point 2). `askFolderFallback` asks them, and only
 * after such an offer: every other failure of the safety backup ends the restore without a question.
 *
 * - `no-handle`: SQLite cannot read the database at all. Nothing asked for a restart before, so the text
 *   names one as something to try first.
 * - `unreadable`: the same kind of failure came back after a full restart.
 *
 * Both say what a yes does (R9 and P1): there is no safety backup, the old data stays as a folder that
 * this version cannot open, and deleting the app deletes it. Never that the data is damaged: a read that
 * fails proves nothing about it.
 *
 * **Sharing never waits for the data lock.** The restore holds it until the question settles, so whatever
 * takes it would hang for good. So only a manual backup is offered: its ZIP is shared as it is, and it
 * stays on the device, since this way to restore deletes no finished backup. A safety backup is shared as
 * a copy and support data is written, both under the lock. For these the text names the way: cancel, share,
 * start again.
 */
import type { TFunction } from 'i18next';

import type { AskDialog } from '../dialog';
import type { CancelSignal, ReportBackup } from './backup-service';
import type { ShareableManualBackup } from './previous-manual-backup';
import type { FolderFallbackQuestions } from './restore-folder-fallback';
import { askShareFirst } from './share-first-question';

/** What the texts are built with. */
export interface FolderFallbackTextDeps {
  readonly t: TFunction;
  /** The date and time of a backup, from ms UTC, as the backup screen shows them (`momentOf`). */
  readonly formatMoment: (ms: number) => string;
}

/** What `createFolderFallbackQuestions` needs. */
export interface FolderFallbackQuestionOptions {
  readonly ask: AskDialog;
  /** The newest manual backup whose ZIP ends intact, or null. Only reads; never takes the data lock. */
  readonly findShareable: () => ShareableManualBackup | null;
  /** Opens the share dialog for the ZIP (`shareLiveManualBackup`); never takes the data lock. */
  readonly share: (zipPath: string) => Promise<void>;
  /** The cancel of the restore: after it no further dialog comes. */
  readonly signal: CancelSignal;
  readonly texts: FolderFallbackTextDeps;
  readonly report: ReportBackup;
}

/** The questions for `LiveRestoreRequest.questions`. Each is true only for "Trotzdem ersetzen". */
export function createFolderFallbackQuestions(
  options: FolderFallbackQuestionOptions,
): FolderFallbackQuestions {
  const { t } = options.texts;
  return {
    'no-handle': () =>
      askFallback(options, [
        t('folderFallback.cause.noHandle'),
        t('folderFallback.restartFirst'),
        t('restoreEnd.restart.closeApp'),
      ]),
    unreadable: ({ unreadable }) =>
      askFallback(options, [
        unreadable.kind === 'stored-files'
          ? t('folderFallback.cause.storedFiles')
          : t('folderFallback.cause.database'),
      ]),
  };
}

async function askFallback(
  { ask, findShareable, share, signal, texts, report }: FolderFallbackQuestionOptions,
  cause: readonly string[],
): Promise<boolean> {
  const { t, formatMoment } = texts;
  const backup = findShareable();
  const result = [t('folderFallback.kept'), t('folderFallback.cancelled')];
  const shareLines =
    backup === null
      ? [t('folderFallback.share.elsewhere')]
      : [
          t('folderFallback.share.first', { moment: formatMoment(backup.takenAt) }),
          t('folderFallback.share.others'),
        ];
  return askShareFirst({
    ask,
    question: {
      title: t('folderFallback.title'),
      lines: [...cause, ...shareLines, ...result],
    },
    labels: {
      share: t('folderFallback.action.share'),
      shareAgain: t('restoreConfirmation.action.shareAgain'),
      cancel: t('restoreConfirmation.action.cancel'),
      replace: t('folderFallback.action.replace'),
      back: t('restoreConfirmation.action.back'),
    },
    offer:
      backup === null
        ? null
        : {
            share: () => share(backup.shareablePath),
            afterShare: {
              title: t('folderFallback.afterShare.title'),
              lines: [t('folderFallback.afterShare.message'), ...result],
            },
            failed: () => ({
              title: t('backup.shareFailed.title'),
              lines: [t('folderFallback.shareFailed')],
            }),
          },
    signal,
    report,
  });
}
