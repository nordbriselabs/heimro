/**
 * "Wiederherstellen" of one trash group (ADR-0026 §6; #191): the flow behind the button of a trash
 * row. It calls `TrashRepository.restore` with the group's root through the guarded repositories
 * (refused while a backup restore or support data holds the data lock), and explains what came of
 * it in words, never by table, column or ID (`apps/heimro/CLAUDE.md` → "Error messages").
 *
 * - Restored: the screen reads the trash again, so the group is gone. If home-core cleared
 *   assignments (`clearedAssignments`: a Photo whose Wall lies in another trash group …), the flow
 *   returns a calm note naming what is now without Room, Wall or home, and where that lies.
 * - `restore-blocked`: nothing was written. A blocking item in the trash is named; if it is the
 *   root of a group in the list, the dialog offers to restore that group first, behind its own
 *   confirmation with its name, and then tries this group again. An active blocking item (a partial
 *   unique index) is named, with "Öffnen" where it has a screen (`blocking-target.ts`).
 * - Every other error goes through `repositoryErrorKeys` with restore wording: `write-failed`
 *   offers "Erneut versuchen" (home-core restores in one transaction or not at all, so the group is
 *   whole in the trash), `entity-not-found` says the group is no longer in the trash as shown and
 *   reads the trash again, `rollback-failed` asks for a restart (the guard has closed the
 *   connection, `guarded-repositories.ts`).
 */
import {
  DatabaseError,
  type ClearedAssignment,
  type DatabaseErrorDetail,
  type RestoreOutcome,
  type SyncedEntity,
  type TrashGroupListItem,
  type TrashGroupRoot,
} from '@nordbrise/home-core';
import type { ParseKeys, TFunction } from 'i18next';

import { format } from '../../i18n/format';
import { repositoryErrorKeys } from '../../services/data-access/repository-error-message';
import type { AskDialog, Dialog, DialogButton } from '../../services/dialog';
import { blockingTarget } from './blocking-target';
import type { BlockingItem } from './purge-group';
import { trashGroupTitle } from './trash-list';

/** One "Wiederherstellen" action. */
export interface RestoreGroupRequest {
  /** The root of the group to restore. */
  readonly root: TrashGroupRoot;
  /** `TrashRepository.restore` of the guarded repositories: one write transaction. */
  readonly restore: (root: TrashGroupRoot) => RestoreOutcome;
  /** `TrashRepository.listGroups`: reads only, for the names of the groups the texts mention. */
  readonly listGroups: () => readonly TrashGroupListItem[];
}

/** What the flow shows the dialogs with. */
export interface RestoreGroupDeps {
  readonly ask: AskDialog;
  /** `t` of `useTranslation()`. */
  readonly t: TFunction;
}

/** How the flow ended. */
export interface RestoreGroupFlowOutcome {
  /** The group came back from the trash. */
  readonly restored: boolean;
  /** Read the trash again: something came back, or what is stored is open. */
  readonly reload: boolean;
  /** The blocking item the user chose to open where it lives, or null. */
  readonly open: BlockingItem | null;
  /** The calm note on assignments the restore cleared, or null if it cleared none. */
  readonly note: string | null;
}

type RestoreBlocked = Extract<DatabaseErrorDetail, { readonly code: 'restore-blocked' }>;

/** The `restore-blocked` detail of `error`, or null for any other error. */
export function restoreBlockedOf(error: unknown): RestoreBlocked | null {
  return error instanceof DatabaseError && error.detail.code === 'restore-blocked'
    ? error.detail
    : null;
}

/** A key of `trashPurge.item`: the other item's kind in words ("ein Raum"). */
type ItemKey = Extract<ParseKeys, `trashPurge.item.${string}`>;

/** Every synced table, so a new one fails the type check until it has its words. */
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

/** A key of `cascadeDelete.count` ("3 Fotos"). */
type CountKey = Extract<ParseKeys, `cascadeDelete.count.${string}`>;

/** How the note counts the rows of a table; null for tables it counts as "Einträge". */
const COUNT_KEYS: Readonly<Record<SyncedEntity, CountKey | null>> = Object.freeze({
  property: null,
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
  annotation: 'cascadeDelete.count.annotation',
  measurement: 'cascadeDelete.count.measurement',
  calibration: null,
  photo_alignment: null,
  event_photo: null,
  event_material: null,
  event_document: null,
  setting: null,
});

/** What a cleared column assigned the row to, in words. */
type AssignmentKind = 'room' | 'wall' | 'property' | 'other';

function assignmentKind(column: string): AssignmentKind {
  switch (column) {
    case 'room_id':
      return 'room';
    case 'wall_id':
      return 'wall';
    case 'property_id':
      return 'property';
    default:
      return 'other';
  }
}

const sameRoot = (a: TrashGroupRoot, b: TrashGroupRoot): boolean =>
  a.entity === b.entity && a.id === b.id;

/** The trash list, or none if it cannot be read: the texts then name items by kind only. */
function readGroups(request: RestoreGroupRequest): readonly TrashGroupListItem[] {
  try {
    return request.listGroups();
  } catch {
    return [];
  }
}

