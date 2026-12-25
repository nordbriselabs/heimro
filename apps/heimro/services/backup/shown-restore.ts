/**
 * What the app shows of a restore while it runs, and its result until the user confirmed it (#367).
 * The root layout draws it over every screen (`features/backup/restore-cover.tsx`).
 *
 * It lives in a `globalThis` slot above the screens and their data access: a restore builds all
 * screens anew, and Fast Refresh re-runs modules and would reset a module variable. Observer, like
 * the data access (`data-access-slot.ts`). Pure: `startLiveRestore` (`expo-restore.ts`) runs the
 * restore of the device through it.
 */
import type { LiveRestoreRequest, LiveRestoreResult } from './expo-restore';

/** What a running restore does now, as far as the user is told. */
export type RestoreStep =
  /** It waits for its turn, or prepares. */
  | 'starting'
  /** It waits for the last step of a save that has ended (`onWaitingForSave`). */
  | 'waiting-for-save'
  /** The backup is copied; `percent` says how far. */
  | 'copying'
  /** The copy is complete: its checks and the safety backup of the data before. */
  | 'checking'
  /** From the marker on: the data is exchanged. */
  | 'swapping';

/** What lies over the screens. A new object for every change. */
export type ShownRestore =
  | {
      readonly kind: 'running';
      readonly step: RestoreStep;
      /** Whole percent of the backup that is copied; null in every other step. */
      readonly percent: number | null;
      /** False from the marker on: a cancel does nothing any more (`onCommitting`). */
      readonly canCancel: boolean;
    }
  /** It hangs for good, and only closing the app completely helps (`onStuck`). */
  | { readonly kind: 'stuck' }
  /** It has ended; shown until `confirmShownRestore`. */
  | {
      readonly kind: 'ended';
      /** Null if it ended with an error, which `runLiveRestore` has only before it changes anything. */
      readonly result: LiveRestoreResult | null;
    };

/** What a restore tells while it runs. */
export type RestoreProgress = Pick<
  LiveRestoreRequest,
  'onWaitingForSave' | 'onProgress' | 'onCommitting' | 'onStuck'
>;

/** The shown restore of one runtime. */
interface ShownRestoreSlot {
  shown: ShownRestore | null;
  readonly listeners: Set<() => void>;
}

/** The `globalThis` property of the slot. Named for the app, so no library can collide with it. */
const SLOT_PROPERTY = '__nordbriseHeimroShownRestore';

declare global {
  /** The shown restore of this JavaScript runtime; see `shown-restore.ts`. */
  var __nordbriseHeimroShownRestore: ShownRestoreSlot | undefined;
}

/** Where the slot lives: `globalThis` in the app, a plain object in tests. */
export type ShownRestoreScope = Partial<Pick<typeof globalThis, typeof SLOT_PROPERTY>>;

/** The slot of this runtime, created on first use. */
function slotOf(scope: ShownRestoreScope): ShownRestoreSlot {
  return (scope[SLOT_PROPERTY] ??= { shown: null, listeners: new Set() });
}

/** What lies over the screens now: the same object until it changes; null if nothing does. */
export function shownRestore(scope: ShownRestoreScope = globalThis): ShownRestore | null {
  return slotOf(scope).shown;
}

/**
 * Calls `listener` after every change; it reads the new value with `shownRestore`.
 *
 * @returns the unsubscribe function.
 */
export function onShownRestoreChanged(
  listener: () => void,
  scope: ShownRestoreScope = globalThis,
): () => void {
  const { listeners } = slotOf(scope);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function show(slot: ShownRestoreSlot, shown: ShownRestore | null): void {
  slot.shown = shown;
  for (const listener of [...slot.listeners]) listener();
}

/**
 * Runs `run` and shows it from this call on, until the user has confirmed its result. The promise
 * never rejects: an error of `run` ends as null, after `onError`, which gets no error since its text
 * may hold a path.
 *
 * @returns null, without calling `run`, while another restore is shown, its result included.
 */
export function runShownRestore(
  run: (progress: RestoreProgress) => Promise<LiveRestoreResult>,
  onError: () => void,
  scope: ShownRestoreScope = globalThis,
): Promise<LiveRestoreResult | null> | null {
  const slot = slotOf(scope);
  if (slot.shown !== null) return null;
  const step = (next: RestoreStep, percent: number | null = null): void => {
    // Nothing brings back a cancel once it is gone, nor a restore that hangs.
    if (slot.shown?.kind !== 'running' || !slot.shown.canCancel) return;
    // The copy tells every chunk; only a new whole percent is worth drawing.
    if (slot.shown.step === next && slot.shown.percent === percent) return;
    show(slot, { kind: 'running', step: next, percent, canCancel: next !== 'swapping' });
  };
  const progress: RestoreProgress = {
    onWaitingForSave: () => step('waiting-for-save'),
    onProgress: (copied, total) => {
      if (copied >= total) step('checking');
      else step('copying', Math.floor((copied / total) * 100));
    },
    onCommitting: () => step('swapping'),
    onStuck: () => {
      if (slot.shown?.kind === 'running') show(slot, { kind: 'stuck' });
    },
  };
  show(slot, { kind: 'running', step: 'starting', percent: null, canCancel: true });
  return (async () => {
    let result: LiveRestoreResult | null = null;
    try {
      result = await run(progress);
    } catch {
      onError();
    }
    show(slot, { kind: 'ended', result });
    return result;
  })();
}

/**
 * The user has read the result: the screens are free again. Does nothing if `shown` is not what is
 * shown now, so a second tap never confirms the result of a later restore.
 */
export function confirmShownRestore(
  shown: ShownRestore,
  scope: ShownRestoreScope = globalThis,
): void {
  const slot = slotOf(scope);
  if (slot.shown === shown && shown.kind === 'ended') show(slot, null);
}
