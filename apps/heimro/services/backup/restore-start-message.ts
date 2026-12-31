/**
 * The messages for a restore that did not begin (#504): why, that this try changed none of the data, and
 * what now, from the texts of `de.ts` under `restoreStart` (`apps/heimro/CLAUDE.md` → "Error messages").
 * For `runRestore` and `runRestoreWithoutData`.
 *
 * "Erneut versuchen" is offered only where the next try looks anew at what refused this one. Every other
 * refusal stays until the user did something first or closed the app completely.
 *
 * No message holds a path, a folder name, a cause or an error text. Nothing shows them yet (#512).
 */
import type { TFunction } from 'i18next';

import type { LiveRestoreResult } from './expo-restore';
import type { LeftoverCleanupStep } from './leftover-cleanup';
import { labelled, type RestoreEndAction, type RestoreEndMessage } from './restore-end-message';

/** Every way a restore can be refused before it begins. */
export type RestoreNotBegun = Extract<LiveRestoreResult['outcome'], { readonly status: 'refused' }>;

/** Why it was refused, with a leftover that only the next start can clear as a reason of its own. */
type Reason = RestoreNotBegun['reason'] | 'leftover-stuck';

/** What the user can do. */
type WayOn =
  /** What the text of the reason says; nothing failed. */
  | 'as-told'
  /** The same, or ask for help. */
  | 'as-told-or-support'
  /** Only closing the app completely can help. */
  | 'restart'
  /** The next try looks anew. If it fails again, a restart can help, but nobody can promise it. */
  | 'retry';

/** A reason without an entry fails the type check, and so does one without a text. */
const WAY_ON: Readonly<Record<Reason, WayOn>> = {
  'photo-save-open': 'as-told',
  'restore-running': 'as-told',
  'restore-recovery-failed': 'as-told-or-support',
  'data-not-missing': 'as-told-or-support',
  'restart-required': 'restart',
  'data-folder-unexpected': 'restart',
  'restore-recovery-needed': 'restart',
  'restore-marker': 'restart',
  'earlier-runtime': 'restart',
  'second-connection': 'restart',
  'check-stuck': 'restart',
  'leftover-stuck': 'restart',
  'database-not-started': 'retry',
  'data-folder-unknown': 'retry',
  'process-state-unknown': 'retry',
  'cleanup-failed': 'retry',
};

const ACTIONS: Readonly<Record<WayOn, readonly RestoreEndAction[]>> = {
  'as-told': ['continue'],
  'as-told-or-support': ['contact-support', 'continue'],
  restart: ['contact-support', 'continue'],
  retry: ['retry', 'contact-support', 'continue'],
};

/**
 * What only the repair at the start moves or deletes. The cleanup never does, so until then every try ends
 * at the same step (ADR-0012, addenda on #407 and #430).
 */
const CLEARED_ONLY_AT_START: ReadonlySet<LeftoverCleanupStep> = new Set<LeftoverCleanupStep>([
  'restore-marker',
  'data-previous',
  'data-failed',
]);

/** Maps why a restore did not begin to its message. */
export function restoreStartMessage(refusal: RestoreNotBegun, t: TFunction): RestoreEndMessage {
  const reason = reasonOf(refusal);
  const wayOn = WAY_ON[reason];
  return {
    title: t('restoreStart.title'),
    lines: [
      t(`restoreStart.reason.${reason}`),
      t('restoreStart.untouched'),
      ...stepLines(wayOn, t),
    ],
    actions: labelled(ACTIONS[wayOn], t),
  };
}

function reasonOf(refusal: RestoreNotBegun): Reason {
  if (refusal.reason !== 'cleanup-failed') return refusal.reason;
  const isStuck = refusal.failedSteps.some((step) => CLEARED_ONLY_AT_START.has(step));
  return isStuck ? 'leftover-stuck' : 'cleanup-failed';
}

/** The way on, if the text of the reason does not say it itself. */
function stepLines(wayOn: WayOn, t: TFunction): readonly string[] {
  if (wayOn === 'as-told' || wayOn === 'as-told-or-support') return [];
  return wayOn === 'retry' ? retryOrRestartLines(t) : restartLines(t);
}

/** Try again, then a restart without a promise; also for `restore-failure-message.ts`. */
export function retryOrRestartLines(t: TFunction): readonly string[] {
  return [t('restoreStart.retryFirst'), ...restartLines(t)];
}

function restartLines(t: TFunction): readonly string[] {
  return [
    t('restoreStart.unsavedInput'),
    t('restoreEnd.restart.closeApp'),
    t('restoreStart.next'),
    t('restoreStart.ifAgain'),
  ];
}
