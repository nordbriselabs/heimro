/**
 * "Papierkorb leeren" (ADR-0026 §3 "Manual purge" and "Empty trash"; #166): the flow behind the
 * button of the trash screen – a confirmation that names how many photos and documents the whole
 * trash holds and that earlier backups still hold them, the run under the data lock
 * (`services/trash/empty-trash.ts`) with its progress, and at the end only the groups that are
 * still blocked, each with the dialog of ADR-0026 §2 ("Blocks"), which never offers to delete the
 * blocking item for good.
 *
 * Cancelling ends the flow before the run, so nothing is written. Each group is deleted for good in
 * its own transaction: whatever ends the run, groups deleted before stay deleted and every other
 * group stays whole in the trash. A failure is explained with the next step
 * (`apps/heimro/CLAUDE.md` → "Error messages"); after any run the screen reads the trash again, so
 * a trash with nothing blocked shows as empty.
 */
import type { CascadeCounts, TrashGroupListItem, TrashGroupRoot } from '@nordbrise/home-core';
import type { ParseKeys, TFunction } from 'i18next';

import { format } from '../../i18n/format';
import { repositoryErrorKeys } from '../../services/data-access/repository-error-message';
import type { AskDialog, Dialog, DialogButton } from '../../services/dialog';
import type { EmptyTrashOutcome } from '../../services/trash/empty-trash';
import {
  blockedDialog,
  blockingItemOf,
  type BlockingItem,
  type PurgeGroupRequest,
} from './purge-group';
import { trashGroupTitle } from './trash-list';

/** Progress of the run, as home-core reports it after each group. */
export interface EmptyTrashProgressView {
  readonly pass: number;
  readonly triedInPass: number;
  readonly groupsInPass: number;
  readonly purgedGroups: number;
}

/** One "Papierkorb leeren" action. */
export interface EmptyTrashRequest {
  /** `TrashRepository.listGroups`: reads only; for the confirmation's counts and group names. */
  readonly listGroups: () => readonly TrashGroupListItem[];
  /** `TrashRepository.describeGroup`: reads only; for a trashed blocking item's date. */
  readonly describeGroup: PurgeGroupRequest['describeGroup'];
  /**
   * Empties the trash under the data lock (`emptyTrashUnderLock`); never rejects. `confirmed`: the
   * groups the confirmation counted; only these are purged, each only as it was read then. Bound to
   * the data `listGroups` reads from when the request is built, before any dialog: over other data
   * it ends as `data-replaced` (#354).
   */
  readonly empty: (
    confirmed: readonly TrashGroupListItem[],
    onProgress: (progress: EmptyTrashProgressView) => void | Promise<void>,
  ) => Promise<EmptyTrashOutcome>;
}

/** What the flow shows the dialogs with, and where it reports progress. */
export interface EmptyTrashDeps {
  readonly ask: AskDialog;
  /** `t` of `useTranslation()`. */
  readonly t: TFunction;
  /** Gets the progress after each group; may return a promise to let the screen draw. */
  readonly onProgress: (progress: EmptyTrashProgressView) => void | Promise<void>;
}

/** How the flow ended. */
export type EmptyTrashFlowOutcome =
  /** The user cancelled, or the trash was empty; nothing was written. */
  | { readonly kind: 'cancelled' }
  /**
   * The run went through. The screen reads the trash again. `open`: a blocking item the user chose
   * to open from a blocked dialog, or null. `keptFiles`: the deleted files that stay on the device
   * for now, for the calm note (#285); 0 shows none.
   */
  | {
      readonly kind: 'done';
      readonly open: BlockingItem | null;
      readonly keptFiles: number;
    }
  /** A step failed and the user closed its message. `reload`: read the trash again. */
  | { readonly kind: 'failed'; readonly reload: boolean };

/** The photos and documents of every group in the trash, each group's root included. */
export function trashTotals(groups: readonly TrashGroupListItem[]): {
  readonly photos: number;
  readonly documents: number;
} {
  const sum = (key: keyof CascadeCounts): number =>
    groups.reduce((total, group) => total + (group.counts[key] ?? 0), 0);
  return { photos: sum('photo'), documents: sum('document') };
}