/** The name of the group whose root is `root`, as its trash row shows it, or null if not listed. */
function titleOf(
  root: TrashGroupRoot,
  groups: readonly TrashGroupListItem[],
  t: TFunction,
): string | null {
  const group = groups.find((item) => sameRoot(item.root, root));
  return group === undefined ? null : trashGroupTitle(group, t);
}

/**
 * The calm note for `cleared`: per table, kind of assignment and trash group it pointed into, one
 * sentence what is now without Room, Wall or home ("2 Fotos sind jetzt ohne Wand.") and one where
 * that lies ("Die Wand liegt im Papierkorb bei Raum Küche."). The restored root itself is named by
 * its title. Null if nothing was cleared.
 */
export function clearedAssignmentsNote(
  root: TrashGroupRoot,
  rootTitle: string | null,
  cleared: readonly ClearedAssignment[],
  groups: readonly TrashGroupListItem[],
  t: TFunction,
): string | null {
  const buckets = new Map<string, { first: ClearedAssignment; ids: Set<string> }>();
  for (const item of cleared) {
    const key = [
      item.entity,
      assignmentKind(item.column),
      item.trashedIn.entity,
      item.trashedIn.id,
    ].join(':');
    const bucket = buckets.get(key) ?? { first: item, ids: new Set<string>() };
    bucket.ids.add(item.id);
    buckets.set(key, bucket);
  }
  const sentences: string[] = [];
  for (const { first, ids } of buckets.values()) {
    const kind = assignmentKind(first.column);
    const count = ids.size;
    const isRoot = count === 1 && sameRoot({ entity: first.entity, id: first.id }, root);
    const items = isRoot && rootTitle !== null ? rootTitle : countText(first.entity, count, t);
    // Only a Contact lives on without its home: it is there for every home then.
    const lost = first.entity === 'contact' && kind === 'property' ? 'contactProperty' : kind;
    sentences.push(t(`restoreGroup.cleared.${lost}`, { count, items }));
    const group = titleOf(first.trashedIn, groups, t);
    sentences.push(
      group === null
        ? t(`restoreGroup.clearedWhereUnnamed.${kind}`)
        : t(`restoreGroup.clearedWhere.${kind}`, { group }),
    );
  }
  return sentences.length === 0 ? null : sentences.join(' ');
}

/** "3 Fotos", or "3 Einträge" for a table the note has no word for. */
function countText(entity: SyncedEntity, count: number, t: TFunction): string {
  const key = COUNT_KEYS[entity] ?? 'restoreGroup.count.other';
  return t(key, { count, number: format.number(count) });
}

type BlockedChoice = 'close' | 'open' | 'restore-first';

/** What the user chose in the blocked dialog. */
type BlockedAnswer =
  | { readonly kind: 'restore-first'; readonly root: TrashGroupRoot; readonly title: string }
  | { readonly kind: 'done'; readonly open: BlockingItem | null };

/**
 * The dialog of `restore-blocked`: names the blocking item and the group, never by table or ID.
 * A trashed blocker that roots a listed group can be restored first; an active one opened.
 */
async function askBlocked(
  detail: RestoreBlocked,
  request: RestoreGroupRequest,
  { ask, t }: RestoreGroupDeps,
): Promise<BlockedAnswer> {
  const groups = readGroups(request);
  const title = titleOf(request.root, groups, t) ?? t('restoreGroup.thisItem');
  const blocking: BlockingItem = { ...detail.blockedBy };
  const close: DialogButton<BlockedChoice> = {
    choice: 'close',
    label: t('restoreGroup.action.close'),
    style: 'cancel',
  };
  const dialogTitle = t('restoreGroup.failedTitle');
  if (blocking.state === 'trashed') {
    const blockerRoot = { entity: blocking.entity, id: blocking.id };
    const blocker = titleOf(blockerRoot, groups, t);
    if (blocker === null) {
      await ask({
        title: dialogTitle,
        message: t('restoreGroup.blockedByTrashedUnlisted', {
          title,
          item: t(ITEM_KEYS[blocking.entity]),
        }),
        buttons: [close],
        dismissChoice: 'close',
      });
      return { kind: 'done', open: null };
    }
    const choice = await ask<BlockedChoice>({
      title: dialogTitle,
      message: t('restoreGroup.blockedByTrashed', { title, blocker }),
      buttons: [
        close,
        {
          choice: 'restore-first',
          label: t('restoreGroup.action.restoreFirst', { blocker }),
          style: 'default',
        },
      ],
      dismissChoice: 'close',
    });
    return choice === 'restore-first'
      ? { kind: 'restore-first', root: blockerRoot, title: blocker }
      : { kind: 'done', open: null };
  }
  const canOpen = blockingTarget(blocking) !== null;
  const choice = await ask<BlockedChoice>({
    title: dialogTitle,
    message: t('restoreGroup.blockedByActive', { title, item: t(ITEM_KEYS[blocking.entity]) }),
    buttons: canOpen
      ? [close, { choice: 'open', label: t('restoreGroup.action.open'), style: 'default' }]
      : [close],
    dismissChoice: 'close',
  });
  return { kind: 'done', open: choice === 'open' ? blocking : null };
}

