/**
 * The message of a restore that has ended, for the view over the screens (#512): picks the texts of
 * `restore-start-message.ts` (refused), `restore-failure-message.ts` (failed with a code) or
 * `restore-end-message.ts` (every other end), and what the support draft says about it.
 *
 * After a restore where there was no data (`runRestoreWithoutData`) the texts of the last one would be
 * wrong: they speak of the data before. Those ends keep a neutral text until #518.
 */
import { failedRestoreDiagnosis } from '../support/backup-diagnosis';
import type { SupportDiagnosis } from '../support/contact-support';
import {
  restoreEndMessage,
  type RestoreEnd,
  type RestoreEndAction,
  type RestoreEndTextDeps,
} from './restore-end-message';
import { restoreFailureMessage, type RestoreFailureAction } from './restore-failure-message';
import { restoreStartMessage } from './restore-start-message';
import type { EndedRestore } from './shown-restore';

/** The title, paragraphs and buttons of a result, ready to show. */
interface Texts {
  readonly title: string;
  /** The paragraphs, in order. */
  readonly lines: readonly string[];
  /** The buttons, in order, each with its label. The last one is `continue`. */
  readonly actions: readonly {
    readonly action: RestoreEndAction | RestoreFailureAction;
    readonly label: string;
  }[];
}

/** The message of a result. */
export interface RestoreResultMessage extends Texts {
  /** What "Support kontaktieren" puts in the draft; undefined if there is no code to name. */
  readonly diagnosis: SupportDiagnosis | undefined;
}

/** Maps a restore that has ended to its message. */
export function restoreResultMessage(
  { result, withoutData, failures }: EndedRestore,
  deps: RestoreEndTextDeps,
): RestoreResultMessage {
  if (result === null) return { ...endTexts(null, withoutData, deps), diagnosis: undefined };
  const { outcome, database } = result;
  switch (outcome.status) {
    case 'refused':
      return {
        ...restoreStartMessage(outcome, deps.t),
        diagnosis:
          outcome.reason === 'cleanup-failed'
            ? { code: outcome.code, details: outcome.failedSteps }
            : undefined,
      };
    case 'failed': {
      const count = failures ?? { code: outcome.failure.code, times: 1 };
      const isDataOpen = database?.status.kind === 'ready';
      return {
        ...restoreFailureMessage(outcome, { count, isDataOpen }, deps),
        diagnosis: failedRestoreDiagnosis(outcome),
      };
    }
    default:
      return { ...endTexts(outcome, withoutData, deps), diagnosis: undefined };
  }
}

function endTexts(end: RestoreEnd | null, withoutData: boolean, deps: RestoreEndTextDeps): Texts {
  if (!withoutData) return restoreEndMessage(end, deps);
  const { t } = deps;
  return {
    title: t('shownRestore.ended.title'),
    lines: [t('shownRestore.ended.message')],
    actions: [{ action: 'continue', label: t('shownRestore.ended.confirm') }],
  };
}
