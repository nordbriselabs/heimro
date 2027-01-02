/**
 * The confirmation before a restore that replaces data (#511, ADR-0012 §6, ADR-0048 §5): what is
 * replaced, and what becomes of the safety backup of an earlier restore. **Not for
 * `runRestoreWithoutData`**, which has no data to replace (`restore-without-data-confirmation.ts`).
 *
 * What it says of `safety.zip` follows P2 of `restore-swap.ts`:
 * - It is deleted only once the restored data passed its check and the new safety backup takes its
 *   place, so not if the restore fails or goes on without a safety backup.
 * - If the user restores from it (`source` `safety-zip`), it stays under another name (ADR-0055 §4).
 *   Nothing is lost then, so nothing is offered to share.
 * - It may hold files that are missing now. No number: only R8 finds that out.
 *
 * A `kept-<ms>.zip` and the manual backups are not named: no restore deletes them. Only before restoring a
 * backup of the screen's lists (#517) it names the chosen one as its list does (#723), and says if they have
 * a later one, whose changes the chosen one lacks (ADR-0034 §4).
 *
 * It only reads and asks.
 */
import type { TFunction } from 'i18next';

import type { AskDialog } from '../dialog';
import { megabytesRoundedUp } from '../storage-megabytes';
import type { CancelSignal, ReportBackup } from './backup-service';
import type { KeptManualBackups } from './kept-manual-backups';
import { laterBackupThan, type ListedBackup } from './listed-backup';
import type { RestoreSource } from './restore-swap';
import { SafetyBackupCopyError } from './safety-backup-copy';
import type { SafetyBackupEntry, SafetyBackupList } from './safety-backup-list';
import { askShareFirst, type ShareFailureText } from './share-first-question';
import { CheckStuckError } from './stuck-check';

/** What the texts are built with. */
export interface RestoreConfirmationTextDeps {
  readonly t: TFunction;
  /** `format.number` (`i18n/format.ts`). */
  readonly formatNumber: (value: number) => string;
  /** The date and time of a backup, from ms UTC, as the backup screen shows them (`momentOf`). */
  readonly formatMoment: (ms: number) => string;
}

/** A backup of the lists, for the question before its restore. */
export interface ListedToConfirm {
  readonly backup: ListedBackup;
  /** What the lists of the screen call it, next to the safety backups on the device now. */
  readonly nameIn: (safety: SafetyBackupList) => string;
  /** The manual backups on the device now (`readKeptManualBackups`). */
  readonly readKeptBackups: () => Promise<KeptManualBackups>;
}

/** What `confirmRestore` needs. */
export interface ConfirmRestoreOptions {
  /** What the user restores from; the same value goes to the restore. */
  readonly source: RestoreSource;
  /** The backup of the lists the user restores from, or null for a file from the file dialog. */
  readonly listed: ListedToConfirm | null;
  /** `readSafetyBackups` on the device. */
  readonly readSafetyBackups: () => Promise<SafetyBackupList>;
  readonly ask: AskDialog;
  /**
   * Makes the one-time copy of `safety.zip` and opens the share dialog for it (`copyLiveSafetyBackup`,
   * `shareLiveSafetyBackupCopy`); never shares `safety.zip` itself. Rejects as these do. The copy takes
   * the data lock, which the restore does not hold yet.
   */
  readonly shareSafetyBackup: () => Promise<void>;
  /** Aborted when the user leaves the screen: that is a no. */
  readonly signal: CancelSignal;
  readonly texts: RestoreConfirmationTextDeps;
  readonly report: ReportBackup;
}

/** What is known of `safety.zip`. */
type PreviousSafetyBackup =
  | { readonly kind: 'none' }
  | { readonly kind: 'found'; readonly entry: SafetyBackupEntry }
  /** `backups/safety/` could not be read, so there may be one. */
  | { readonly kind: 'unknown' };

/**
 * Asks before a restore starts. True only for an explicit "Ersetzen"; closing the dialog is a no.
 *
 * @throws what `ask`, `readSafetyBackups` or `readKeptBackups` throws. Nothing was started then.
 */
export async function confirmRestore({
  source,
  listed,
  readSafetyBackups,
  ask,
  shareSafetyBackup,
  signal,
  texts,
  report,
}: ConfirmRestoreOptions): Promise<boolean> {
  const { t } = texts;
  const safety = await readSafetyBackups();
  const previous = previousOf(safety);
  const chosen = listed === null ? [] : chosenLines(listed, safety, texts);
  const later = listed === null ? [] : await laterLines(listed, safety, texts);
  const isReplaced = source === 'other';
  const canShare = isReplaced && previous.kind === 'found' && previous.entry.canShareAndRestore;
  return askShareFirst({
    ask,
    question: {
      title: t('restoreConfirmation.title'),
      lines: [
        ...chosen,
        t('restoreConfirmation.replaces'),
        ...later,
        t('restoreConfirmation.safetyBackup'),
        ...(isReplaced ? replacedLines(previous, texts) : keptLines(previous, texts)),
        t('restoreConfirmation.unsavedInput'),
      ],
    },
    labels: {
      share: t('backup.safety.share'),
      shareAgain: t('restoreConfirmation.action.shareAgain'),
      cancel: t('restoreConfirmation.action.cancel'),
      replace: t('restoreConfirmation.action.replace'),
      back: t('restoreConfirmation.action.back'),
    },
    offer: canShare
      ? {
          share: shareSafetyBackup,
          afterShare: {
            title: t('restoreConfirmation.afterShare.title'),
            lines: [
              t('restoreConfirmation.afterShare.message'),
              ...chosen,
              t('restoreConfirmation.replaces'),
              t('restoreConfirmation.unsavedInput'),
            ],
          },
          failed: (error) => shareFailure(error, texts),
        }
      : null,
    signal,
    report,
  });
}

