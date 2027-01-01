/**
 * The messages for the end of a restore that was neither refused nor failed with a code (#503): what
 * happened to the data, what is still on the device and what now, from the texts of `de.ts` under
 * `restoreEnd` (`apps/heimro/CLAUDE.md` → "Error messages"). For `runRestore` (`run-restore.ts`), which
 * always replaces data. **Not for `runRestoreWithoutData`**: its outcomes look the same, but there was no
 * data before, so what is said here of that data would be wrong (`restore-without-data-end-message.ts`).
 *
 * No message holds a path, a folder name, a cause or an error text.
 */
import type { TFunction } from 'i18next';

import type { StartedDatabase } from '../database/start-database';
import type { BackupWarning, NotProtectedWarning } from './backup-service';
import { whyStartRefuses, type RestoreStartRefusal } from './restore-start';
import type { RestoreCheckFailure } from './restore-swap';
import type { RestoreProtection } from './restore-to-marker';
import type { RestoreOutcome, RestoreStopCause } from './run-restore';

/** The outcomes with a message here. By exclusion, so a new outcome without a text fails the type check. */
export type RestoreEnd = Exclude<
  RestoreOutcome,
  RestoreStartRefusal | { readonly status: 'failed' }
>;

/** A button of the message. */
export type RestoreEndAction =
  /** Starts the restore again with the same file. */
  | 'retry'
  | 'contact-support'
  /** Confirms the result, so the screens are free again (`confirmShownRestore`). */
  | 'continue';

/** The message of one end, ready to show. */
export interface RestoreEndMessage {
  readonly title: string;
  /** The paragraphs, in order. */
  readonly lines: readonly string[];
  /** The buttons, in order, each with its label. */
  readonly actions: readonly { readonly action: RestoreEndAction; readonly label: string }[];
}

/** What the texts are built with. */
export interface RestoreEndTextDeps {
  readonly t: TFunction;
  /** `format.number` (`i18n/format.ts`). */
  readonly formatNumber: (value: number) => string;
  /** The date and time of a backup, from ms UTC, as the backup screen shows them (`momentOf`). */
  readonly formatMoment: (ms: number) => string;
}

/**
 * Maps the end of a restore to its message.
 *
 * @param end null if it ended with an error instead of an outcome (`ShownRestore.result`), which happens
 *   only before anything was changed.
 */
export function restoreEndMessage(
  end: RestoreEnd | null,
  deps: RestoreEndTextDeps,
): RestoreEndMessage {
  const { t } = deps;
  if (end === null) {
    return {
      title: t('restoreEnd.notRestoredTitle'),
      lines: [t('restoreEnd.noResult')],
      actions: labelled(['retry', 'contact-support', 'continue'], t),
    };
  }
  switch (end.status) {
    case 'restored':
      return restoredMessage(end, deps);
    case 'undone':
      return undoneMessage(end, deps);
    case 'cancelled':
      return {
        title: t('restoreEnd.cancelled.title'),
        lines: [t('restoreEnd.cancelled.message')],
        actions: labelled(['continue'], t),
      };
    case 'folder-fallback-declined':
      return {
        title: t('restoreEnd.notRestoredTitle'),
        lines: [t('restoreEnd.fallbackDeclined')],
        actions: labelled(['retry', 'continue'], t),
      };
    case 'restart-required':
      return restartMessage(end, deps);
  }
}

type EndWith<Status> = Extract<RestoreEnd, { readonly status: Status }>;

/** What holds of the restored data, whether there was data before or not. */
export function restoredLines(
  { started, missingFiles }: Pick<EndWith<'restored'>, 'started' | 'missingFiles'>,
  { t, formatNumber }: RestoreEndTextDeps,
): readonly string[] {
  const shown = isReady(started) ? t('restoreEnd.restored.open') : t('restoreEnd.restored.notOpen');
  if (missingFiles === 0) return [shown];
  const number = formatNumber(missingFiles);
  return [shown, t('restoreEnd.restored.missingFiles', { count: missingFiles, number })];
}

