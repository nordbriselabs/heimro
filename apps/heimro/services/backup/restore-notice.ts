/**
 * The notice about an interrupted restore (ADR-0012 §5, ADR-0025 §4), shown once per interrupted
 * restore at a normal start. The start cleanup run decides and raises it as plain state; the root
 * layout shows it as an i18n message and only then records it as shown. The run never renders
 * anything itself.
 *
 * It says that the data is unchanged only if `restore-staging/` surely holds no entries of the user
 * (`staging-entries.ts`; ADR-0055, remaining risks 1 and 2) and the open data was surely never restored
 * (ADR-0055, addendum on #524).
 *
 * Observer: the run raises a flag in a `globalThis` slot and notifies the subscribed root layout,
 * which may subscribe before or after the flag is raised.
 */
import { RESTORE_INTERRUPTED_NOTICED_FILE, RESTORE_STAGING_FOLDER } from './backup-layout';

/**
 * Whether a start whose document directory holds `names` owes the user the notice: a restore left
 * `restore-staging/` behind, and its notice was not shown yet. Both are checked by name only, so
 * the check needs no `FileStat` (ADR-0025 §4).
 *
 * After a power loss `restore-interrupted.noticed` can be back from an earlier restore. The start
 * cleanup covers that for a folder that may hold entries of the user (`raiseHeldBackNotice`).
 */
export function needsInterruptedRestoreNotice(names: readonly string[]): boolean {
  return (
    names.includes(RESTORE_STAGING_FOLDER) && !names.includes(RESTORE_INTERRUPTED_NOTICED_FILE)
  );
}

/** What the notice says about the data. */
export type InterruptedRestoreNotice =
  /** The data is unchanged. */
  | 'unchanged'
  /**
   * Entries of the user may be missing in the app and be in `restore-staging/`, which the cleanup sets
   * aside as older data.
   */
  | 'entries-aside'
  /**
   * The same of an earlier restore, once a later one may have replaced the data (#367): the entries are
   * still set aside, but nothing is said of the data shown now. Speaks of no `restore-staging/`.
   */
  | 'earlier-entries-aside'
  /**
   * About a `restore-staging/` next to data that may be restored itself, so nothing may be said of that
   * data (#524). Nor that the folder was set aside: the notice mostly comes before the cleanup, and the
   * cleanup can fail (#527).
   */
  | 'unclear';

/** The notice state of one runtime, in a `globalThis` slot. */
interface RestoreNoticeSlot {
  /** Set by the run, cleared to null by the one listener that shows the notice. */
  pending: InterruptedRestoreNotice | null;
  /** The dialog the notice waits for (`holdInterruptedRestoreNotice`); null if there is none. */
  heldBy: object | null;
  readonly listeners: Set<() => void>;
}

/** The `globalThis` property of the slot. Named for the app, so no library can collide with it. */
const SLOT_PROPERTY = '__nordbriseHeimroRestoreNotice';

declare global {
  /** The interrupted-restore notice of this JavaScript runtime; see `restore-notice.ts`. */
  var __nordbriseHeimroRestoreNotice: RestoreNoticeSlot | undefined;
}

/** Where the slot lives: `globalThis` in the app, a plain object in tests. */
export type RestoreNoticeScope = Partial<Pick<typeof globalThis, typeof SLOT_PROPERTY>>;

/**
 * The slot of this runtime, created on first use. In `globalThis`, like the start cleanup's own
 * slot: Fast Refresh re-runs modules and would reset a module variable.
 */
function restoreNoticeSlot(scope: RestoreNoticeScope): RestoreNoticeSlot {
  const held = scope[SLOT_PROPERTY];
  if (held !== undefined) return held;
  const slot: RestoreNoticeSlot = { pending: null, heldBy: null, listeners: new Set() };
  scope[SLOT_PROPERTY] = slot;
  return slot;
}

/** Raises the notice and tells every subscriber. Called by the start cleanup run. */
export function raiseInterruptedRestoreNotice(
  notice: InterruptedRestoreNotice,
  scope: RestoreNoticeScope = globalThis,
): void {
  const slot = restoreNoticeSlot(scope);
  slot.pending = notice;
  notifyListeners(slot);
}

function notifyListeners(slot: RestoreNoticeSlot): void {
  for (const listener of [...slot.listeners]) listener();
}

