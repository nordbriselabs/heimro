/**
 * "Endgültig löschen" of one trash group (ADR-0026 §1–§3; #165): the "frühestens am …" text of a
 * group, and the flow behind the button – a confirmation that names how many photos and documents
 * go for good and that earlier backups still hold them, the purge under the data lock
 * (`services/trash/manual-purge.ts`), and the dialog of ADR-0026 §2 ("Blocks") when another item
 * still needs the group.
 *
 * Cancelling ends the flow before the purge, so nothing is written. The purge gets the summary the
 * confirmation showed and deletes only that group: if it was restored and trashed again, or its
 * cascade changed, after the dialog was read, home-core refuses it with `entity-not-found` and
 * deletes nothing; the message says the item is no longer in the trash as shown, and "Neu laden"
 * reads the trash again.
 *
 * A failure is explained in a second dialog with the next step (`apps/heimro/CLAUDE.md` → "Error
 * messages"): "Erneut versuchen" starts over with a fresh summary, so the dialog never shows
 * numbers that are out of date; "Neu laden" tells the screen to read the trash again. It leaves the
 * group whole in the trash (home-core purges it in one transaction or not at all), except after
 * `rollback-failed` or a `write-failed` at `COMMIT`, whose outcome is uncertain; their messages
 * ask to restart or to reload.
 *
 * The blocked dialog names the other item in words (its kind, and for one in the trash the day it
 * was deleted), never by table or ID, and offers to open it: in the trash if it is trashed, where
 * it lives if it is active. It never offers to delete the other item for good.
 */
import {
  DatabaseError,
  TRASH_RETENTION_MS,
  type SyncedEntity,
  type Timestamp,
  type TrashGroupRoot,
  type TrashGroupSummary,
} from '@nordbrise/home-core';
import type { ParseKeys, TFunction } from 'i18next';

import { format } from '../../i18n/format';
import { repositoryErrorKeys } from '../../services/data-access/repository-error-message';
import type { AskDialog, Dialog, DialogButton } from '../../services/dialog';
import type { ManualPurgeOutcome } from '../../services/trash/manual-purge';

/** The latest time `Date` can hold, ms UTC (ECMAScript: ±8.64e15). */
const DATE_LIMIT_MS = 8.64e15;

/**
 * When the group whose root was deleted at `deletedAt` is due at the earliest: `deletedAt` + 30
 * days (`TRASH_RETENTION_MS`, ADR-0026 §1). Null for an unreadable `deletedAt` or a sum no date
 * can hold: then the screen shows no date. Never a promise of the final date: the automatic purge
 * may run later.
 */
export function earliestPurgeAt(deletedAt: Timestamp | null): number | null {
  if (deletedAt === null || !Number.isSafeInteger(deletedAt)) return null;
  const earliest = deletedAt + TRASH_RETENTION_MS;
  return Math.abs(earliest) <= DATE_LIMIT_MS ? earliest : null;
}

/**
 * "Wird frühestens am 15.01.2027 endgültig gelöscht" for a group deleted at `deletedAt`
 * (ADR-0009 date format), or null if it has no readable date.
 */
export function earliestPurgeText(deletedAt: Timestamp | null, t: TFunction): string | null {
  const earliest = earliestPurgeAt(deletedAt);
  if (earliest === null) return null;
  return t('trashPurge.earliest', { date: format.date(earliest) });
}

/** The item that blocks the purge, as `purge-blocked` names it. */
export interface BlockingItem {
  /** `trashed`: `entity` and `id` name the root of its trash group. */
  readonly state: 'active' | 'trashed';
  readonly entity: SyncedEntity;
  readonly id: string;
}

/** One "Endgültig löschen" action. */
export interface PurgeGroupRequest {
  /** The root of the group to delete for good. */
  readonly root: TrashGroupRoot;
  /** `TrashRepository.describeGroup`: reads only. Also asked for a trashed blocking item. */
  readonly describeGroup: (root: TrashGroupRoot) => TrashGroupSummary;
  /**
   * Deletes the group under the data lock (`purgeTrashGroupUnderLock`); never rejects. `confirmed`
   * is the summary the confirmation showed: the purge refuses a group that changed since
   * (`entity-not-found`) and deletes nothing. Bound to the data `describeGroup` reads from when the
   * request is built, before any dialog: over other data it ends as `data-replaced` (#354).
   */
  readonly purge: (confirmed: TrashGroupSummary) => Promise<ManualPurgeOutcome>;
}

/** What the flow shows the dialogs with. */
export interface PurgeGroupDeps {
  readonly ask: AskDialog;
  /** `t` of `useTranslation()`. */
  readonly t: TFunction;
}