/** The confirmation of restoring the blocking group `blocker` first, with its name. */
function restoreFirstDialog(blocker: string, t: TFunction): Dialog<'restore' | 'cancel'> {
  return {
    title: t('restoreGroup.restoreFirstTitle', { blocker }),
    message: t('restoreGroup.restoreFirstMessage', { blocker }),
    buttons: [
      { choice: 'cancel', label: t('restoreGroup.action.cancel'), style: 'cancel' },
      { choice: 'restore', label: t('restoreGroup.action.restore'), style: 'default' },
    ],
    dismissChoice: 'cancel',
  };
}

/** The keys of `restoreGroup` that reword a general text for a restore. */
type RestoreKey =
  | 'restoreGroup.failedTitle'
  | 'restoreGroup.maybeRestoredTitle'
  | 'restoreGroup.writeFailed'
  | 'restoreGroup.commitUncertain'
  | 'restoreGroup.writesBlocked'
  | 'restoreGroup.notInTrash';

/**
 * The general texts of `dataAccess.error` that speak of saving, with their restore wording. Every
 * other text (restart, storage, unreadable value, unexpected) fits a restore as it is.
 */
const RESTORE_WORDING: Readonly<Partial<Record<ParseKeys, RestoreKey>>> = Object.freeze({
  'dataAccess.error.notSavedTitle': 'restoreGroup.failedTitle',
  'dataAccess.error.maybeSavedTitle': 'restoreGroup.maybeRestoredTitle',
  'dataAccess.error.writeFailed': 'restoreGroup.writeFailed',
  'dataAccess.error.commitUncertain': 'restoreGroup.commitUncertain',
  'dataAccess.error.writesBlocked': 'restoreGroup.writesBlocked',
  'dataAccess.error.entityNotFound': 'restoreGroup.notInTrash',
});

type FailureChoice = 'retry' | 'reload' | 'close';

/**
 * The message after `error`, mapped by `repositoryErrorKeys` with restore wording. Its buttons as
 * in the purge flow: "Erneut versuchen" next to "Schließen", "Neu laden" alone (closing reloads
 * too), or only "Schließen" where no button helps (a restart, an update, freeing storage).
 */
function failureDialog(error: unknown, t: TFunction): Dialog<FailureChoice> {
  const keys = repositoryErrorKeys(error);
  const title = t(RESTORE_WORDING[keys.title] ?? keys.title);
  const message = t(RESTORE_WORDING[keys.message] ?? keys.message);
  const close: DialogButton<FailureChoice> = {
    choice: 'close',
    label: t('restoreGroup.action.close'),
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

/** Joins notes, null for none. */
function joinNotes(notes: readonly string[]): string | null {
  return notes.length === 0 ? null : notes.join(' ');
}

/**
 * Facade: restores the group; after a block, names the blocking item and, if the user chooses,
 * restores its group first and tries again; after a failure, explains it and tries again if the
 * user retries. Never throws for a failed call; only what `ask` throws reaches the caller.
 */
export async function confirmAndRestore(
  request: RestoreGroupRequest,
  deps: RestoreGroupDeps,
): Promise<RestoreGroupFlowOutcome> {
  const { ask, t } = deps;
  const notes: string[] = [];
  // Set once a blocking group came back first: the trash changed, whatever happens next.
  let changed = false;
  for (;;) {
    const groups = readGroups(request);
    let outcome: RestoreOutcome;
    try {
      outcome = request.restore(request.root);
    } catch (error: unknown) {
      const blocked = restoreBlockedOf(error);
      if (blocked !== null) {
        const answer = await askBlocked(blocked, request, deps);
        if (answer.kind === 'done') {
          return { restored: false, reload: changed, open: answer.open, note: joinNotes(notes) };
        }
        const confirmed = await ask(restoreFirstDialog(answer.title, t));
        if (confirmed !== 'restore') {
          return { restored: false, reload: changed, open: null, note: joinNotes(notes) };
        }
        const first = await confirmAndRestore({ ...request, root: answer.root }, deps);
        if (first.note !== null) notes.push(first.note);
        if (!first.restored) {
          return {
            restored: false,
            reload: changed || first.reload,
            open: first.open,
            note: joinNotes(notes),
          };
        }
        changed = true;
        continue;
      }
      const choice = await ask(failureDialog(error, t));
      if (choice === 'retry') continue;
      return {
        restored: false,
        reload: changed || choice === 'reload',
        open: null,
        note: joinNotes(notes),
      };
    }
    const note = clearedAssignmentsNote(
      request.root,
      titleOf(request.root, groups, t),
      outcome.clearedAssignments,
      groups,
      t,
    );
    if (note !== null) notes.push(note);
    return { restored: true, reload: true, open: null, note: joinNotes(notes) };
  }
}