/** "Durchgang 1: 3 von 7 Einträgen geprüft, 2 endgültig gelöscht." */
export function emptyTrashProgressText(progress: EmptyTrashProgressView, t: TFunction): string {
  return t('trashEmpty.progress', {
    pass: format.number(progress.pass),
    tried: format.number(progress.triedInPass),
    total: format.number(progress.groupsInPass),
    purged: format.number(progress.purgedGroups),
  });
}

type ConfirmChoice = 'empty' | 'cancel';

function confirmDialog(groups: readonly TrashGroupListItem[], t: TFunction): Dialog<ConfirmChoice> {
  const { photos, documents } = trashTotals(groups);
  return {
    title: t('trashEmpty.confirmTitle'),
    message: t('trashEmpty.confirmMessage', {
      photos: t('trashPurge.count.photo', { count: photos, number: format.number(photos) }),
      documents: t('trashPurge.count.document', {
        count: documents,
        number: format.number(documents),
      }),
    }),
    buttons: [
      { choice: 'cancel', label: t('trashPurge.action.cancel'), style: 'cancel' },
      { choice: 'empty', label: t('trashEmpty.action.empty'), style: 'destructive' },
    ],
    dismissChoice: 'cancel',
  };
}

type MessageChoice = 'retry' | 'reload' | 'close';

/** A message with "Schließen" alone. */
function closeOnly(
  message: string,
  t: TFunction,
  title: string = t('trashEmpty.failedTitle'),
): Dialog<MessageChoice> {
  return {
    title,
    message,
    buttons: [closeButton(t)],
    dismissChoice: 'close',
  };
}

/** A message with "Erneut versuchen" next to "Schließen". */
function withRetry(message: string, t: TFunction): Dialog<MessageChoice> {
  return {
    title: t('trashEmpty.failedTitle'),
    message,
    buttons: [
      closeButton(t),
      { choice: 'retry', label: t('dataAccess.error.action.retry'), style: 'default' },
    ],
    dismissChoice: 'close',
  };
}

/** A message with "Neu laden" alone: after a run, the screen must show what is left. */
function withReload(message: string, t: TFunction): Dialog<MessageChoice> {
  return {
    title: t('trashEmpty.failedTitle'),
    message,
    buttons: [{ choice: 'reload', label: t('trashEmpty.action.reload'), style: 'default' }],
    dismissChoice: 'reload',
  };
}

/** The keys of `trashEmpty` that reword a general text for the read before the confirmation. */
type TrashEmptyKey =
  | 'trashEmpty.failedTitle'
  | 'trashEmpty.notEmptiedTitle'
  | 'trashEmpty.readFailed'
  | 'trashEmpty.dataReplaced';

/**
 * The general texts of `dataAccess.error` that a failed read of the trash words itself: nothing was
 * deleted yet. Every other text (restart, unreadable value) fits as it is.
 */
const READ_WORDING: Readonly<Partial<Record<ParseKeys, TrashEmptyKey>>> = Object.freeze({
  'dataAccess.error.notSavedTitle': 'trashEmpty.failedTitle',
  'dataAccess.error.notLoadedTitle': 'trashEmpty.failedTitle',
  'dataAccess.error.unexpectedTitle': 'trashEmpty.failedTitle',
  'dataAccess.error.dataReplacedTitle': 'trashEmpty.notEmptiedTitle',
  'dataAccess.error.readFailed': 'trashEmpty.readFailed',
  'dataAccess.error.unexpected': 'trashEmpty.readFailed',
  'dataAccess.error.dataReplaced': 'trashEmpty.dataReplaced',
});

/**
 * The message after `listGroups` threw `error`, mapped as every repository error
 * (`repositoryErrorKeys`): "Erneut versuchen" only where reading again can help, so not over
 * repositories of replaced data (#355) and not before a restart.
 */
function readFailureDialog(error: unknown, t: TFunction): Dialog<MessageChoice> {
  const keys = repositoryErrorKeys(error);
  const title = t(READ_WORDING[keys.title] ?? keys.title);
  const message = t(READ_WORDING[keys.message] ?? keys.message);
  switch (keys.action?.kind) {
    case 'retry':
      return { ...withRetry(message, t), title };
    case 'reload':
      return { ...withReload(message, t), title };
    case 'manage-storage':
    case undefined:
      return { ...closeOnly(message, t), title };
  }
}