function restoredMessage(end: EndWith<'restored'>, deps: RestoreEndTextDeps): RestoreEndMessage {
  const { started, protection } = end;
  const { t } = deps;
  const isOpen = isReady(started);
  return {
    title: isOpen ? t('restoreEnd.restored.title') : t('restoreEnd.restored.notOpenTitle'),
    lines: [
      ...restoredLines(end, deps),
      ...earlierDataLines(protection, isOpen, deps),
      ...warningLines(protection, deps),
    ],
    actions: labelled(['continue'], t),
  };
}

/**
 * Whether the backup can be the cause of a failed check. The others are about files the app writes itself
 * on the device, so another backup does not help.
 */
const MAY_BE_THE_BACKUP: Readonly<Record<RestoreCheckFailure, boolean>> = {
  'check-crashed': false,
  started: false,
  number: false,
  database: true,
  open: true,
  'quick-check': true,
  files: true,
};

function undoneMessage(
  { check, started, protection }: EndWith<'undone'>,
  deps: RestoreEndTextDeps,
): RestoreEndMessage {
  const { t } = deps;
  const canRetry = whyStartRefuses(started) === null;
  return {
    title: t('restoreEnd.undone.title'),
    lines: [
      isReady(started) ? t('restoreEnd.undone.open') : t('restoreEnd.undone.notOpen'),
      ...(canRetry ? [nextTry(check, t)] : afterRestart(t)),
      ...warningLines(protection, deps),
    ],
    actions: labelled(
      canRetry ? ['retry', 'contact-support', 'continue'] : ['contact-support', 'continue'],
      t,
    ),
  };
}

/** What to do after a check that undid the restore; also for `restore-without-data-end-message.ts`. */
export function nextTry(check: RestoreCheckFailure | null, t: TFunction): string {
  return check !== null && MAY_BE_THE_BACKUP[check]
    ? t('restoreEnd.undone.nextBackup')
    : t('restoreEnd.undone.nextDevice');
}

/**
 * Until the restart every restore is refused, whatever the backup. After it the start can fail again
 * and a restore be refused again, so the text ties a new one to the data being shown.
 */
function afterRestart(t: TFunction): readonly string[] {
  return [t('restoreEnd.restart.closeApp'), t('restoreEnd.restart.nextIfEarlierData')];
}

/** What a restore that is not final left, by where it stopped. */
type StoppedState =
  /** `data/` was only read, and the screens were not built anew: open forms keep their input. */
  | 'unchanged'
  /** The next start opens the data from before the restore. */
  | 'earlier-data'
  /** The number may have landed (ADR-0055 §1): the next start opens either data, complete. */
  | 'unclear';

/** The steps of the pass (P1 to P3) come after the number, so they are only here for the type. */
const STOPPED_STATE: Readonly<Record<RestoreStopCause, StoppedState>> = {
  'check-connection': 'unchanged',
  'safety-backup-connection': 'unchanged',
  'earlier-restore': 'unchanged',
  // Without the renames of R11 the next start keeps `data/`, with or without that marker.
  'marker-may-exist': 'unchanged',
  unexpected: 'unclear',
  'live-connection': 'earlier-data',
  'R11-previous': 'earlier-data',
  'R11-staging': 'earlier-data',
  'R12-number': 'unclear',
  P1: 'unclear',
  P2: 'unclear',
  P3: 'unclear',
  'rollback-marker': 'earlier-data',
  'rollback-close': 'earlier-data',
  'rollback-failed': 'earlier-data',
  'rollback-previous': 'earlier-data',
  'rollback-cleanup': 'earlier-data',
  'undo-previous': 'earlier-data',
  'undo-marker': 'earlier-data',
  'undo-pending-zip': 'earlier-data',
  'undo-delete-staging': 'earlier-data',
  'start-refused': 'earlier-data',
};

/**
 * Closing the app is the way on after every cause. If `repairCanGoOn`, safe mode offers "Erneut
 * versuchen" as well once the result is confirmed.
 */
