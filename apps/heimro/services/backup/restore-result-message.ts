/**
 * The message of a restore that has ended, for the view over the screens (#512): picks the texts of
 * `restore-start-message.ts` (refused), `restore-failure-message.ts` (failed with a code) or
 * `restore-end-message.ts` (every other end), and what the support draft says about it.
 *
 * After a restore where there was no data (`runRestoreWithoutData`) the texts of the last one would be
 * wrong: they speak of the data before. Those ends have `restore-without-data-end-message.ts`.
 */
import { failedRestoreDiagnosis } from '../support/backup-diagnosis';
import type { SupportDiagnosis } from '../support/contact-support';
import type { LiveRestoreResult } from './expo-restore';
import {
  restoreEndMessage,
  type RestoreEnd,
  type RestoreEndAction,
  type RestoreEndTextDeps,
} from './restore-end-message';
import { restoreFailureMessage, type RestoreFailureAction } from './restore-failure-message';
import { restoreStartMessage } from './restore-start-message';
import { restoreWithoutDataEndMessage } from './restore-without-data-end-message';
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
  { result, withoutData, actions, failures }: EndedRestore,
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
      // Only the caller knows where the backup came from, and passes this for one of the lists alone.
      const isListed = actions['pick-from-list'] !== undefined;
      return {
        ...restoreFailureMessage(outcome, { count, isDataOpen, isListed, withoutData }, deps),
        diagnosis: failedRestoreDiagnosis(outcome),
      };
    }
    case 'undone':
      return {
        ...endTexts(outcome, withoutData, deps),
        diagnosis: {
          code: 'restore-undone',
          details: outcome.check === null ? [] : [outcome.check],
        },
      };
    default:
      return { ...endTexts(outcome, withoutData, deps), diagnosis: undefined };
  }
}

/**
 * Whether the message about `result` has "Erneut versuchen", so that the copy of the picked file is still
 * needed (`ChosenBackupFile.restore`). Asks the message itself: the two can never disagree. How often it
 * failed and whether it is a backup of the lists change other buttons, never this.
 */
export function offersRetry(
  { result, withoutData }: Pick<EndedRestore, 'result' | 'withoutData'>,
  deps: RestoreEndTextDeps,
): boolean {
  const { actions } = restoreResultMessage(
    { kind: 'ended', result, withoutData, actions: {}, failures: null },
    deps,
  );
  return actions.some(({ action }) => action === 'retry');
}

function endTexts(end: RestoreEnd | null, withoutData: boolean, deps: RestoreEndTextDeps): Texts {
  return withoutData ? restoreWithoutDataEndMessage(end, deps) : restoreEndMessage(end, deps);
}