/** How the flow ended. */
export type PurgeGroupFlowOutcome =
  /**
   * The group is deleted for good: the screen reads the trash again. `keptFiles`: its files that
   * stay on the device for now, for the calm note (#167); 0 shows none.
   */
  | { readonly kind: 'purged'; readonly keptFiles: number }
  /** The user cancelled; nothing was written. */
  | { readonly kind: 'cancelled' }
  /**
   * Another item still needs the group; nothing was written. `open`: the item the user chose to
   * open (in the trash if `state` is `trashed`, where it lives if `active`), or null.
   */
  | { readonly kind: 'blocked'; readonly open: BlockingItem | null }
  /** A step failed and the user closed its message. `reload`: read the trash again. */
  | { readonly kind: 'failed'; readonly reload: boolean };

/** A key of `trashPurge.item`. */
type ItemKey = Extract<ParseKeys, `trashPurge.item.${string}`>;

/** The other item's kind in words. Every synced table is listed, so a new one fails the type check. */
const ITEM_KEYS: Readonly<Record<SyncedEntity, ItemKey>> = Object.freeze({
  property: 'trashPurge.item.property',
  floor: 'trashPurge.item.floor',
  room: 'trashPurge.item.room',
  wall: 'trashPurge.item.wall',
  photo: 'trashPurge.item.photo',
  material: 'trashPurge.item.material',
  device: 'trashPurge.item.device',
  document: 'trashPurge.item.document',
  reminder: 'trashPurge.item.reminder',
  event: 'trashPurge.item.event',
  contact: 'trashPurge.item.contact',
  annotation: 'trashPurge.item.annotation',
  measurement: 'trashPurge.item.measurement',
  calibration: 'trashPurge.item.calibration',
  photo_alignment: 'trashPurge.item.photoAlignment',
  event_photo: 'trashPurge.item.eventPhoto',
  event_material: 'trashPurge.item.eventMaterial',
  event_document: 'trashPurge.item.eventDocument',
  setting: 'trashPurge.item.setting',
});

type ConfirmChoice = 'purge' | 'cancel';

/**
 * The confirmation: the photos and documents of the group, and that earlier backups hold them.
 * A Photo or Document root is named as the item itself ("Dieses Foto …"), with only the other
 * photos and documents that are not zero (#178).
 */
function confirmDialog(summary: TrashGroupSummary, t: TFunction): Dialog<ConfirmChoice> {
  return {
    title: t('trashPurge.confirmTitle'),
    message: confirmMessage(summary, t),
    buttons: [
      { choice: 'cancel', label: t('trashPurge.action.cancel'), style: 'cancel' },
      { choice: 'purge', label: t('trashPurge.action.purge'), style: 'destructive' },
    ],
    dismissChoice: 'cancel',
  };
}

/** The message of the confirmation for `summary`. */
function confirmMessage(summary: TrashGroupSummary, t: TFunction): string {
  const photos = summary.counts.photo ?? 0;
  const documents = summary.counts.document ?? 0;
  switch (summary.root.entity) {
    case 'photo':
      return itemConfirmMessage(
        'photo',
        [otherCount('trashPurge.count.otherPhoto', photos - 1, t), documentCount(documents, t)],
        t,
      );
    case 'document':
      return itemConfirmMessage(
        'document',
        [photoCount(photos, t), otherCount('trashPurge.count.otherDocument', documents - 1, t)],
        t,
      );
    default:
      return t('trashPurge.confirmMessage', {
        photos: t('trashPurge.count.photo', { count: photos, number: format.number(photos) }),
        documents: t('trashPurge.count.document', {
          count: documents,
          number: format.number(documents),
        }),
      });
  }
}

/** "Dieses Foto wird [mit …] endgültig gelöscht …"; `parts` are null where a count is zero. */
function itemConfirmMessage(
  kind: 'photo' | 'document',
  parts: readonly (string | null)[],
  t: TFunction,
): string {
  const items = parts.filter((part): part is string => part !== null);
  const [first, second] = items;
  if (first === undefined) {
    return kind === 'photo' ? t('trashPurge.confirmPhoto') : t('trashPurge.confirmDocument');
  }
  const joined = second === undefined ? first : t('trashPurge.joinTwo', { first, second });
  return kind === 'photo'
    ? t('trashPurge.confirmPhotoWith', { items: joined })
    : t('trashPurge.confirmDocumentWith', { items: joined });
}

