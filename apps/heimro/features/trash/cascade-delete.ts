/**
 * Deleting an item with everything below it, behind a dialog that names how many items go along
 * (#37; spec → "Edge cases": "Deleting a room, floor or property with content", A-F1-2). One flow
 * for every delete action that moves a cascade to the trash: the caller hands over the item's
 * kind and name and two calls – the preview and the move – so a Property, Floor, Room and Wall
 * (#163) share the dialog without a copy.
 *
 * The preview reads only; the move writes the whole cascade in one transaction or nothing
 * (home-core, #1). Cancelling ends the flow after the preview, so nothing is written. A failure
 * of either call is explained in a second dialog with the next step (`apps/heimro/CLAUDE.md` →
 * "Error messages"): "Erneut versuchen" starts over with a fresh preview, so the dialog never
 * shows numbers that are out of date; "Neu laden" tells the screen to read what is stored.
 */
import { DatabaseError, type CascadeCounts, type SyncedEntity } from '@nordbrise/home-core';
import type { ParseKeys, TFunction } from 'i18next';

import { format } from '../../i18n/format';
import { repositoryErrorKeys } from '../../services/data-access/repository-error-message';
import type { AskDialog, Dialog, DialogButton } from '../../services/dialog';

/**
 * The kinds of item this flow deletes, each with its own wording in `cascadeDelete.message`. A
 * new kind joins this list and gets its texts.
 */
export type DeletableKind = 'property' | 'floor' | 'room' | 'wall' | 'photo' | 'annotation';

/** One delete action. */
export interface CascadeDeleteRequest {
  readonly kind: DeletableKind;
  /** The item's name as stored, for the dialog's title. */
  readonly name: string;
  /** What deleting would take along (`countCascade`); reads only. */
  readonly countCascade: () => CascadeCounts;
  /** Moves the item and its cascade to the trash in one transaction (`moveToTrash`). */
  readonly moveToTrash: () => unknown;
}

/** What the flow shows the dialogs with. */
export interface CascadeDeleteDeps {
  readonly ask: AskDialog;
  /** `t` of `useTranslation()`. */
  readonly t: TFunction;
}

/** How the flow ended. */
export type CascadeDeleteOutcome =
  /** The item and its cascade are in the trash. */
  | { readonly kind: 'deleted' }
  /** The user cancelled; nothing was written. */
  | { readonly kind: 'cancelled' }
  /**
   * A call failed and the user closed its message. `reload`: what is stored is open (the item
   * may be gone, or the move may have landed), so the screen reads it again.
   */
  | { readonly kind: 'failed'; readonly reload: boolean };

/** A key of `cascadeDelete.count`, one per named table. */
type CountKey = Extract<ParseKeys, `cascadeDelete.count.${string}`>;

/**
 * Which tables the dialog names, in this order, and with which text; null for the rows that are
 * part of another item (a photo's markings and measurements, an event's links) or never in a
 * cascade of a Property, Floor, Room or Wall. Every synced table is listed, so a new one fails
 * the type check until it is sorted in.
 */
const COUNT_KEYS: Readonly<Record<SyncedEntity, CountKey | null>> = Object.freeze({
  floor: 'cascadeDelete.count.floor',
  room: 'cascadeDelete.count.room',
  wall: 'cascadeDelete.count.wall',
  photo: 'cascadeDelete.count.photo',
  material: 'cascadeDelete.count.material',
  device: 'cascadeDelete.count.device',
  document: 'cascadeDelete.count.document',
  reminder: 'cascadeDelete.count.reminder',
  event: 'cascadeDelete.count.event',
  contact: 'cascadeDelete.count.contact',
  property: null,
  annotation: null,
  measurement: null,
  calibration: null,
  photo_alignment: null,
  event_photo: null,
  event_material: null,
  event_document: null,
  setting: null,
});

/** The order in which the dialog names the tables. */
const NAMED_ENTITIES = (Object.keys(COUNT_KEYS) as SyncedEntity[]).filter(
  (entity) => COUNT_KEYS[entity] !== null,
);

/**
 * The counts as the dialog names them, e.g. "2 Wände, 5 Fotos" (A-F1-2), or null if no named
 * table has a row.
 */
export function cascadeCountsText(counts: CascadeCounts, t: TFunction): string | null {
  return countsText(counts, NAMED_ENTITIES, COUNT_KEYS, t);
}

/**
 * What the dialog of a Photo names (#164): only what is drawn on it, its markings and
 * measurements, since the user knows those as part of the photo. Its calibration, alignments and
 * event links go along unnamed, as the rows of a photo do in the dialog of a Room.
 */
const PHOTO_COUNT_KEYS: Readonly<Partial<Record<SyncedEntity, CountKey>>> = Object.freeze({
  annotation: 'cascadeDelete.count.annotation',
  measurement: 'cascadeDelete.count.measurement',
});

const PHOTO_NAMED_ENTITIES = Object.keys(PHOTO_COUNT_KEYS) as SyncedEntity[];

/** What the dialog of a marking names (#222): its measurements, the only rows that go along. */
const ANNOTATION_COUNT_KEYS: Readonly<Partial<Record<SyncedEntity, CountKey>>> = Object.freeze({
  measurement: 'cascadeDelete.count.measurement',
});

const ANNOTATION_NAMED_ENTITIES = Object.keys(ANNOTATION_COUNT_KEYS) as SyncedEntity[];

/** The counts the dialog of `kind` names, or null if there are none; the trash screen's too. */
export function cascadeItemsText(
  kind: DeletableKind,
  counts: CascadeCounts,
  t: TFunction,
): string | null {
  switch (kind) {
    case 'photo':
      return countsText(counts, PHOTO_NAMED_ENTITIES, PHOTO_COUNT_KEYS, t);
    case 'annotation':
      return countsText(counts, ANNOTATION_NAMED_ENTITIES, ANNOTATION_COUNT_KEYS, t);
    default:
      return cascadeCountsText(counts, t);
  }
}