function restartMessage(
  end: EndWith<'restart-required'>,
  deps: RestoreEndTextDeps,
): RestoreEndMessage {
  const { t } = deps;
  const { protection } = end;
  const warnings = protection === null ? [] : warningLines(protection, deps);
  const actions = labelled(['continue'], t);
  if (end.restored) {
    return {
      title: t('restoreEnd.restart.restoredTitle'),
      lines: [
        t('restoreEnd.restart.restored'),
        t('restoreEnd.restart.closeApp'),
        ...earlierDataLines(protection, false, deps),
        ...warnings,
      ],
      actions,
    };
  }
  const state = stoppedState(end);
  return {
    title: t('restoreEnd.restart.title'),
    lines: [
      t(`restoreEnd.restart.${state}`),
      ...(state === 'unchanged' ? [t('restoreEnd.restart.openForms')] : []),
      t('restoreEnd.restart.closeApp'),
      state === 'unclear'
        ? t('restoreEnd.restart.nextIfEarlierData')
        : t('restoreEnd.restart.next'),
      ...warnings,
    ],
    actions,
  };
}

/** `unexpected` is before the marker exactly if there is no protection (`WrittenMarker.protection`). */
function stoppedState({ cause, protection }: EndWith<'restart-required'>): StoppedState {
  return cause === 'unexpected' && protection === null ? 'unchanged' : STOPPED_STATE[cause];
}

/**
 * Once the restored data is final: the data before stays as a folder (ADR-0055 §4), and what its safety
 * backup lacks. `missingFiles` is null only after the folder fallback, which makes none. While the
 * restored data is not open (`isOpen`), the folder must stay: without it at most the safety backup is left.
 */
function earlierDataLines(
  protection: RestoreProtection | null,
  isOpen: boolean,
  { t, formatNumber }: RestoreEndTextDeps,
): readonly string[] {
  const kept = t('restoreEnd.earlierData.kept');
  const count = protection === null ? 0 : protection.missingFiles;
  if (count === null) {
    return [
      kept,
      isOpen
        ? t('restoreEnd.earlierData.noSafetyBackup')
        : t('restoreEnd.earlierData.noSafetyBackupNotOpen'),
    ];
  }
  const lines = isOpen ? [kept] : [kept, t('restoreEnd.earlierData.keepUntilOpen')];
  if (count === 0) return lines;
  return [
    ...lines,
    t('restoreEnd.earlierData.safetyBackupLacks', { count, number: formatNumber(count) }),
  ];
}

/**
 * The manual backups that could not be protected. `protectedFolders` is never named: its entries are
 * paths. Of the other warnings R8 gives only `B9`, and work files the next cleanup deletes get no text
 * (ADR-0020 §3); the rest belongs to a manual backup (`runSafetyBackup` passes no `origin`).
 */
function warningLines(
  { warnings }: RestoreProtection,
  { t, formatNumber, formatMoment }: RestoreEndTextDeps,
): readonly string[] {
  const notProtected = warnings.filter(isNotProtected).map(({ takenAt }) => takenAt);
  const times = notProtected.filter((takenAt) => takenAt !== null);
  const count = notProtected.length;
  if (count === 0) return [];
  if (times.length < count) return [t('restoreEnd.warning.noneChecked')];
  const moment = formatMoment(Math.max(...times));
  return [t('restoreEnd.warning.notProtected', { count, number: formatNumber(count), moment })];
}

function isNotProtected(warning: BackupWarning): warning is NotProtectedWarning {
  return warning.step === 'protect-backups';
}

function isReady({ status }: StartedDatabase): boolean {
  return status.kind === 'ready';
}

/** The buttons with their labels; also for `restore-start-message.ts` and a restore without data. */
export function labelled(
  actions: readonly RestoreEndAction[],
  t: TFunction,
): RestoreEndMessage['actions'] {
  return actions.map((action) => ({ action, label: t(`restoreEnd.action.${action}`) }));
}
