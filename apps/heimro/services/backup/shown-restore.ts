/**
 * What the app shows of a restore while it runs, and its result until the user confirmed it (#367).
 * The root layout draws it over every screen (`features/backup/restore-cover.tsx`).
 *
 * It lives in a `globalThis` slot above the screens and their data access: a restore builds all
 * screens anew, and Fast Refresh re-runs modules and would reset a module variable. Observer, like
 * the data access (`data-access-slot.ts`). Pure: `startLiveRestore` (`expo-restore.ts`) runs the
 * restore of the device through it.
 *
 * For the same reason the slot holds how to cancel the running restore, what the buttons of its result
 * do, and how often a restore failed in a row (ADR-0030 §2.3).
 */
import type { LiveRestoreRequest, LiveRestoreResult } from './expo-restore';
import type { RestoreEndAction } from './restore-end-message';
import {
  countRestoreFailure,
  type RestoreFailureAction,
  type RestoreFailureCount,
} from './restore-failure-message';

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

/** The buttons of a result that only the caller of the restore can fill. */
export type RestoreCallerAction = Exclude<
  RestoreEndAction | RestoreFailureAction,
  'continue' | 'contact-support' | 'manage-storage'
>;

/**
 * What those buttons do. One that is left out gets no button. Each runs once the screens are free again,
 * so it can start the next restore or lead to a screen. The screen that passed them may be gone by then.
 *
 * `continue` is there in any case and only confirms the result; here the caller is told of it, so that it
 * can give up what it kept for the other buttons.
 */
export type RestoreCallerActions = Readonly<
  Partial<Record<RestoreCallerAction | 'continue', () => void>>
>;

/** A restore that has ended, with all its message needs (`restore-result-message.ts`). */
export interface EndedRestore {
  readonly kind: 'ended';
  /** Null if it ended with an error, which `runLiveRestore` has only before it changes anything. */
  readonly result: LiveRestoreResult | null;
  /** See `ShownRestoreOptions.withoutData`. */
  readonly withoutData: boolean;
  readonly actions: RestoreCallerActions;
  /** How often a restore failed in a row, this one included; null if this one did not fail. */
  readonly failures: RestoreFailureCount | null;
}

/** What lies over the screens. A new object for every change. */
export type ShownRestore =
  | {
      readonly kind: 'running';
      readonly step: RestoreStep;
      /** Whole percent of the backup that is copied; null in every other step. */
      readonly percent: number | null;
      /** False from the marker on: a cancel does nothing any more (`onCommitting`). */
      readonly canCancel: boolean;
      /** True from the user's cancel until the restore ended. */
      readonly isCancelling: boolean;
      /** See `ShownRestoreOptions.withoutData`. */
      readonly withoutData: boolean;
    }
  /** It hangs for good, and only closing the app completely helps (`onStuck`). */
  | { readonly kind: 'stuck' }
  /** It has ended; shown until the user confirmed it or went on from it. */
  | EndedRestore;

/** What a restore tells while it runs, and the signal of the user's cancel. */
export type RestoreProgress = Pick<
  LiveRestoreRequest,
  'signal' | 'onWaitingForSave' | 'onProgress' | 'onCommitting' | 'onStuck'
>;

/** What a shown restore needs besides its run. */
export interface ShownRestoreOptions {
  /** Told that the run rejected, without the error, since its text may hold a path. */
  readonly onError: () => void;
  /** True for a restore where there was no data (`runRestoreWithoutData`): it needs other texts. */
  readonly withoutData: boolean;
  readonly actions: RestoreCallerActions;
}

/** The shown restore of one runtime. */
interface ShownRestoreSlot {
  shown: ShownRestore | null;
  /** Aborts the `signal` of the latest run. */
  abort: () => void;
  /** The failures in a row, kept while the user goes on from one try to the next. */
  failures: RestoreFailureCount | null;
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
  return (scope[SLOT_PROPERTY] ??= {
    shown: null,
    abort: () => undefined,
    failures: null,
    listeners: new Set(),
  });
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
 * never rejects: an error of `run` ends as null, after `onError`.
 *
 * @returns null, without calling `run`, while another restore is shown, its result included.
 */
export function runShownRestore(
  run: (progress: RestoreProgress) => Promise<LiveRestoreResult>,
  { onError, withoutData, actions }: ShownRestoreOptions,
  scope: ShownRestoreScope = globalThis,
): Promise<LiveRestoreResult | null> | null {
  const slot = slotOf(scope);
  if (slot.shown !== null) return null;
  const step = (next: RestoreStep, percent: number | null = null): void => {
    // Nothing brings back a cancel once it is gone, nor a restore that hangs.
    if (slot.shown?.kind !== 'running' || !slot.shown.canCancel) return;
    const canCancel = next !== 'swapping';
    // After a cancel no step says anything any more, except that it came too late.
    if (slot.shown.isCancelling && canCancel) return;
    // The copy tells every chunk; only a new whole percent is worth drawing.
    if (slot.shown.step === next && slot.shown.percent === percent) return;
    const isCancelling = false;
    show(slot, { kind: 'running', step: next, percent, canCancel, isCancelling, withoutData });
  };
  const controller = new AbortController();
  slot.abort = () => controller.abort();
  const progress: RestoreProgress = {
    signal: controller.signal,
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
  show(slot, {
    kind: 'running',
    step: 'starting',
    percent: null,
    canCancel: true,
    isCancelling: false,
    withoutData,
  });
  return (async () => {
    let result: LiveRestoreResult | null = null;
    try {
      result = await run(progress);
    } catch {
      onError();
    }
    slot.failures = countRestoreFailure(slot.failures, result?.outcome ?? null);
    show(slot, { kind: 'ended', result, withoutData, actions, failures: slot.failures });
    return result;
  })();
}

/**
 * Cancels the running restore, also while it waits. Does nothing once a cancel has no effect any more,
 * nor at a second call.
 */
export function cancelShownRestore(scope: ShownRestoreScope = globalThis): void {
  const slot = slotOf(scope);
  const { shown } = slot;
  if (shown?.kind !== 'running' || !shown.canCancel || shown.isCancelling) return;
  show(slot, { ...shown, isCancelling: true });
  slot.abort();
}

/**
 * The user has read the result and leaves the restore: the screens are free again, and the next failure
 * counts as the first. Then the caller is told (`RestoreCallerActions`). Does nothing if `shown` is not what
 * is shown now, so a second tap never confirms the result of a later restore.
 */
export function confirmShownRestore(
  shown: ShownRestore,
  scope: ShownRestoreScope = globalThis,
): void {
  const slot = slotOf(scope);
  if (slot.shown !== shown || shown.kind !== 'ended') return;
  slot.failures = null;
  show(slot, null);
  shown.actions.continue?.();
}

/**
 * The user goes on from the result with `action`: frees the screens like `confirmShownRestore`, but keeps
 * the count of failures (ADR-0030 §2.3), and then runs what the caller passed. A second tap does nothing.
 */
export function continueFromShownRestore(
  shown: EndedRestore,
  action: RestoreCallerAction,
  scope: ShownRestoreScope = globalThis,
): void {
  const slot = slotOf(scope);
  if (slot.shown !== shown) return;
  show(slot, null);
  shown.actions[action]?.();
}

/**
 * The user left the screen that starts restores: the next failure counts as the first. Does nothing while
 * a restore is shown, since that restore builds the screens anew and nobody left.
 */
export function forgetRestoreFailures(scope: ShownRestoreScope = globalThis): void {
  const slot = slotOf(scope);
  if (slot.shown === null) slot.failures = null;
}
