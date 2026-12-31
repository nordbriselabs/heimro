/**
 * "Support kontaktieren" (ADR-0012 §9, #351): opens an email draft to the support address in the
 * device's mail app. Besides fixed text from i18n, the draft carries only error codes and counts
 * (ADR-0012 §9 and §11, ADR-0019 §1), and for a photo the app and OS version (ADR-0027 §5), never
 * content, so nothing the user stored leaves the device unless the user writes and sends it.
 */
import type {
  BackupCorruptedReason,
  BackupErrorDetail,
  BackupTooLargeDetail,
  DatabaseErrorDetail,
} from '@nordbrise/home-core';
import { Linking } from 'react-native';

import type { JpegCheckFailureKind } from '../../domain/photos/verified-jpeg';
import { i18n } from '../../i18n';
import type { BackupArchiveFailure } from '../backup/backup-archive';
import type { LeftoverCleanupFailedError, LeftoverCleanupStep } from '../backup/leftover-cleanup';
import type { RestoreStagingFailedDetail } from '../backup/restore-staging';
import type { RestoreCheckFailure } from '../backup/restore-swap';
import type { RestoreFailure } from '../backup/restore-to-marker';
import type { RestoreRecoveryRunFailure } from '../backup/run-restore-recovery';
import type { SupportDataState } from '../backup/support-data';
import { askWithAlert, type AskDialog, type Dialog } from '../dialog';
import type { DocumentCopiesCleanupFailedError } from '../documents/document-copies';
import type { PipelineStep } from '../photos/photo-pipeline';

/**
 * The one support address of Heimro (founder decision on #351, 2026-12-11). Every "Support
 * kontaktieren" button and every text that names the address takes it from here.
 */
export const SUPPORT_EMAIL_ADDRESS = 'support@nordbriselabs.de';

/** RFC 6068 §5: a line break in a `mailto:` body is CRLF. */
const MAIL_LINE_BREAK = '\r\n';

/**
 * The error codes the draft can name: the backup and restore codes of home-core, the dead ends of
 * ADR-0012 §9 (as listed by ADR-0019 §2), the failed leftover cleanup, the failed deletion of the
 * document copies (ADR-0060 §8), the photo kinds that are an app error (ADR-0027 §5) and every code a
 * restore fails with before the exchange (#505).
 */
export type SupportDiagnosisCode =
  | RestoreFailure['failure']['code']
  /** A restore was undone after the marker; the check that failed is a detail (#516). */
  | 'restore-undone'
  | BackupErrorDetail['code']
  | SupportDataState
  | LeftoverCleanupFailedError['code']
  | DocumentCopiesCleanupFailedError['code']
  | JpegCheckFailureKind;

/** The backup snapshot's failure (ADR-0013 §1): a step of B2–B4 or the copy before migrating. */
type SnapshotFailedDetail = Extract<DatabaseErrorDetail, { readonly code: 'snapshot-failed' }>;

/** The backup snapshot found the user's data damaged (ADR-0013 §1). */
type SnapshotDamagedDetail = Extract<DatabaseErrorDetail, { readonly code: 'snapshot-damaged' }>;

/** A step of the restore's check failed for a reason that is not the file's (ADR-0014 §1). */
type RestoreCheckFailedDetail = Extract<
  BackupErrorDetail,
  { readonly code: 'restore-check-failed' }
>;

/** A step of B5–B8 failed (ADR-0017 §2). */
type ArchiveFailedDetail = Extract<BackupArchiveFailure, { readonly code: 'archive-failed' }>;

/**
 * Codes that narrow the error code: a cap (ADR-0019 §1), a corruption reason, a cleanup step, the
 * step a start repair failed at (#305), the check that found damage, the step and reason of a failed
 * snapshot, archive or restore check, the step a restore failed in and its source (ADR-0030 §1), the
 * step of the photo pipeline, and the primary SQLite result code, which home-core documents as a hint
 * for support.
 */
export type SupportDiagnosisDetail =
  | BackupTooLargeDetail['cap']
  | BackupCorruptedReason
  | LeftoverCleanupStep
  | RestoreRecoveryRunFailure
  | PipelineStep
  | SnapshotDamagedDetail['check']
  | SnapshotFailedDetail['reason']
  | NonNullable<SnapshotFailedDetail['step']>
  | RestoreCheckFailedDetail['step']
  | RestoreCheckFailedDetail['reason']
  | ArchiveFailedDetail['step']
  | ArchiveFailedDetail['reason']
  | RestoreStagingFailedDetail['step']
  | RestoreStagingFailedDetail['source']
  | RestoreFailure['step']
  | RestoreCheckFailure
  | NonNullable<
      | Extract<SnapshotFailedDetail, { readonly resultCode: unknown }>['resultCode']
      | RestoreCheckFailedDetail['resultCode']
    >;

/**
 * The keys of `T`, across every member of a union, whose values are numbers. A key typed `never`
 * (such as `step?: never`) is left out: it holds no value at all.
 */
type NumericFieldOf<T> = T extends unknown
  ? {
      [K in keyof T]-?: [NonNullable<T[K]>] extends [never]
        ? never
        : NonNullable<T[K]> extends number
          ? K
          : never;
    }[keyof T]
  : never;

/**
 * The counts the draft can carry: the numeric fields of home-core's backup errors and of the
 * snapshot's `snapshot-failed` and `snapshot-damaged` (ADR-0012 §9).
 */
export type SupportCountName = NumericFieldOf<
  BackupErrorDetail | SnapshotFailedDetail | SnapshotDamagedDetail
>;

/**
 * What the support draft says about the error: codes, counts and versions only, never a name, path,
 * value or other content (ADR-0012 §9 and §11). By type, no code or count can hold free text;
 * versions are checked against their form.
 */
