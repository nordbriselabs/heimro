/**
 * Every end of a restore on the fake device (`fake-restore-device.ts`), and what every start after it has
 * to keep: shared by the tests over several starts (`restore-recovery-crashes.test.ts`,
 * `restore-recovery-closed.test.ts`).
 *
 * Outside `__tests__/`, because Jest runs every file there as a test file. Import it from tests only.
 */
import { expect } from '@jest/globals';

import { stagingMayHoldEntries } from '../services/backup/staging-entries';
import {
  ADDED_ENTRY,
  createDeviceState,
  endProcess,
  filesOf,
  foldersIn,
  has,
  markerText,
  openedIn,
  runSession,
  runSwap,
  startApp,
  type AppStartOutcome,
  type DeviceState,
  type DeviceStep,
  type EndsAt,
  type SwapRunOutcome,
  type SwapStart,
} from './fake-restore-device';
import {
  DATA,
  doc,
  DOCUMENT,
  ENTRY_IDS,
  FAILED,
  MARKER,
  markerFor,
  PREVIOUS,
  real,
  ROLLBACK,
  setUpRestore,
  sizeOf,
  STAGING,
  startUpRow,
  type Setup,
} from './fake-restore-swap';

const { old: OLD, restored: RESTORED } = ENTRY_IDS;

/** The device after R9, right before the swap: old data, staged data and the marker. */
export const beforeSwap = (setup: Setup = {}): DeviceState =>
  createDeviceState(
    (files) => void setUpRestore(files, setup),
    markerText(markerFor(setup.safety ?? 'zip')),
  );

export const swapFrom = (setup: Setup, start?: SwapStart): Promise<SwapRunOutcome> =>
  runSwap(beforeSwap(setup), markerFor(setup.safety ?? 'zip'), start);

export const endsWhen =
  (matches: (step: DeviceStep) => boolean, when: 'before' | 'after' = 'before'): EndsAt =>
  (step) =>
    matches(step) ? when : null;
export const endsAtIndex = (index: number, when: 'before' | 'after'): EndsAt =>
  endsWhen((step) => step.index === index, when);
export const endsAfter = (name: string): EndsAt => endsWhen((step) => step.name === name, 'after');

export const BACKUPS = doc('backups');

/** The ZIPs in `backups/safety/` with name, size and entry. */
export const zipsIn = (state: DeviceState) =>
  state.files.filter(([path]) => path.startsWith(real(`${BACKUPS}/safety/`)));

/** How many folders hold `entry`, whatever the folder is called now. */
export function copiesOf(state: DeviceState, entry = ADDED_ENTRY): number {
  const inFolder = entry.slice(DATA.length);
  return state.files.filter(([path]) => path.endsWith(inFolder)).length;
}

/** Every selection of `items` but the empty one: lost changes, singly and together. */
export function selectionsOf<T>(items: readonly T[]): T[][] {
  return items
    .reduce<T[][]>((sets, item) => [...sets, ...sets.map((set) => [...set, item])], [[]])
    .slice(1);
}

/**
 * Case E of ADR-0055: nothing says that a restore was interrupted, so the start is a normal one.
 * `data/` stays what it is, and the cleanup sets `restore-staging/` aside.
 */
export const isUnmarkedStaging = (state: DeviceState): boolean =>
  has(state, STAGING) && startUpRow(filesOf(state).fileStat) === 'normal';

/** What the start asks for the text of its notice about `restore-staging/`. */
export function mayHoldEntries(state: DeviceState): Promise<boolean> {
  const { fileStat, readHeader } = filesOf(state);
  return stagingMayHoldEntries({
    documentDirectory: DOCUMENT,
    list: () => [],
    exists: (path) => fileStat.lstat(path) !== null,
    size: (path) => sizeOf(fileStat, path) ?? 0,
    readHeader,
  });
}