function closeButton(t: TFunction): DialogButton<MessageChoice> {
  return { choice: 'close', label: t('trashPurge.action.close'), style: 'cancel' };
}

/**
 * Facade: reads the trash, asks, empties it with progress, then explains a failure and shows each
 * group that is still blocked. Never throws for a failed call; only what `ask` throws reaches the
 * caller.
 */
export async function confirmAndEmptyTrash(
  request: EmptyTrashRequest,
  { ask, t, onProgress }: EmptyTrashDeps,
): Promise<EmptyTrashFlowOutcome> {
  for (;;) {
    let groups: readonly TrashGroupListItem[];
    try {
      groups = request.listGroups();
    } catch (error: unknown) {
      const choice = await ask(readFailureDialog(error, t));
      if (choice === 'retry') continue;
      return { kind: 'failed', reload: choice === 'reload' };
    }
    if (groups.length === 0) return { kind: 'cancelled' };
    if ((await ask(confirmDialog(groups, t))) !== 'empty') return { kind: 'cancelled' };

    // The groups just counted: a group trashed or changed while the run waits for the data lock
    // stays in the trash (ADR-0026 §2).
    const outcome = await request.empty(groups, onProgress);
    switch (outcome.kind) {
      case 'not-normal-mode':
        await ask(closeOnly(t('trashEmpty.notNormalMode'), t));
        return { kind: 'failed', reload: false };
      case 'data-replaced':
        // No retry: the confirmation belongs to the data of before (#354).
        await ask(closeOnly(t('trashEmpty.dataReplaced'), t, t('trashEmpty.notEmptiedTitle')));
        return { kind: 'failed', reload: false };
      case 'restore-marker':
        await ask(closeOnly(t('trashEmpty.restorePending'), t));
        return { kind: 'failed', reload: false };
      case 'check-failed': {
        const choice = await ask(withRetry(t('trashEmpty.checkFailed'), t));
        if (choice === 'retry') continue;
        return { kind: 'failed', reload: false };
      }
      case 'failed':
        await ask(withReload(t('trashEmpty.runFailed'), t));
        return { kind: 'failed', reload: true };
      case 'emptied':
        return reportEmptied(outcome, groups, request, ask, t);
    }
  }
}

/** After a run: the note on failed groups, then one blocked dialog per group that stays. */
async function reportEmptied(
  outcome: Extract<EmptyTrashOutcome, { kind: 'emptied' }>,
  groups: readonly TrashGroupListItem[],
  request: EmptyTrashRequest,
  ask: AskDialog,
  t: TFunction,
): Promise<EmptyTrashFlowOutcome> {
  const { keptFiles } = outcome;
  if (outcome.stopped) {
    await ask(closeOnly(t('trashEmpty.stopped'), t));
  } else if (outcome.failed.length > 0) {
    const count = outcome.failed.length;
    await ask(withReload(t('trashEmpty.someFailed', { count, number: format.number(count) }), t));
  }
  for (const { group, error } of outcome.blocked) {
    const item = blockingItemOf(error);
    // `blocked` holds only `purge-blocked` errors; a group without one is not shown.
    if (item === null) continue;
    const root = { entity: group.entity, id: group.id };
    const title = t('trashEmpty.blockedTitle', { title: groupTitle(root, groups, t) });
    const choice = await ask(blockedDialog(item, request, t, title));
    if (choice === 'open') return { kind: 'done', open: item, keptFiles };
  }
  return { kind: 'done', open: null, keptFiles };
}

/** The group's name as the trash list shows it, or its kind if the list no longer has it. */
function groupTitle(
  root: TrashGroupRoot,
  groups: readonly TrashGroupListItem[],
  t: TFunction,
): string {
  const listed = groups.find(
    (group) => group.root.entity === root.entity && group.root.id === root.id,
  );
  return listed === undefined
    ? trashGroupTitle(
        { root, deletedAt: null, counts: {}, labelPhotos: 0, label: { kind: 'none' } },
        t,
      )
    : trashGroupTitle(listed, t);
}