export interface SupportDiagnosis {
  readonly code: SupportDiagnosisCode;
  /** Codes that narrow `code`, in the given order (e.g. the `cap`, or every failed step). */
  readonly details?: readonly SupportDiagnosisDetail[];
  /** Counts by name; null, non-integer and non-finite values are left out. */
  readonly counts?: Readonly<Partial<Record<SupportCountName, number | null>>>;
  /** The app version (`0.1.0`) and the system with its version (`ios 18.1`, `android-api 34`). */
  readonly versions?: { readonly app: string | null; readonly os: string };
}

/**
 * The shape of a code or count name, such as `B2` or `SQLITE_IOERR`: no space, `@`, `:` or line
 * break. The types already keep free text out; this check also keeps it out of a value forced
 * past them (a cast), since the draft must never carry content.
 */
const IDENTIFIER_PATTERN = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;

/** The form of `versions.app` and `versions.os`: anything else is left out. */
const APP_VERSION_PATTERN = /^\d{1,9}(?:\.\d{1,9}){0,3}$/;
const OS_VERSION_PATTERN = /^(?:ios|android-api) \d{1,9}(?:\.\d{1,9}){0,3}$/;

/** The `name: value` lines of `diagnosis` that pass the checks above and the integer check. */
function diagnosisLines(diagnosis: SupportDiagnosis): string[] {
  const lines: string[] = [];
  if (IDENTIFIER_PATTERN.test(diagnosis.code)) lines.push(`code: ${diagnosis.code}`);
  const details = (diagnosis.details ?? []).filter((detail) => IDENTIFIER_PATTERN.test(detail));
  if (details.length > 0) lines.push(`details: ${details.join(', ')}`);
  for (const [name, count] of Object.entries(diagnosis.counts ?? {})) {
    if (!IDENTIFIER_PATTERN.test(name) || !Number.isSafeInteger(count)) continue;
    lines.push(`${name}: ${String(count)}`);
  }
  const { app = null, os = '' } = diagnosis.versions ?? {};
  if (app !== null && APP_VERSION_PATTERN.test(app)) lines.push(`app: ${app}`);
  if (OS_VERSION_PATTERN.test(os)) lines.push(`os: ${os}`);
  return lines;
}

/** The draft's body: the fixed request to describe what happened, then the diagnosis, if any. */
function mailBody(diagnosis: SupportDiagnosis | undefined): string {
  const body = i18n.t('supportContact.mailBody');
  const lines = diagnosis === undefined ? [] : diagnosisLines(diagnosis);
  if (lines.length === 0) return body;
  return [body, i18n.t('supportContact.diagnosisHeading'), ...lines].join('\n');
}

/**
 * The `mailto:` URL of the support draft: the address, the subject and a body that asks what
 * happened, followed by the codes, counts and versions of `diagnosis` (ADR-0012 §9), all
 * percent-encoded (RFC 6068). Never content: `diagnosis` takes nothing else.
 */
export function supportMailUrl(diagnosis?: SupportDiagnosis): string {
  const subject = i18n.t('supportContact.mailSubject');
  const body = mailBody(diagnosis).replace(/\r?\n/g, MAIL_LINE_BREAK);
  return `mailto:${SUPPORT_EMAIL_ADDRESS}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

/** What `contactSupport` did: the draft opened, or the user closed the notice without one. */
export type ContactSupportOutcome = 'opened' | 'closed';

/** The platform parts of `contactSupport`, injected so its tests need no device. */
export interface ContactSupportDeps {
  /** Opens `url` in the app that handles it; rejects when no app can (`Linking.openURL`). */
  readonly openUrl: (url: string) => Promise<unknown>;
  /** Shows the notice when no mail app opened the draft. */
  readonly ask: AskDialog;
}

/** What `contactSupport` needs; everything is optional. */
export interface ContactSupportOptions {
  /** The error the user contacts support about: its codes and counts go into the draft. */
  readonly diagnosis?: SupportDiagnosis;
  /** The platform parts; React Native `Linking` and `Alert` by default. */
  readonly deps?: ContactSupportDeps;
}

const LIVE_DEPS: ContactSupportDeps = {
  openUrl: (url) => Linking.openURL(url),
  ask: askWithAlert,
};

/** Choices of the notice shown when no mail app opened the draft. */
type NoMailAppChoice = 'retry' | 'close';

/**
 * Opens the support draft. `openURL` is tried directly instead of asking `canOpenURL` first: on
 * iOS that needs `mailto` in `LSApplicationQueriesSchemes`, and both platforms reject `openURL`
 * when no app handles the URL. Then a notice says what happened and how to go on – set up a mail
 * app and retry, or write to the address from another device – and "Erneut versuchen" tries
 * again. Never rejects.
 */
export async function contactSupport({
  diagnosis,
  deps = LIVE_DEPS,
}: ContactSupportOptions = {}): Promise<ContactSupportOutcome> {
  const url = supportMailUrl(diagnosis);
  for (;;) {
    const opened = await deps.openUrl(url).then(
      () => true,
      // Expected when the device has no mail app; the notice below is the handling.
      () => false,
    );
    if (opened) return 'opened';
    const choice = await deps.ask(noMailAppDialog());
    if (choice === 'close') return 'closed';
  }
}

function noMailAppDialog(): Dialog<NoMailAppChoice> {
  return {
    title: i18n.t('supportContact.noMailApp.title'),
    message: i18n.t('supportContact.noMailApp.message', { address: SUPPORT_EMAIL_ADDRESS }),
    buttons: [
      { choice: 'close', label: i18n.t('supportContact.noMailApp.close'), style: 'cancel' },
      { choice: 'retry', label: i18n.t('supportContact.noMailApp.retry'), style: 'default' },
    ],
    dismissChoice: 'close',
  };
}