/** A start kept every data folder and every ZIP, and did nothing that is forbidden. */
export function expectKept(before: DeviceState, outcome: AppStartOutcome): void {
  expect(outcome.violations).toEqual([]);
  expect(foldersIn(outcome.after).sort()).toEqual(foldersIn(before).sort());
  expect(zipsIn(outcome.after)).toEqual(zipsIn(before));
}

/**
 * One more start with "Erneut versuchen", and the cleanup, which only an open app runs. Every data
 * folder is still there afterwards, whatever its name (ADR-0055 §4).
 */
export async function nextStart(
  state: DeviceState,
): Promise<AppStartOutcome & { cleaned: DeviceState }> {
  const outcome = await startApp(state, { retries: true });
  expectKept(state, outcome);
  const { started, after } = outcome;
  const cleaned =
    started?.status.kind === 'ready' ? runSession(after, { adds: null }).after : after;
  expect(foldersIn(cleaned).sort()).toEqual(foldersIn(state).sort());
  return { ...outcome, cleaned };
}

/**
 * The app is usable, `data` is open, and nothing of a restore is left to repair.
 *
 * @returns the device after that start and its cleanup.
 */
export async function expectOpens(state: DeviceState, data: string): Promise<DeviceState> {
  const outcome = await nextStart(endProcess(state));
  expect(outcome.started?.status.kind).toBe('ready');
  expect(outcome.after).toMatchObject({ latchHeld: false, openConnections: 1 });
  if (outcome.automatic !== null) expect(outcome.after.guard).toBeNull();
  expect(openedIn(outcome.after)).toBe(data);
  for (const path of [MARKER, ROLLBACK, PREVIOUS, FAILED]) {
    expect([path, has(outcome.after, path)]).toEqual([path, false]);
  }
  const news = outcome.retry ?? outcome.automatic;
  if (news?.status === 'restored') expect(data).toBe(RESTORED);
  if (news?.status === 'undone') expect(data).toBe(OLD);
  expect(openedIn(outcome.cleaned)).toBe(data);
  expect(foldersIn(outcome.cleaned)).toContain(OLD);
  return outcome.cleaned;
}

/** The ways a running restore can go, besides its end: each is one the app can meet. */
export const swaps: readonly (readonly [string, Setup, SwapStart])[] = [
  ['a ZIP as safety backup', {}, {}],
  ['restored from safety.zip', {}, { source: 'safety-zip' }],
  ['the folder fallback', { safety: 'folder' }, {}],
  ['pending.zip is gone', { pending: false }, {}],
  ['the check fails', {}, { checkPasses: false }],
  ['the number cannot be written', {}, { fails: ({ name }) => name === 'commit number' }],
  ['data/ cannot be renamed', {}, { fails: ({ name }) => name === 'rename data data.previous' }],
  [
    'restore-staging/ cannot be renamed',
    {},
    { fails: ({ name }) => name === 'rename restore-staging data' },
  ],
];

/** Every state a running restore can leave: whole, ended or failed at each step that changes something. */
export async function everyEndOf(setup: Setup, start: SwapStart): Promise<SwapRunOutcome[]> {
  const whole = await swapFrom(setup, start);
  expect(whole.violations).toEqual([]);
  const ends = [whole];
  for (const { index, changes, waits, name } of whole.steps) {
    if (!changes && !waits) continue;
    const isThis = (step: DeviceStep): boolean => step.index === index;
    ends.push(await swapFrom(setup, { ...start, endsAt: endsWhen(isThis, 'before') }));
    ends.push(await swapFrom(setup, { ...start, endsAt: endsWhen(isThis, 'after') }));
    // An open that throws has closed its connection again: the contract of `RestoredDatabase`.
    for (const failure of name === 'open' ? [true] : [true, 'landed' as const]) {
      const fails = (step: DeviceStep) => (isThis(step) ? failure : (start.fails?.(step) ?? false));
      ends.push(await swapFrom(setup, { ...start, fails }));
    }
  }
  return ends;
}
