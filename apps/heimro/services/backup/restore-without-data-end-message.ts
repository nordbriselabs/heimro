/**
 * The messages for the end of a restore where there was no data (#518, ADR-0057 §3), for
 * `runRestoreWithoutData`, whose outcomes look like those of `runRestore` (`restore-end-message.ts`). From the
 * texts of `de.ts` under `restoreWithoutData`, and those of `restoreEnd` that are true here as well.
 *
 * No message says that data from before is back, that a safety backup was made, or what older data is on the
 * device: nobody looked. None holds a path, a folder name, a cause or an error text.
 */
import type { TFunction } from 'i18next';

import {
  labelled,
  nextTry,
  restoredLines,
  type RestoreEnd,
  type RestoreEndMessage,
  type RestoreEndTextDeps,
} from './restore-end-message';
import { whyStartRefusesWithoutData } from './restore-start';
import type { RestoreStopCause } from './run-restore';

/**
 * Maps the end of a restore without existing data to its message.
 *
 * @param end null if it ended with an error instead of an outcome (`ShownRestore.result`), which happens
 *   only before anything was changed.
 */
export function restoreWithoutDataEndMessage(
  end: RestoreEnd | null,
  deps: RestoreEndTextDeps,
): RestoreEndMessage {
  const { t } = deps;
  if (end === null) {
    return {
      title: t('restoreEnd.notRestoredTitle'),
      lines: [t('restoreWithoutData.end.noResult')],
      actions: labelled(['retry', 'contact-support', 'continue'], t),
    };
  }
  switch (end.status) {
    case 'restored': {
      const isOpen = end.started.status.kind === 'ready';
      return {
        title: isOpen ? t('restoreEnd.restored.title') : t('restoreEnd.restored.notOpenTitle'),
        lines: restoredLines(end, deps),
        actions: labelled(['continue'], t),
      };
    }
    case 'undone': {
      const canRetry = whyStartRefusesWithoutData(end.started) === null;
      return {
        title: t('restoreWithoutData.end.undone.title'),
        lines: [
          t('restoreWithoutData.end.undone.message'),
          t('restoreWithoutData.end.undone.olderData'),
          ...(canRetry ? [nextTry(end.check, t)] : restartLines(t)),
        ],
        actions: labelled(
          canRetry ? ['retry', 'contact-support', 'continue'] : ['contact-support', 'continue'],
          t,
        ),
      };
    }
    case 'cancelled':
    // Only a restore that replaces data asks that question; this is here for the type.
    case 'folder-fallback-declined':
      return {
        title: t('restoreEnd.cancelled.title'),
        lines: [t('restoreWithoutData.end.cancelled')],
        actions: labelled(['continue'], t),
      };
    case 'restart-required':
      return restartMessage(end, t);
  }
}

/** The stops before `restore-staging/` can have a number; after every other the next start finds out. */
const SURELY_NOT_RESTORED: ReadonlySet<RestoreStopCause> = new Set<RestoreStopCause>([
  'check-connection',
  'earlier-restore',
]);

function restartMessage(
  { cause, restored }: Extract<RestoreEnd, { readonly status: 'restart-required' }>,
  t: TFunction,
): RestoreEndMessage {
  const actions = labelled(['continue'], t);
  if (restored) {
    return {
      title: t('restoreEnd.restart.restoredTitle'),
      lines: [t('restoreEnd.restart.restored'), t('restoreEnd.restart.closeApp')],
      actions,
    };
  }
  return {
    title: t('restoreEnd.restart.title'),
    lines: [
      SURELY_NOT_RESTORED.has(cause)
        ? t('restoreWithoutData.end.restart.unchanged')
        : t('restoreWithoutData.end.restart.unclear'),
      ...restartLines(t),
    ],
    actions,
  };
}

function restartLines(t: TFunction): readonly string[] {
  return [t('restoreEnd.restart.closeApp'), t('restoreWithoutData.end.restart.next')];
}