/**
 * Which backup of the lists the user chose, so that one tapped by mistake is noticed (#723). The date of one
 * that was set aside is not that of its data, and it says so. Also for `restore-without-data-confirmation.ts`.
 */
export function chosenLines(
  { backup, nameIn }: ListedToConfirm,
  safety: SafetyBackupList,
  { t }: Pick<RestoreConfirmationTextDeps, 't'>,
): readonly string[] {
  const isSetAside = backup.kind === 'safety' && backup.entry.date?.kind === 'set-aside';
  return [
    t('restoreConfirmation.listed.chosen', { name: nameIn(safety) }),
    ...(isSetAside ? [t('backup.safety.list.setAsideNote')] : []),
  ];
}

/**
 * That the chosen backup lacks the changes made after it, if the lists have a later one. Also for
 * `restore-without-data-confirmation.ts`.
 *
 * @throws what `readKeptBackups` throws.
 */
export async function laterLines(
  { backup, readKeptBackups }: ListedToConfirm,
  safety: SafetyBackupList,
  { t, formatMoment }: Pick<RestoreConfirmationTextDeps, 't' | 'formatMoment'>,
): Promise<readonly string[]> {
  const later = laterBackupThan(backup, { kept: await readKeptBackups(), safety });
  if (later === null) return [];
  return later.kind === 'later'
    ? [t('restoreConfirmation.listed.later', { moment: formatMoment(later.at) })]
    : [t('restoreConfirmation.listed.unknown')];
}

function previousOf(list: SafetyBackupList): PreviousSafetyBackup {
  if (list.status === 'unreadable') return { kind: 'unknown' };
  const entry = list.entries.find(({ backup }) => backup === 'safety');
  return entry === undefined ? { kind: 'none' } : { kind: 'found', entry };
}

/** The user restores from `safety.zip` itself, which stays. */
function keptLines(
  previous: PreviousSafetyBackup,
  texts: RestoreConfirmationTextDeps,
): readonly string[] {
  const stays = texts.t('restoreConfirmation.previous.stays');
  return previous.kind === 'found' ? [dateLine(previous.entry, texts), stays] : [stays];
}

/** The new safety backup replaces an earlier one, if there is one. */
function replacedLines(
  previous: PreviousSafetyBackup,
  texts: RestoreConfirmationTextDeps,
): readonly string[] {
  const { t } = texts;
  const closeApp = [t('restoreStart.unsavedInput'), t('restoreEnd.restart.closeApp')];
  switch (previous.kind) {
    case 'none':
      return [];
    case 'unknown':
      return [t('restoreConfirmation.previous.unknown'), ...closeApp];
    case 'found': {
      const lines = [dateLine(previous.entry, texts), t('restoreConfirmation.previous.replaced')];
      return previous.entry.canShareAndRestore
        ? [...lines, t('restoreConfirmation.previous.shareFirst')]
        : [...lines, t('restoreConfirmation.previous.notShareable'), ...closeApp];
    }
  }
}

/** That there is a safety backup, with its date or that the date cannot be read. */
function dateLine(
  { date }: SafetyBackupEntry,
  { t, formatMoment }: RestoreConfirmationTextDeps,
): string {
  return date === null
    ? t('restoreConfirmation.previous.dateUnknown')
    : t('restoreConfirmation.previous.dated', { moment: formatMoment(date.at) });
}

/**
 * The texts of the backup screen for the same errors (`safety-backup-section.tsx`,
 * `safety-backups-section.tsx`).
 */
function shareFailure(
  error: unknown,
  { t, formatNumber }: RestoreConfirmationTextDeps,
): ShareFailureText {
  const title = t('backup.safety.failed.title');
  if (error instanceof CheckStuckError) {
    return { title, lines: [t('backup.safety.list.checkStuck')], isFinal: true };
  }
  if (!(error instanceof SafetyBackupCopyError)) {
    return { title, lines: [t('backup.safety.failed.notShared')] };
  }
  const { detail } = error;
  if (detail.code === 'copy-failed') return { title, lines: [t('backup.safety.failed.error')] };
  if (detail.code === 'not-as-shown') {
    return { title, lines: [t('backup.safety.failed.notAsShown')] };
  }
  const megabytes = formatNumber(megabytesRoundedUp(detail.bytesNeeded));
  return { title, lines: [t('backup.safety.failed.storageFull', { megabytes })] };
}