/** "2 Fotos", or null for none. */
function photoCount(count: number, t: TFunction): string | null {
  return count > 0 ? t('trashPurge.count.photo', { count, number: format.number(count) }) : null;
}

/** "2 Dokumenten", or null for none. */
function documentCount(count: number, t: TFunction): string | null {
  return count > 0 ? t('trashPurge.count.document', { count, number: format.number(count) }) : null;
}

/** "1 weiteren Foto", or null for none. */
function otherCount(
  key: 'trashPurge.count.otherPhoto' | 'trashPurge.count.otherDocument',
  count: number,
  t: TFunction,
): string | null {
  return count > 0 ? t(key, { count, number: format.number(count) }) : null;
}

type BlockedChoice = 'open' | 'close';

/**
 * The dialog of ADR-0026 §2 "Blocks" for `item`. For a trashed item it reads the item's group for
 * the day it was deleted; if that read fails, the dialog names the item without a date. `title`
 * replaces the usual title ("Papierkorb leeren" names the group that stays, #166).
 */
export function blockedDialog(
  item: BlockingItem,
  request: Pick<PurgeGroupRequest, 'describeGroup'>,
  t: TFunction,
  title: string = t('trashPurge.blockedTitle'),
): Dialog<BlockedChoice> {
  const name = t(ITEM_KEYS[item.entity]);
  const close: DialogButton<BlockedChoice> = {
    choice: 'close',
    label: t('trashPurge.action.close'),
    style: 'cancel',
  };
  let message: string;
  let openLabel: string;
  if (item.state === 'active') {
    message = t('trashPurge.blockedByActive', { item: name });
    openLabel = t('trashPurge.action.open');
  } else {
    const deletedAt = deletedAtOf(item, request);
    const earliest = earliestPurgeAt(deletedAt);
    message =
      deletedAt === null || earliest === null
        ? t('trashPurge.blockedByTrashedUndated', { item: name })
        : t('trashPurge.blockedByTrashed', {
            item: name,
            deletedOn: format.date(deletedAt),
            earliest: format.date(earliest),
          });
    openLabel = t('trashPurge.action.openInTrash');
  }
  return {
    title,
    message,
    buttons: [close, { choice: 'open', label: openLabel, style: 'default' }],
    dismissChoice: 'close',
  };
}

/** The `deleted_at` of a trashed blocking item's group, or null if it cannot be read. */
function deletedAtOf(
  item: BlockingItem,
  request: Pick<PurgeGroupRequest, 'describeGroup'>,
): Timestamp | null {
  try {
    return request.describeGroup({ entity: item.entity, id: item.id }).deletedAt;
  } catch {
    // The dialog still names the item; only its date is left out.
    return null;
  }
}

type FailureChoice = 'retry' | 'reload' | 'close';

/** The keys of `trashPurge` that reword a general text for a purge. */
type TrashPurgeKey =
  | 'trashPurge.failedTitle'
  | 'trashPurge.maybePurgedTitle'
  | 'trashPurge.writeFailed'
  | 'trashPurge.commitUncertain'
  | 'trashPurge.writesBlocked'
  | 'trashPurge.notInTrash';

/**
 * The general texts of `dataAccess.error` that speak of saving, with their purge wording. Every
 * other text (restart, unreadable value, unexpected) fits a purge as it is.
 */
const PURGE_WORDING: Readonly<Partial<Record<ParseKeys, TrashPurgeKey>>> = Object.freeze({
  'dataAccess.error.notSavedTitle': 'trashPurge.failedTitle',
  'dataAccess.error.maybeSavedTitle': 'trashPurge.maybePurgedTitle',
  'dataAccess.error.writeFailed': 'trashPurge.writeFailed',
  'dataAccess.error.commitUncertain': 'trashPurge.commitUncertain',
  'dataAccess.error.writesBlocked': 'trashPurge.writesBlocked',
  'dataAccess.error.entityNotFound': 'trashPurge.notInTrash',
});

/** What a failed step comes to: an error of a call, or a check of the purge that held. */
type Failure =
  | { readonly kind: 'error'; readonly error: unknown }
  | { readonly kind: 'not-normal-mode' }
  | { readonly kind: 'data-replaced' }
  | { readonly kind: 'restore-marker' }
  | { readonly kind: 'check-failed' };

/**
 * The message after `failure`: an error mapped as every repository error (`repositoryErrorKeys`)
 * with purge wording (`PURGE_WORDING`), or the purge's own text for a check that held. Its
 * buttons as in the delete flow: "Erneut versuchen" next to "Schließen", "Neu laden" alone, or only
 * "Schließen" where no button helps (a restart, an update, freeing storage).
 */