/** The counts of `entities` in this order with their texts in `keys`, without zeros. */
function countsText(
  counts: CascadeCounts,
  entities: readonly SyncedEntity[],
  keys: Readonly<Partial<Record<SyncedEntity, CountKey | null>>>,
  t: TFunction,
): string | null {
  const parts: string[] = [];
  for (const entity of entities) {
    const key = keys[entity];
    const count = counts[entity] ?? 0;
    if (key === undefined || key === null || count <= 0) continue;
    parts.push(t(key, { count, number: format.number(count) }));
  }
  return parts.length === 0 ? null : parts.join(', ');
}

type ConfirmChoice = 'delete' | 'cancel';

/** The confirmation with the counts of `counts`. */
function confirmDialog(
  request: CascadeDeleteRequest,
  counts: CascadeCounts,
  t: TFunction,
): Dialog<ConfirmChoice> {
  const items = cascadeItemsText(request.kind, counts, t);
  let message: string;
  if (items === null) {
    message = t(`cascadeDelete.message.${request.kind}.empty`);
  } else if (request.kind === 'wall' && (counts.photo ?? 0) <= 0) {
    // A Wall's dialog always names its photos (#163), so it says when there are none.
    message = t('cascadeDelete.message.wall.withItemsNoPhotos', { items });
  } else {
    message = t(`cascadeDelete.message.${request.kind}.withItems`, { items });
  }
  return {
    title: t('cascadeDelete.confirmTitle', { name: request.name }),
    message,
    buttons: [
      { choice: 'cancel', label: t('cascadeDelete.action.cancel'), style: 'cancel' },
      { choice: 'delete', label: t('cascadeDelete.action.delete'), style: 'destructive' },
    ],
    dismissChoice: 'cancel',
  };
}

type FailureChoice = 'retry' | 'reload' | 'close';

/** The keys of `cascadeDelete` that reword a general text for a delete. */
type CascadeDeleteKey =
  | 'cascadeDelete.failedTitle'
  | 'cascadeDelete.maybeDeletedTitle'
  | 'cascadeDelete.writesBlocked'
  | 'cascadeDelete.commitUncertain';

/**
 * The general texts of `dataAccess.error` that speak of saving ("Nicht gespeichert", "erneut
 * speichern"), with their delete wording. Every other text fits a delete as it is.
 */
const DELETE_WORDING: Readonly<Partial<Record<ParseKeys, CascadeDeleteKey>>> = Object.freeze({
  'dataAccess.error.notSavedTitle': 'cascadeDelete.failedTitle',
  'dataAccess.error.maybeSavedTitle': 'cascadeDelete.maybeDeletedTitle',
  'dataAccess.error.writesBlocked': 'cascadeDelete.writesBlocked',
  'dataAccess.error.commitUncertain': 'cascadeDelete.commitUncertain',
});

/**
 * The message after `error`, mapped as every repository error (`repositoryErrorKeys`), with
 * delete wording where the general one would speak of saving (`DELETE_WORDING`), and for a
 * missing or trashed item that it is gone already. Its button: "Erneut versuchen" next to
 * "Schließen"; "Neu laden" alone, since what is stored is open and closing reloads too; only
 * "Schließen" where no button helps (a restart, an update, or freeing storage, which the message
 * names).
 */
function failureDialog(error: unknown, t: TFunction): Dialog<FailureChoice> {
  const keys = repositoryErrorKeys(error);
  const gone = isGone(error);
  const title = gone ? t('cascadeDelete.failedTitle') : t(DELETE_WORDING[keys.title] ?? keys.title);
  const message = gone
    ? t('cascadeDelete.alreadyGone')
    : t(DELETE_WORDING[keys.message] ?? keys.message);
  const close: DialogButton<FailureChoice> = {
    choice: 'close',
    label: t('cascadeDelete.action.close'),
    style: 'cancel',
  };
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

/** The item itself was missing or in the trash when the preview or the move ran. */
function isGone(error: unknown): boolean {
  return (
    error instanceof DatabaseError &&
    (error.detail.code === 'entity-not-found' || error.detail.code === 'entity-deleted')
  );
}

/**
 * Facade: previews, asks, and moves to the trash; after a failure, explains it and starts over
 * if the user retries. Never throws for a failed call; only what `ask` throws reaches the caller.
 */
export async function confirmAndDelete(
  request: CascadeDeleteRequest,
  { ask, t }: CascadeDeleteDeps,
): Promise<CascadeDeleteOutcome> {
  for (;;) {
    const attempt = await attemptDelete(request, ask, t);
    if (attempt.kind !== 'error') return attempt;
    const choice = await ask(failureDialog(attempt.error, t));
    if (choice === 'retry') continue;
    return { kind: 'failed', reload: choice === 'reload' };
  }
}

/** One round: preview, confirmation, move. A thrown call comes back as `error`. */
async function attemptDelete(
  request: CascadeDeleteRequest,
  ask: AskDialog,
  t: TFunction,
): Promise<
  | { readonly kind: 'deleted' }
  | { readonly kind: 'cancelled' }
  | { readonly kind: 'error'; readonly error: unknown }
> {
  let counts: CascadeCounts;
  try {
    counts = request.countCascade();
  } catch (error: unknown) {
    return { kind: 'error', error };
  }
  const choice = await ask(confirmDialog(request, counts, t));
  if (choice !== 'delete') return { kind: 'cancelled' };
  try {
    request.moveToTrash();
    return { kind: 'deleted' };
  } catch (error: unknown) {
    return { kind: 'error', error };
  }
}