/**
 * Lets the notice wait while another dialog is open: on Android a new alert closes the one that is
 * shown, so nobody reads that one. Show that dialog only while the app is in the foreground: Android
 * loses one that comes in the background and never says that it is closed, so the notice would wait
 * until the root layout is mounted anew (#488).
 * Kept in the slot, so it holds over new screens and Fast Refresh.
 *
 * @returns call it once the dialog is closed; the notice then goes to whoever is subscribed. It does
 *   nothing once a later dialog holds the notice.
 */
export function holdInterruptedRestoreNotice(scope: RestoreNoticeScope = globalThis): () => void {
  const slot = restoreNoticeSlot(scope);
  const dialog = {};
  slot.heldBy = dialog;
  return () => {
    if (slot.heldBy !== dialog) return;
    slot.heldBy = null;
    notifyListeners(slot);
  };
}

/**
 * Forgets a dialog that may have gone without a word: Android removes it with its activity. The root
 * layout calls this when it is mounted anew, before it draws anything; its screens then subscribe.
 */
export function endInterruptedRestoreNoticeHold(scope: RestoreNoticeScope = globalThis): void {
  restoreNoticeSlot(scope).heldBy = null;
}

/**
 * Keeps a notice that still waits true once a restore in the running app replaced the data (#367):
 * "unchanged" is dropped, and entries set aside are told without a word on the data shown now.
 *
 * `unclear` becomes `earlier-entries-aside` too (#527). Its advice to start the restore again would be
 * wrong right after one, and dropping it could hide entries. That data was set aside is true by then: a
 * restore begins only once the cleanup moved `restore-staging/` away. In two cases the notice speaks
 * of older data that is not there: that folder was empty and so deleted instead, or the app never used it
 * (`data.damaged-<ms>-unused/`), so it holds no entry that is not also in the picked backup.
 */
export function keepNoticeTrueAfterRestore(scope: RestoreNoticeScope = globalThis): void {
  const slot = restoreNoticeSlot(scope);
  if (slot.pending !== null) {
    slot.pending = slot.pending === 'unchanged' ? null : 'earlier-entries-aside';
  }
}

/** What `showInterruptedRestoreNotice` needs. */
export interface ShowRestoreNoticeOptions {
  /** Shows the notice to the user. If it throws, the notice is not recorded as shown. */
  readonly show: (notice: InterruptedRestoreNotice) => void;
  /**
   * Records that the notice was shown (creates `restore-interrupted.noticed`), unless
   * `restore-staging/` went while the notice waited.
   */
  readonly recordShown: () => void;
  readonly scope?: RestoreNoticeScope;
}

/**
 * Subscribes the root layout: whenever the notice is raised – also if it was raised before this
 * call – it calls `show` once and then `recordShown`, but only while no other dialog is open
 * (`holdInterruptedRestoreNotice`). Subscribe only while the app is in the foreground, and unsubscribe
 * when it leaves: the notice then waits in the slot. Recording only after showing means a notice is
 * never recorded before it was shown.
 *
 * If the app ends before, the next start decides anew by what is on the device: it shows the notice
 * only if `restore-staging/` is still there (ADR-0025 §4). A notice that still waited after the cleanup
 * set that folder aside is lost, and so is every `earlier-entries-aside`. That is accepted (#488;
 * ADR-0055, remaining risk 9): the entries stay in `data.damaged-<ms>/`, which only the user deletes,
 * so the folder itself, not a stored notice, is what tells the backup screen of them (#290).
 *
 * `earlier-entries-aside` is not recorded: `restore-interrupted.noticed` speaks of the
 * `restore-staging/` that is there, and would hide the notice of a later restore. `unclear` speaks of that
 * folder and is recorded: otherwise it would come at every start while the folder cannot be moved.
 *
 * @returns the unsubscribe function, for the layout's effect cleanup.
 */
export function showInterruptedRestoreNotice(options: ShowRestoreNoticeOptions): () => void {
  const slot = restoreNoticeSlot(options.scope ?? globalThis);
  const listener = (): void => {
    const { pending } = slot;
    if (pending === null || slot.heldBy !== null) return;
    // Cleared before showing, so a second subscriber or a re-raise cannot show it twice.
    slot.pending = null;
    options.show(pending);
    if (pending !== 'earlier-entries-aside') options.recordShown();
  };
  slot.listeners.add(listener);
  listener();
  return () => {
    slot.listeners.delete(listener);
  };
}