function failureDialog(failure: Failure, t: TFunction): Dialog<FailureChoice> {
  const close: DialogButton<FailureChoice> = {
    choice: 'close',
    label: t('trashPurge.action.close'),
    style: 'cancel',
  };
  const title = t('trashPurge.failedTitle');
  switch (failure.kind) {
    case 'not-normal-mode':
      return {
        title,
        message: t('trashPurge.notNormalMode'),
        buttons: [close],
        dismissChoice: 'close',
      };
    case 'data-replaced':
      // No retry: the confirmation belongs to the data of before (#354).
      return {
        title,
        message: t('trashPurge.dataReplaced'),
        buttons: [close],
        dismissChoice: 'close',
      };
    case 'restore-marker':
      return {
        title,
        message: t('trashPurge.restorePending'),
        buttons: [close],
        dismissChoice: 'close',
      };
    case 'check-failed':
      return {
        title,
        message: t('trashPurge.checkFailed'),
        buttons: [
          close,
          { choice: 'retry', label: t('dataAccess.error.action.retry'), style: 'default' },
        ],
        dismissChoice: 'close',
      };
    case 'error':
      return errorDialog(failure.error, close, t);
  }
}

function errorDialog(
  error: unknown,
  close: DialogButton<FailureChoice>,
  t: TFunction,
): Dialog<FailureChoice> {
  const keys = repositoryErrorKeys(error);
  const title = t(PURGE_WORDING[keys.title] ?? keys.title);
  const message = t(PURGE_WORDING[keys.message] ?? keys.message);
  switch (keys.action?.kind) {
    case 'retry':
      return {
        title,
        message,
        buttons: [close, { choice: 'retry', label: t(keys.action.label), style: 'default' }],
        dismissChoice: 'close',
      };
    case 'reload':
      return {
        title,
        message,
        buttons: [{ choice: 'reload', label: t(keys.action.label), style: 'default' }],
        dismissChoice: 'reload',
      };
    case 'manage-storage':
    case undefined:
      return { title, message, buttons: [close], dismissChoice: 'close' };
  }
}

/** The `purge-blocked` detail's blocking item, or null for any other error. */
export function blockingItemOf(error: unknown): BlockingItem | null {
  if (!(error instanceof DatabaseError) || error.detail.code !== 'purge-blocked') return null;
  const { state, entity, id } = error.detail.blockedBy;
  return { state, entity, id };
}

/**
 * Facade: reads the group, asks, and deletes it for good; after a block, shows the dialog of
 * ADR-0026 §2; after a failure, explains it and starts over if the user retries. Never throws for
 * a failed call; only what `ask` throws reaches the caller.
 */
export async function confirmAndPurge(
  request: PurgeGroupRequest,
  { ask, t }: PurgeGroupDeps,
): Promise<PurgeGroupFlowOutcome> {
  for (;;) {
    const attempt = await attemptPurge(request, ask, t);
    if (attempt.kind !== 'failure') return attempt;
    const blocking =
      attempt.failure.kind === 'error' ? blockingItemOf(attempt.failure.error) : null;
    if (blocking !== null) {
      const choice = await ask(blockedDialog(blocking, request, t));
      return { kind: 'blocked', open: choice === 'open' ? blocking : null };
    }
    const choice = await ask(failureDialog(attempt.failure, t));
    if (choice === 'retry') continue;
    return { kind: 'failed', reload: choice === 'reload' };
  }
}

/** One round: summary, confirmation, purge. */
async function attemptPurge(
  request: PurgeGroupRequest,
  ask: AskDialog,
  t: TFunction,
): Promise<
  | { readonly kind: 'purged'; readonly keptFiles: number }
  | { readonly kind: 'cancelled' }
  | { readonly kind: 'failure'; readonly failure: Failure }
> {
  let summary: TrashGroupSummary;
  try {
    summary = request.describeGroup(request.root);
  } catch (error: unknown) {
    return { kind: 'failure', failure: { kind: 'error', error } };
  }
  const choice = await ask(confirmDialog(summary, t));
  if (choice !== 'purge') return { kind: 'cancelled' };
  const outcome = await request.purge(summary);
  switch (outcome.kind) {
    case 'purged':
      return { kind: 'purged', keptFiles: outcome.keptFiles };
    case 'failed':
      return { kind: 'failure', failure: { kind: 'error', error: outcome.error } };
    case 'not-normal-mode':
    case 'data-replaced':
    case 'restore-marker':
    case 'check-failed':
      return { kind: 'failure', failure: { kind: outcome.kind } };
  }
}
