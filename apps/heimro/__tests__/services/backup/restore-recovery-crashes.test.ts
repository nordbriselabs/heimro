/**
 * A restore and the starts after it (ADR-0055 §6, ADR-0046 §7 and §9): the app ends at every step, the
 * power fails, and no data the app was used with is ever deleted. The states come from the real swap
 * (`runSwap`), the real start repair (`startApp`) and the real cleanup (`runSession`), and the points
 * to end at from the steps they really take (`fake-restore-device.ts`), so a new step is covered
 * without a change here. In every start, the device itself reports a touched ZIP and each delete of
 * more than the markers and `restore-check.started` as a violation.
 */
import { describe, expect, it } from '@jest/globals';

import { classifyRestoreMarker } from '../../../services/backup/restore-marker';
import { MAX_UNFINISHED_RECOVERIES } from '../../../services/backup/restore-recovery-guard';
import { stagingMayHoldEntries } from '../../../services/backup/staging-entries';
import { prepareDataFolder, type DatabaseFiles } from '../../../services/database/data-folder';
import { databaseLayout } from '../../../services/database/paths';
import { guardRecord } from '../../../test-support/fake-guard-file';
import {
  ADDED_ENTRY,
  ADDED_ENTRY_SIZE,
  createDeviceState,
  DEVICE_BUILD,
  DEVICE_NOW,
  endProcess,
  expectedData,
  filesOf,
  foldersIn,
  has,
  losePower,
  markerText,
  openedIn,
  pathOf,
  reloadRuntime,
  runSession,
  runSwap,
  stageRestore,
  startApp,
  writeMarker,
  type AppStart,
  type AppStartOutcome,
  type DeviceState,
  type DeviceStep,
  type EndsAt,
  type FileChange,
  type SwapRunOutcome,
  type SwapStart,
} from '../../../test-support/fake-restore-device';
import {
  CHECK_STARTED,
  CREATED_AT,
  DATA,
  dataSetAt,
  DISCARD,
  doc,
  DOCUMENT,
  ENTRY_IDS,
  FAILED,
  MARKER,
  markerFor,
  PENDING,
  PENDING_ZIP_SIZE,
  PREVIOUS,
  real,
  ROLLBACK,
  SAFETY,
  SAFETY_ZIP_SIZE,
  setNumber,
  setUpRestore,
  sizeOf,
  STAGING,
  startUpRow,
  type Setup,
} from '../../../test-support/fake-restore-swap';

const { old: OLD, restored: RESTORED } = ENTRY_IDS;

const VALID = markerText(markerFor('zip'));
const PARTIAL = `${MARKER}.partial`;
const PENDING_PARTIAL = `${PENDING}.partial`;

/** The device after R9, right before the swap: old data, staged data and the marker. */
const beforeSwap = (setup: Setup = {}): DeviceState =>
  createDeviceState(
    (files) => void setUpRestore(files, setup),
    markerText(markerFor(setup.safety ?? 'zip')),
  );

const swapFrom = (setup: Setup, start?: SwapStart): Promise<SwapRunOutcome> =>
  runSwap(beforeSwap(setup), markerFor(setup.safety ?? 'zip'), start);

const endsWhen =
  (matches: (step: DeviceStep) => boolean, when: 'before' | 'after' = 'before'): EndsAt =>
  (step) =>
    matches(step) ? when : null;
const endsAtIndex = (index: number, when: 'before' | 'after'): EndsAt =>
  endsWhen((step) => step.index === index, when);
const endsAfter = (name: string): EndsAt => endsWhen((step) => step.name === name, 'after');

/** The app ended between R11's renames: no number yet, so the next start undoes the restore. */
async function betweenRenames(): Promise<DeviceState> {
  const { after } = await swapFrom({}, { endsAt: endsAfter('rename data data.previous') });
  return endProcess(after);
}

/** The app ended right after the number was written and synced: the next start goes forward. */
async function afterNumber(): Promise<DeviceState> {
  const { after } = await swapFrom({}, { endsAt: endsAfter('sync number') });
  return endProcess(after);
}

const textOf = (state: DeviceState, path: string) => filesOf(state).fileStat.textAt(real(path));
const sizeAt = (state: DeviceState, path: string) => sizeOf(filesOf(state).fileStat, path);
const namesOf = (steps: readonly DeviceStep[]): string[] => steps.map(({ name }) => name);
const isGuardStep = ({ name }: DeviceStep): boolean => name.startsWith('guard ');

const BACKUPS = doc('backups');

/** The ZIPs in `backups/safety/` with name, size and entry. */
const zipsIn = (state: DeviceState) =>
  state.files.filter(([path]) => path.startsWith(real(`${BACKUPS}/safety/`)));

/** How many folders hold `entry`, whatever the folder is called now. */
function copiesOf(state: DeviceState, entry = ADDED_ENTRY): number {
  const inFolder = entry.slice(DATA.length);
  return state.files.filter(([path]) => path.endsWith(inFolder)).length;
}

/** Every selection of `items` but the empty one: lost changes, singly and together. */
function selectionsOf<T>(items: readonly T[]): T[][] {
  return items
    .reduce<T[][]>((sets, item) => [...sets, ...sets.map((set) => [...set, item])], [[]])
    .slice(1);
}

/**
 * Case E of ADR-0055: nothing says that a restore was interrupted, so the start is a normal one.
 * `data/` stays what it is, and the cleanup sets `restore-staging/` aside.
 */
const isUnmarkedStaging = (state: DeviceState): boolean =>
  has(state, STAGING) && startUpRow(filesOf(state).fileStat) === 'normal';

/** The data folder that holds `entry`, by its entry, whatever its name is now. */
function holderOf(state: DeviceState, entry: string): string | undefined {
  const inFolder = entry.slice(DATA.length);
  const path = state.files.find(([name]) => name.endsWith(inFolder))?.[0];
  if (path === undefined) return undefined;
  return filesOf(state).fileStat.tagAt(path.slice(0, -inFolder.length)).id;
}

/** What the start asks for the text of its notice about `restore-staging/`. */
function mayHoldEntries(state: DeviceState): Promise<boolean> {
  const { fileStat, readHeader } = filesOf(state);
  return stagingMayHoldEntries({
    documentDirectory: DOCUMENT,
    list: () => [],
    exists: (path) => fileStat.lstat(path) !== null,
    size: (path) => sizeOf(fileStat, path) ?? 0,
    readHeader,
  });
}

/**
 * Whether the real check before the open lets this state through: only `data/`, what may be next to it,
 * and the markers in `toleratedMarkers`.
 */
function mayOpen(state: DeviceState, toleratedMarkers?: readonly string[]): boolean {
  const { fileStat } = filesOf(state);
  const changesNothing = (): never => {
    throw new Error('the check changed something');
  };
  const files: DatabaseFiles = {
    documentDirectory: DOCUMENT,
    kind: (path) => {
      const type = fileStat.lstat(path)?.type ?? 'missing';
      if (type === 'symlink' || type === 'other') throw new Error('unexpected entry');
      return type;
    },
    list: (path) =>
      state.files
        .map(([entry]) => entry)
        .filter((entry) => entry.startsWith(`${real(path)}/`))
        .map((entry) => entry.slice(real(path).length + 1))
        .filter((name) => !name.includes('/')),
    size: (path) => sizeOf(fileStat, path) ?? 0,
    exists: (path) => fileStat.lstat(path) !== null,
    createDirectory: changesNothing,
    rename: changesNothing,
    remove: changesNothing,
  };
  return prepareDataFolder(files, databaseLayout(DOCUMENT), toleratedMarkers) === 'ready';
}

/** A start kept every data folder and every ZIP, and did nothing that is forbidden. */
function expectKept(before: DeviceState, outcome: AppStartOutcome): void {
  expect(outcome.violations).toEqual([]);
  expect(foldersIn(outcome.after).sort()).toEqual(foldersIn(before).sort());
  expect(zipsIn(outcome.after)).toEqual(zipsIn(before));
}

/**
 * One more start with "Erneut versuchen", and the cleanup, which only an open app runs. Every data
 * folder is still there afterwards, whatever its name (ADR-0055 §4).
 */
async function nextStart(state: DeviceState): Promise<AppStartOutcome & { cleaned: DeviceState }> {
  const outcome = await startApp(state, { retries: true });
  expectKept(state, outcome);
  const { started, after } = outcome;
  const cleaned =
    started?.status.kind === 'ready' ? runSession(after, { adds: null }).after : after;
  expect(foldersIn(cleaned).sort()).toEqual(foldersIn(state).sort());
  return { ...outcome, cleaned };
}

/** The app is usable, `data` is open, and nothing of a restore is left to repair. */
async function expectOpens(state: DeviceState, data: string): Promise<void> {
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
}

/** A start that touches nothing but its guard file, which it leaves as it was. */
function expectNothingTouched(outcome: AppStartOutcome, before: DeviceState): void {
  const others = outcome.steps.filter((step) => !isGuardStep(step)).map(({ name }) => name);
  expect(others.filter((name) => !['load latch', 'acquire latch'].includes(name))).toEqual([]);
  expect(outcome.after).toEqual(before);
  expect(outcome.started?.status).toMatchObject({
    kind: 'failed',
    reason: 'restore-recovery-failed',
  });
}

/** The ways a running restore can go, besides its end: each is one the app can meet. */
const swaps: readonly (readonly [string, Setup, SwapStart])[] = [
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
async function everyEndOf(setup: Setup, start: SwapStart): Promise<SwapRunOutcome[]> {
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

describe('the app ends at any step of a restore and of the starts, any number of times', () => {
  /** What a start may meet besides its end: each is one way a step can go wrong on the device. */
  const conditions: readonly AppStart[] = [
    {},
    { fails: ({ name }) => name === 'guard create' },
    { fails: ({ name }) => name === 'guard remove' },
    { fails: ({ name }) => name === 'release latch' },
  ];
  /** Steps behind the guard, which do not depend on its count. */
  const repairConditions: readonly AppStart[] = [
    { fails: ({ name }) => name === 'read restore.json' },
    ...[true, 'landed' as const].flatMap((failure): readonly AppStart[] =>
      [
        `rename data data.damaged-`,
        'rename restore-staging data',
        // Also `data.previous/` aside, next to a `data/` with the number (#430).
        'rename data.previous data',
        `rename restore-staging data.damaged-`,
        `rename data.failed data.damaged-`,
        'delete restore-check.started',
        'delete restore-rollback.json',
        'delete restore.json',
      ].map((prefix) => ({ fails: ({ name }) => name.startsWith(prefix) && failure })),
    ),
  ];

  // The search below skips each start up to its first failure, because the condition without `fails`
  // covers it. That holds only if there is such a condition for each one.
  it('has the same condition without its failure for each one', () => {
    for (const { fails: _fails, ...rest } of [...conditions, ...repairConditions]) {
      expect(conditions).toContainEqual(rest);
    }
  });

  it.each(swaps)('%s: the next start ends the restore', async (_label, setup, start) => {
    for (const end of await everyEndOf(setup, start)) {
      expect(end.violations).toEqual([]);
      for (const state of [endProcess(end.after), losePower(end.after), losePower(end.after, 0)]) {
        await expectOpens(state, expectedData(end));
      }
    }
  });

  it.each<[string, (safety: Setup['safety']) => boolean]>([
    ['a ZIP', (safety) => safety !== 'folder'],
    ['the folder fallback', (safety) => safety === 'folder'],
  ])(
    'every start goes in the same direction, and none loses anything (%s)',
    async (_label, isMeant) => {
      /** Each state seen, with the data every start from it has to end with. */
      const seen = new Map<string, readonly [DeviceState, string]>();
      const leftOpen = new Map<string, readonly [DeviceState, string]>();
      const add = (state: DeviceState, data: string, to = seen): void => {
        const key = JSON.stringify(state);
        // Two ways to the same state that had to end differently would be a contradiction.
        expect(to.get(key)?.[1] ?? data).toBe(data);
        if (!to.has(key)) to.set(key, [state, data]);
      };
      for (const [, setup, start] of swaps) {
        if (!isMeant(setup.safety)) continue;
        for (const end of await everyEndOf(setup, start)) {
          // Without the ZIPs, in which alone many ends differ: a start that looks at one is a violation.
          const files = end.after.files.filter(([path]) => !path.startsWith(real(BACKUPS)));
          const after = { ...end.after, files };
          add(endProcess(after), expectedData(end));
          add(losePower(after), expectedData(end));
        }
      }
      const failed = new Set<string>();

      // A `Map` also visits what is added while it is iterated.
      for (const [state, data] of seen.values()) {
        const isFirst = state.guard === null && !state.latchHeld;
        for (const condition of [...conditions, ...(isFirst ? repairConditions : [])]) {
          const whole = await startApp(state, { ...condition, retries: true });
          const failures = whole.steps.filter((step) => Boolean(condition.fails?.(step)));
          // Up to its first failure, a start is the same as under the condition without `fails`.
          const from = condition.fails === undefined ? 0 : failures[0]?.index;
          if (from === undefined) continue;
          for (const { name } of failures) failed.add(name);
          const outcomes = [whole];
          // Without the tap; the same start if there was nothing to tap.
          if (whole.retry !== null) outcomes.push(await startApp(state, condition));
          for (const outcome of outcomes) {
            expectKept(state, outcome);
            if (state.latchHeld && outcome.automatic !== null) {
              // The guard file may differ here: some conditions make putting it back fail.
              expectNothingTouched(outcome, { ...state, guard: outcome.after.guard });
            }
            add(endProcess(outcome.after), data);
            add(losePower(outcome.after), data);
            add(reloadRuntime(outcome), data);
            if (outcome.started?.status.kind === 'ready') {
              expect(openedIn(outcome.after)).toBe(data);
              expect(mayOpen(outcome.after, outcome.started.toleratedMarkers)).toBe(true);
              add(reloadRuntime(outcome, 'leaves-it-open'), data, leftOpen);
            }
          }
          for (const { index, changes, waits } of whole.steps.slice(from)) {
            if (!changes && !waits) continue;
            const endsAt = endsAtIndex(index, 'after');
            const ended = await startApp(state, { ...condition, retries: true, endsAt });
            expectKept(state, ended);
            add(endProcess(ended.after), data);
            add(losePower(ended.after), data);
            if (waits) add(reloadRuntime(ended), data);
          }
        }
      }

      for (const [state, data] of seen.values()) await expectOpens(state, data);
      // The gap ADR-0046 leaves: the next start does not know that the app's own connection is still
      // open. It opens a second one, and does nothing worse.
      for (const [state, data] of leftOpen.values()) {
        const { violations, after, automatic } = await startApp(state, { retries: true });
        // Once, and never if the start needs a repair and finds the latch held.
        const isStopped = state.latchHeld && automatic !== null;
        expect(violations).toEqual(isStopped ? [] : [SECOND_CONNECTION]);
        expect(openedIn(after)).toBe(data);
      }

      // The search reached what it is about: the limit, a held latch, and failing steps.
      const guards = new Set([...seen.values()].map(([{ guard }]) => guard));
      expect(guards).toContain(guardRecord(DEVICE_BUILD, MAX_UNFINISHED_RECOVERIES));
      expect(guards).toContain('');
      expect([...seen.values()].some(([{ latchHeld }]) => latchHeld)).toBe(true);
      expect(failed).toContain('delete restore.json');
      expect(leftOpen.size).toBeGreaterThan(0);
      // Thousands of starts, more time on a slow machine.
    },
    120_000,
  );

  it.each<[string, SwapStart, string, string]>([
    ['the check crashed', { endsAt: endsAfter('quick check') }, OLD, 'undone'],
    [
      'the app ended before the number was in the file',
      { endsAt: endsAfter('commit number') },
      OLD,
      'undone',
    ],
    [
      'P1 failed after the number',
      failsAt('rename data.previous data.discard'),
      RESTORED,
      'restored',
    ],
    [
      'the write of the number landed but reported an error',
      { fails: ({ name }) => name === 'sync number' && 'landed' },
      RESTORED,
      'restored',
    ],
  ])('%s: the next start ends it', async (_label, start, data, status) => {
    const { after } = await swapFrom({}, start);

    const next = await startApp(endProcess(after));

    expectKept(after, next);
    expect(next.automatic?.status).toBe(status);
    expect(openedIn(next.after)).toBe(data);
    expect(namesOf(next.steps)).not.toContain('open');
  });

  it('opens nothing itself: the one connection is that of the normal start', async () => {
    const { steps } = await startApp(await afterNumber());

    expect(namesOf(steps.filter(({ changes }) => changes))).toEqual([
      'guard create',
      'guard write',
      'acquire latch',
      `rename data.previous data.damaged-${DEVICE_NOW}`,
      'delete restore-check.started',
      'delete restore.json',
      'open normally',
      'release latch',
      'guard remove',
    ]);
  });
});

/** A swap in which the step `name` fails and changes nothing. */
function failsAt(name: string): SwapStart {
  return { fails: (step) => step.name === name };
}

/** The violation a second open of `data/home.db` is, as the fake device names it. */
const SECOND_CONNECTION = 'a second connection to home.db';

describe('a power loss undoes changes after a passed restore (ADR-0055 §6, A to F)', () => {
  /** What is left of a marker that came back: all of it, nothing, some of it. */
  const markerLengths = [null, 0, 100] as const;
  /** How many states of case E `expectInTheApp` met. */
  let caseE = 0;

  /**
   * Loses every selection of `changes` from `used`, starts again, and expects the app with `entry` in
   * the data set `data`. In case E (`isUnmarkedStaging`) the app stays with the data in `data/`; the
   * other one, with its entry, is set aside, and the notice does not say that nothing changed.
   *
   * @returns the names of the states seen (`startUpRow`).
   */
  async function expectInTheApp(
    used: DeviceState,
    changes: readonly FileChange[],
    expected: {
      readonly data: string;
      readonly entry?: string;
      /** False if `entry` is in a data set that an earlier start had set aside. Default true. */
      readonly isInTheApp?: boolean;
      readonly marker?: string;
    },
  ): Promise<Set<string>> {
    const rows = new Set<string>();
    const seen = new Set<string>();
    const markers = new Set<number>();
    for (const lost of selectionsOf(changes)) {
      const back = losePower(used, undefined, lost);
      for (const length of markerLengths) {
        const state = length === null ? back : losePower(back, length);
        const text = textOf(state, MARKER);
        if (text !== null) markers.add(text.length);
        const key = JSON.stringify(state);
        if (seen.has(key)) continue;
        seen.add(key);
        const next = await nextStart(state);
        expect(foldersIn(next.cleaned)).toContain(OLD);
        expect(sizeAt(next.cleaned, SAFETY)).toBe(sizeAt(state, SAFETY));
        rows.add(startUpRow(filesOf(state).fileStat));
        expect(next.started?.status.kind).toBe('ready');
        const entry = expected.entry ?? ADDED_ENTRY;
        const holder = holderOf(state, entry);
        const isCaseE = isUnmarkedStaging(state);
        const data = isCaseE ? openedIn(state) : expected.data;
        expect(openedIn(next.cleaned)).toBe(data);
        const isInTheApp = holder === data;
        expect([copiesOf(next.cleaned, entry), has(next.cleaned, entry)]).toEqual([1, isInTheApp]);
        expect(has(next.cleaned, STAGING)).toBe(false);
        if (isCaseE) {
          caseE += 1;
          expect(await mayHoldEntries(state)).toBe(true);
        } else if (expected.isInTheApp ?? true) {
          expect(isInTheApp).toBe(true);
        }
        // "Restored" only by the readable marker of that restore, and never "undone".
        const marker = expected.marker ?? VALID;
        const isReadable = textOf(state, MARKER) === marker;
        const silent = ['repaired', 'not-needed', undefined];
        expect(isReadable ? ['restored'] : silent).toContain(next.automatic?.status);
      }
    }
    // If a marker could come back, it did: whole, empty and cut short.
    const canReturn = changes.some((change) => change.kind === 'delete' && change.path === MARKER);
    expect(markers.size).toBe(canReturn ? 3 : 0);
    return rows;
  }

  it.each(['zip', 'folder'] as const)(
    'the new entries are in the app or, in case E, set aside, and the old data is kept (safety: %s)',
    async (safety) => {
      caseE = 0;
      const marker = markerText(markerFor(safety));
      const whole = await swapFrom({ safety });
      expect(whole.outcome?.status).toBe('restored');
      const session = runSession(endProcess(whole.after));

      const rows = await expectInTheApp(session.after, [...whole.changes, ...session.changes], {
        data: RESTORED,
        marker,
      });

      expect(rows).toEqual(
        new Set(['R11', 'R11-second', 'R12', 'finish-pass', 'normal', 'anything-else']),
      );
      expect(caseE).toBeGreaterThan(0);
    },
    60_000,
  );

  it('so they are if the app ended in the pass and the next start went forward', async () => {
    const { steps } = await swapFrom({});
    const first = namesOf(steps).indexOf('sync number');
    for (const { index } of steps.slice(first).filter(({ changes }) => changes)) {
      const ended = await swapFrom({}, { endsAt: endsAtIndex(index, 'after') });
      const forward = await startApp(endProcess(ended.after));
      expect(openedIn(forward.after)).toBe(RESTORED);
      const session = runSession(endProcess(forward.after));

      const changes = [...ended.changes, ...forward.changes, ...session.changes];
      await expectInTheApp(session.after, changes, { data: RESTORED });
    }
  }, 60_000);

  it('so they are if the power fails again after the next start', async () => {
    const LATER_ENTRY = `${DATA}/files/photo/0194f3a2-7c1e-7abc-8def-0123456789b0.jpg`;
    const whole = await swapFrom({});
    const session = runSession(endProcess(whole.after));
    const changes = [...whole.changes, ...session.changes];
    for (const lost of [changes, ...changes.map((change) => [change])]) {
      const back = losePower(session.after, undefined, lost);
      const second = await startApp(back);
      // In case E the user goes on with the old data.
      const data = isUnmarkedStaging(back) ? OLD : RESTORED;
      expect(openedIn(second.after)).toBe(data);
      const used = runSession(endProcess(second.after), { adds: LATER_ENTRY });
      for (const entry of [ADDED_ENTRY, LATER_ENTRY]) {
        const isInTheApp = data === RESTORED || entry === LATER_ENTRY;
        const changed = [...second.changes, ...used.changes];
        await expectInTheApp(used.after, changed, { data, entry, isInTheApp });
      }
    }
  }, 60_000);

  it.each<[string, number | null | undefined]>([
    ['whole', undefined],
    ['cut short', 100],
    ['gone', null],
  ])(
    'keeps the old data next to an older safety.zip if the new safety backup is %s',
    async (_label, pendingZipSize) => {
      const whole = await swapFrom({});
      const session = runSession(endProcess(whole.after));
      /** B8 of the safety backup, which the running restore did before R9. */
      const renamedZip: FileChange = {
        kind: 'rename',
        from: PENDING_PARTIAL,
        to: PENDING,
        id: ENTRY_IDS.pending,
      };
      const isInSafety = (path: string): boolean => path.includes('/backups/safety/');
      const inSafety = whole.changes.filter(
        (change) =>
          (change.kind === 'delete' && isInSafety(change.path)) ||
          (change.kind === 'rename' && isInSafety(change.from)),
      );
      expect(inSafety).toHaveLength(2);
      const found = new Set<string>();
      for (const lost of selectionsOf([renamedZip, ...inSafety, ...session.changes])) {
        const state = losePower(session.after, undefined, lost, pendingZipSize);
        for (const path of [DISCARD, PENDING, PENDING_PARTIAL]) {
          if (has(state, path)) found.add(path);
        }

        const { cleaned } = await nextStart(state);

        expect(foldersIn(cleaned)).toContain(OLD);
        expect(sizeAt(cleaned, SAFETY)).toBe(sizeAt(state, SAFETY));
        expect([openedIn(cleaned), copiesOf(cleaned)]).toEqual([RESTORED, 1]);
        // R8 of the next restore needs both names, and `data.discard/` is P1's target.
        for (const path of [DISCARD, PENDING, PENDING_PARTIAL]) {
          expect(has(cleaned, path)).toBe(false);
        }
      }
      const present = pendingZipSize === null ? [] : [PENDING, PENDING_PARTIAL];
      expect(found).toEqual(new Set([DISCARD, ...present]));
    },
  );

  describe('two restores in a row', () => {
    const SECOND = 'second restored data';
    const SECOND_CREATED_AT = CREATED_AT + 86_400_000;
    const SECOND_MARKER = markerFor('zip', SECOND_CREATED_AT);
    const SECOND_ENTRY = `${DATA}/files/photo/0194f3a2-7c1e-7abc-8def-0123456789b1.jpg`;

    const stageSecond = (state: DeviceState): DeviceState =>
      stageRestore(state, SECOND_MARKER, SECOND);

    it.each<[string, SwapStart, string]>([
      ['the first passed, and restore.json comes back', {}, MARKER],
      ['the first was rolled back, and its marker too', { checkPasses: false }, ROLLBACK],
    ])(
      '%s: the numbers decide, not the markers',
      async (_label, start, firstMarker) => {
        const first = await swapFrom({}, start);
        const between = runSession(endProcess(first.after));
        const second = await runSwap(stageSecond(between.after), SECOND_MARKER);
        expect([second.outcome?.status, second.violations]).toEqual(['restored', []]);
        const used = runSession(endProcess(second.after), { adds: SECOND_ENTRY });
        const markerBack = first.changes.filter(
          (change) => change.kind === 'delete' && change.path === firstMarker,
        );
        expect(markerBack).toHaveLength(1);

        const changes = [...markerBack, ...second.changes, ...used.changes];
        await expectInTheApp(used.after, changes, {
          data: SECOND,
          entry: SECOND_ENTRY,
          marker: markerText(SECOND_MARKER),
        });

        const both = losePower(used.after, VALID.length, changes);
        expect([MARKER, ROLLBACK].map((path) => has(both, path))).toEqual([
          true,
          firstMarker === ROLLBACK,
        ]);
        // What the user entered between the two is in the data the second one replaced.
        const { cleaned } = await nextStart(both);
        expect(copiesOf(cleaned)).toBe(1);
      },
      60_000,
    );

    it('never says undone over the second if only data.failed/ of the first comes back (#500)', async () => {
      const first = await swapFrom({}, { checkPasses: false });
      const between = runSession(endProcess(first.after));
      const second = await runSwap(stageSecond(between.after), SECOND_MARKER);
      const used = runSession(endProcess(second.after), { adds: SECOND_ENTRY });
      const isBack = (path: string) => (change: FileChange) =>
        change.kind === 'delete' && change.path === path;

      for (const paths of [[FAILED], [FAILED, ROLLBACK]]) {
        const lost = paths.flatMap((path) => first.changes.filter(isBack(path)));
        expect(lost).toHaveLength(paths.length);
        const state = losePower(used.after, undefined, lost);
        expect(paths.map((path) => has(state, path))).toEqual(paths.map(() => true));

        const next = await nextStart(state);

        expect(next.automatic?.status).toBe('repaired');
        expect([openedIn(next.cleaned), has(next.cleaned, SECOND_ENTRY)]).toEqual([SECOND, true]);
      }
    });

    it('says undone if the app ends in the rollback of the second, over the number of the first', async () => {
      const first = await swapFrom({});
      const between = runSession(endProcess(first.after));
      const second = await runSwap(stageSecond(between.after), SECOND_MARKER, {
        checkPasses: false,
        endsAt: endsAfter('rename data.previous data'),
      });
      const state = endProcess(second.after);
      expect([FAILED, ROLLBACK].map((path) => has(state, path))).toEqual([true, true]);

      const next = await nextStart(state);

      expect(next.automatic?.status).toBe('undone');
      expect([openedIn(next.cleaned), has(next.cleaned, ADDED_ENTRY)]).toEqual([RESTORED, true]);
    });

    it('undoes the second, also if the first left a number', async () => {
      const first = await swapFrom({});
      const between = runSession(endProcess(first.after));
      for (const step of ['rename data data.previous', 'rename restore-staging data', 'open']) {
        const second = await runSwap(stageSecond(between.after), SECOND_MARKER, {
          endsAt: endsAfter(step),
        });
        expect(second.violations).toEqual([]);

        const next = await nextStart(endProcess(second.after));

        expect(next.automatic?.status).toBe('undone');
        expect([openedIn(next.cleaned), has(next.cleaned, ADDED_ENTRY)]).toEqual([RESTORED, true]);
      }
    });
  });
});

describe('a restore that did not pass, then used, then the power fails', () => {
  it.each(swaps)(
    '%s: the old data with the new entry is in the app, whatever is undone',
    async (_label, setup, start) => {
      const seen = new Set<string>();
      let undone = 0;
      for (const end of await everyEndOf(setup, start)) {
        // With a number, even one that is not synced yet, the restored data wins: tested elsewhere.
        if (expectedData(end) === RESTORED) continue;
        undone += 1;
        const next = await startApp(endProcess(end.after));
        const session = runSession(endProcess(next.after));
        const changes = [...end.changes, ...next.changes, ...session.changes];
        for (const lost of selectionsOf(changes)) {
          const state = losePower(session.after, undefined, lost);
          const key = JSON.stringify(state);
          if (seen.has(key)) continue;
          seen.add(key);

          const again = await nextStart(state);

          expect(again.started?.status.kind).toBe('ready');
          expect([openedIn(again.cleaned), has(again.cleaned, ADDED_ENTRY)]).toEqual([OLD, true]);
          expect(sizeAt(again.cleaned, SAFETY)).toBe(sizeAt(state, SAFETY));
          for (const run of [again.automatic, again.retry]) {
            expect(run?.status ?? 'none').not.toBe('restored');
          }
        }
      }
      expect(undone).toBeGreaterThan(5);
    },
    120_000,
  );

  // Reviews of #414: the marker and `pending.zip` come back, `restore-staging/` does not.
  it.each(['other', 'safety-zip'] as const)(
    'keeps an older safety.zip and does not say "restored" after an undo (source: %s)',
    async (source) => {
      const undone = await swapFrom({}, { ...failsAt('rename data data.previous'), source });
      expect(undone.outcome).toEqual({ status: 'undone', check: null });
      const session = runSession(endProcess(undone.after));
      const lost = undone.changes.filter(
        (change) => change.kind === 'delete' && change.path !== STAGING,
      );
      const state = losePower(session.after, VALID.length, lost);
      const back = [MARKER, PENDING, STAGING].map((path) => has(state, path));
      expect(back).toEqual([true, true, false]);

      const next = await nextStart(state);

      expect(next.automatic?.status).toBe('repaired');
      expect(zipsIn(next.after)).toEqual(zipsIn(state));
      expect(sizeAt(next.cleaned, SAFETY)).toBe(SAFETY_ZIP_SIZE);
      expect([openedIn(next.cleaned), has(next.cleaned, ADDED_ENTRY)]).toEqual([OLD, true]);
    },
  );
});

describe('the number is not synced (ADR-0055, remaining risk 2)', () => {
  it('keeps the entry on the device, and says that it may be in the older data', async () => {
    const ended = await swapFrom({}, { endsAt: endsAfter('checkpoint number') });
    expect(ended.changes.map(({ kind }) => kind)).toEqual(['rename', 'rename', 'number']);
    const forward = await startApp(endProcess(ended.after));
    expect(forward.automatic?.status).toBe('restored');
    const session = runSession(endProcess(forward.after));

    const ends = new Set<string>();
    for (const lost of selectionsOf([...ended.changes, ...forward.changes, ...session.changes])) {
      if (!lost.some(({ kind }) => kind === 'number')) continue;
      const state = losePower(session.after, undefined, lost);
      const next = await nextStart(state);
      expect(foldersIn(next.cleaned)).toContain(OLD);
      if (isUnmarkedStaging(state)) expect(await mayHoldEntries(state)).toBe(true);
      expect(copiesOf(next.cleaned)).toBe(1);
      const isInTheApp = has(next.cleaned, ADDED_ENTRY);
      const status = next.automatic?.status ?? 'none';
      ends.add(`${status}, ${isInTheApp ? 'in the app' : 'aside'}`);
      if (status === 'undone') {
        expect(isInTheApp).toBe(false);
        expect(next.automatic).toMatchObject({ entriesAside: true });
      }
    }
    expect(ends).toEqual(
      new Set([
        'none, in the app',
        // Case E, without and with `restore-check.started`.
        'none, aside',
        'not-needed, aside',
        'not-needed, in the app',
        'repaired, in the app',
        'undone, aside',
        // Both old folder names are gone, and the staging has no number: nothing to open, and
        // nothing touched (ADR-0055, remaining risk 7).
        'failed, aside',
      ]),
    );
  });
});

// Review of #417: the start gives `data/` back first, and the next one takes what is left for normal.
describe('a repair without a marker that does not get to restore-staging/', () => {
  const STAGED_ENTRY = `${STAGING}${ADDED_ENTRY.slice(DATA.length)}`;

  /**
   * `folder` with the old data, a staging with an entry of the user, and, if `data` is given, a `data/`
   * with that number or none.
   */
  const withoutMarker = (
    folder: string,
    number: number | null,
    data?: { readonly number: number | null },
  ): DeviceState =>
    createDeviceState((files) => {
      setUpRestore(files);
      const { fileStat } = files;
      fileStat.remove(real(MARKER));
      fileStat.move(real(DATA), real(folder));
      fileStat.addFile(real(STAGED_ENTRY), ADDED_ENTRY_SIZE);
      fileStat.setTag(real(STAGING), { id: RESTORED, used: true });
      setNumber(fileStat, STAGING, number);
      if (data === undefined) return;
      fileStat.addFile(real(`${DATA}/home.db`), 4096);
      fileStat.setTag(real(DATA), { id: OTHER, used: true });
      setNumber(fileStat, DATA, data.number);
    }, '');
  const OTHER = 'other data';

  const isStagingAside = ({ name }: DeviceStep): boolean =>
    name.startsWith('rename restore-staging data.damaged-');

  describe.each([
    ['data.previous', PREVIOUS],
    ['data.discard', DISCARD],
  ])('with %s/', (name, folder) => {
    it.each<[string, AppStart]>([
      ['the app ends after data/ is back', { endsAt: endsAfter(`rename ${name} data`) }],
      ['the staging cannot be set aside', { fails: isStagingAside }],
    ])('%s: the next start and its cleanup keep the staging', async (_label, start) => {
      const state = withoutMarker(folder, null);
      const first = await startApp(state, start);
      expectKept(state, first);
      expect([has(first.after, DATA), has(first.after, STAGING)]).toEqual([true, true]);

      const next = await nextStart(endProcess(first.after));

      expect(next.automatic).toBeNull();
      expect(openedIn(next.cleaned)).toBe(OLD);
      expect(foldersIn(next.cleaned).sort()).toEqual([OLD, RESTORED].sort());
      expect([copiesOf(next.cleaned), has(next.cleaned, STAGING)]).toEqual([1, false]);
    });
  });

  // ADR-0056, case 3d. The staging may have a number, and then it has to win.
  describe.each<[string, (number: number | null) => DeviceState, string]>([
    ['data.previous/', (number) => withoutMarker(PREVIOUS, number), OLD],
    ['data.discard/', (number) => withoutMarker(DISCARD, number), OLD],
    [
      'data.previous/ and data/ without a number',
      (number) => withoutMarker(PREVIOUS, number, { number: null }),
      OLD,
    ],
    [
      'data.previous/ and data/ with a number',
      (number) => withoutMarker(PREVIOUS, number, { number: CREATED_AT - 1 }),
      OTHER,
    ],
  ])('and cannot read its header, next to %s (#441)', (_label, deviceWith, otherData) => {
    const isStagingRead = ({ name }: DeviceStep): boolean =>
      name === 'read header restore-staging/home.db';
    const isStuck = (step: DeviceStep): boolean => isStagingRead(step) || isStagingAside(step);
    const statusOf = ({ started }: AppStartOutcome) => started?.status;
    const CLOSED = { kind: 'failed', reason: 'restore-recovery-failed' };
    // Data with a number may be restored data itself, so nobody says "undone" over it (#500).
    const TOLD =
      otherData === OTHER ? { status: 'entries-aside' } : { status: 'undone', entriesAside: true };

    /** The device after three starts, each with "Erneut versuchen", that all ended closed. */
    async function closedThreeTimes(state: DeviceState): Promise<DeviceState> {
      let device = state;
      for (let count = 0; count < 3; count += 1) {
        const start = await startApp(device, { fails: isStuck, retries: true });
        expect(start.violations).toEqual([]);
        expect(start.automatic).toMatchObject({ status: 'failed', failure: 'read-number' });
        expect(start.retry).toMatchObject({ status: 'failed', failure: 'staging-aside' });
        expect(statusOf(start)).toMatchObject(CLOSED);
        expect([start.changes, start.after.files]).toEqual([[], state.files]);
        device = endProcess(start.after);
      }
      return device;
    }

    it('stays closed at every start and moves nothing while the staging is stuck', async () => {
      await closedThreeTimes(deviceWith(CREATED_AT));
      const withMarker = filesOf(deviceWith(CREATED_AT));
      withMarker.fileStat.addTextFile(real(MARKER), VALID);
      await closedThreeTimes({
        ...deviceWith(CREATED_AT),
        files: withMarker.fileStat.snapshot(),
      });
    });

    it.each([
      ['with a number wins with its entries', CREATED_AT],
      ['without one lets the other data open', null],
    ])('once the header can be read, a staging %s', async (_result, number) => {
      const state = await closedThreeTimes(deviceWith(number));

      const next = await nextStart(state);

      expect(statusOf(next)?.kind).toBe('ready');
      expect(openedIn(next.cleaned)).toBe(number === null ? otherData : RESTORED);
      expect(has(next.cleaned, ADDED_ENTRY)).toBe(number !== null);
      expect(copiesOf(next.cleaned)).toBe(1);
    });

    it('once the staging can be renamed, sets it aside whole and says so', async () => {
      const state = await closedThreeTimes(deviceWith(CREATED_AT));

      const next = await startApp(state, { fails: isStagingRead, retries: true });

      expectKept(state, next);
      expect(next.retry).toMatchObject(TOLD);
      expect([statusOf(next)?.kind, openedIn(next.after)]).toEqual(['ready', otherData]);
      const folder = pathOf(next.after.files, RESTORED) ?? '';
      expect(folder.slice(real(doc('')).length)).toMatch(/^data\.damaged-[0-9]+$/);
      const entry = folder + ADDED_ENTRY.slice(DATA.length);
      expect(filesOf(next.after).fileStat.lstat(entry)?.type).toBe('file');
      // It is told once.
      expect((await nextStart(endProcess(next.after))).automatic).toBeNull();
    });

    it('keeps both data sets and is not silent, wherever it ends and whatever is undone', async () => {
      const state = deviceWith(CREATED_AT);
      const whole = await startApp(state, { fails: isStagingRead, retries: true });
      const steps = whole.steps.filter(
        ({ index, changes }) => changes && index >= whole.automaticSteps,
      );
      const ends: AppStart[] = steps.flatMap(({ index }): AppStart[] => [
        { endsAt: endsAtIndex(index, 'before'), fails: isStagingRead },
        { endsAt: endsAtIndex(index, 'after'), fails: isStagingRead },
        { fails: (step) => isStagingRead(step) || step.index === index },
        { fails: (step) => isStagingRead(step) || (step.index === index && 'landed') },
      ]);
      let told = 0;
      for (const end of [{ fails: isStagingRead }, ...ends]) {
        const first = await startApp(state, { ...end, retries: true });
        expectKept(state, first);
        for (const lost of [[], ...selectionsOf(first.changes)]) {
          const device = losePower(first.after, undefined, lost);
          const isInPlace = openedIn(device) === otherData && !has(device, PREVIOUS);

          const next = await startApp(device, { fails: isStagingRead, retries: true });

          expectKept(device, next);
          expect(foldersIn(next.after).sort()).toEqual(foldersIn(state).sort());
          expect([statusOf(next)?.kind, openedIn(next.after)]).toEqual(['ready', otherData]);
          if (lost.length > 0 || has(device, STAGING) || isInPlace) continue;
          expect(next.automatic).toMatchObject(TOLD);
          told += 1;
        }
      }
      // The app ended or a step failed after the staging was aside.
      expect(told).toBeGreaterThan(2);
    });

    // The limit in ADR-0056, like case E of ADR-0055: nothing is left that asks for a repair.
    it('opens the other data if a power loss undoes only the setting aside, and says so', async () => {
      const first = await startApp(deviceWith(CREATED_AT), { fails: isStagingRead, retries: true });
      const ofStaging = first.changes.filter(
        (change) => change.kind === 'rename' && change.id === RESTORED,
      );
      const device = losePower(first.after, undefined, ofStaging);
      expect(isUnmarkedStaging(device)).toBe(true);
      expect(await mayHoldEntries(device)).toBe(true);

      const next = await nextStart(device);

      expect(next.automatic).toBeNull();
      expect([openedIn(next.cleaned), copiesOf(next.cleaned)]).toEqual([otherData, 1]);
      expect(has(next.cleaned, STAGING)).toBe(false);
    });
  });
});

describe('a folder that can never be renamed or deleted (#407)', () => {
  /** Nothing moves `folder` or deletes it, at any start. */
  const neverMoves =
    (folder: string) =>
    ({ name }: DeviceStep): boolean =>
      name.startsWith(`rename ${folder} `) || name === `delete ${folder}`;

  it.each<[string, string, SwapStart]>([
    ['restore-staging/', 'restore-staging', {}],
    ['data.failed/ after a failed check', 'data.failed', { checkPasses: false }],
  ])(
    '%s: wherever the restore ends, every start opens the old data with its new entries',
    async (_label, folder, start) => {
      const fails = neverMoves(folder);
      const ends = await everyEndOf({}, { ...start, fails });
      let stayed = 0;
      for (const end of ends) {
        // What is meant here is a restore without a number; with one, the restored data wins.
        if (expectedData(end) === RESTORED) continue;
        let state = endProcess(end.after);
        const told: string[] = [];
        for (let count = 0; count < 3; count += 1) {
          const next = await startApp(state, { fails });
          expectKept(state, next);
          expect(next.started?.status.kind).toBe('ready');
          expect([openedIn(next.after), mayOpen(next.after)]).toEqual([OLD, true]);
          expect(next.after.guard).toBeNull();
          if (next.automatic?.status === 'undone') told.push('undone');
          const { fileStat } = filesOf(next.after);
          fileStat.addFile(real(ADDED_ENTRY), ADDED_ENTRY_SIZE);
          state = endProcess({ ...next.after, files: fileStat.snapshot() });
          expect(has(state, ADDED_ENTRY)).toBe(true);
        }
        expect(told.length).toBeLessThanOrEqual(1);
        const isThere = has(state, doc(folder));
        if (isThere) stayed += 1;

        // Once the fault is gone, the rest is set aside like any other. The repair does that for
        // `data.failed/` and tells "undone" once more; `restore-staging/` is left to the cleanup.
        const later = await nextStart(state);
        const isRepaired = isThere && folder === 'data.failed';
        expect(later.automatic?.status).toBe(isRepaired ? 'undone' : undefined);
        const { cleaned } = later;
        expect(has(cleaned, doc(folder))).toBe(false);
        expect([openedIn(cleaned), has(cleaned, ADDED_ENTRY)]).toEqual([OLD, true]);
        // That was the last time.
        expect((await nextStart(endProcess(cleaned))).automatic).toBeNull();
      }
      expect(stayed).toBeGreaterThan(0);
    },
    60_000,
  );

  it('restore-staging/ with a number: no start opens the old data', async () => {
    // Case C of ADR-0055: a power loss undid the renames of a restore that had passed.
    const passed = await afterNumber();
    const { fileStat } = filesOf(passed);
    fileStat.move(real(DATA), real(STAGING));
    let state: DeviceState = { ...passed, files: fileStat.snapshot() };
    for (let count = 0; count < 3; count += 1) {
      const next = await startApp(state, { fails: neverMoves('restore-staging'), retries: true });
      expectKept(state, next);
      expect(next.started?.status).toMatchObject({ reason: 'restore-recovery-failed' });
      expect([has(next.after, DATA), has(next.after, STAGING)]).toEqual([false, true]);
      state = endProcess(next.after);
    }
    await expectOpens(state, RESTORED);
  });
});

type Fault = readonly [label: string, stuck: readonly string[]];

/** What nothing can remove, by its path, at any start. A stuck `data.previous/` cannot move at all. */
const FAULTS: readonly Fault[] = [
  ['a marker', [ROLLBACK, MARKER]],
  ['data.previous/', [PREVIOUS]],
  ['data.previous/ and a marker', [PREVIOUS, ROLLBACK, MARKER]],
];

describe.each(FAULTS)('%s that can never be removed (#430)', (_fault, stuck) => {
  const nameIn = (path: string): string => path.slice(doc('').length);
  const neverRemoved = ({ name }: DeviceStep): boolean =>
    stuck.some(
      (path) => name === `delete ${nameIn(path)}` || name.startsWith(`rename ${nameIn(path)} data`),
    );
  const entryOf = (start: number): string => `${DATA}/files/photo/added-at-start-${start}.jpg`;
  const restsIn = (state: DeviceState): string[] =>
    stuck.filter((path) => has(state, path)).map(nameIn);
  /** The old data has to open, but cannot get to `data/`. */
  const isClosed = (state: DeviceState, data: string): boolean =>
    data === OLD && restsIn(state).includes(nameIn(PREVIOUS));

  /** Every end of every restore with the fault, once per state, with the data that has to open. */
  async function everyEndWithARest(closed = false): Promise<(readonly [SwapRunOutcome, string])[]> {
    const ends = new Map<string, readonly [SwapRunOutcome, string]>();
    for (const [, setup, start] of swaps) {
      const fails = (step: DeviceStep) => neverRemoved(step) || (start.fails?.(step) ?? false);
      for (const end of await everyEndOf(setup, { ...start, fails })) {
        // The explorer also makes such a step land; without a rest this is another test's case.
        if (restsIn(end.after).length === 0) continue;
        const data = expectedData(end);
        if (isClosed(end.after, data) !== closed) continue;
        ends.set(JSON.stringify(end.after.files), [end, data]);
      }
    }
    return [...ends.values()];
  }

  /** One start with the fault, a new entry and the cleanup. The rest is there before and after. */
  async function useOnce(state: DeviceState, data: string, entry: string) {
    const start = await startApp(state, { fails: neverRemoved });
    expectKept(state, start);
    expect([start.started?.status.kind, openedIn(start.after)]).toEqual(['ready', data]);
    const toleratedMarkers = start.started?.toleratedMarkers;
    expect(toleratedMarkers ?? []).toEqual(restsIn(state));
    // Only with what this start was told: without it, the rest still keeps everything closed.
    expect(mayOpen(start.after, toleratedMarkers)).toBe(true);
    expect(mayOpen(start.after)).toBe(restsIn(state).length === 0);
    const session = runSession(start.after, { adds: entry, toleratedMarkers });
    expect(restsIn(session.after)).toEqual(restsIn(state));
    expect(foldersIn(session.after).sort()).toEqual(foldersIn(state).sort());
    expect(zipsIn(session.after)).toHaveLength(zipsIn(state).length);
    const changes = [...start.changes, ...session.changes];
    return { start, state: endProcess(session.after), changes };
  }

  it('wherever the restore ends, every start opens the same data with its new entries', async () => {
    const news = new Set<string>();
    const opened = new Set<string>();
    for (const [end, data] of await everyEndWithARest()) {
      let state = endProcess(end.after);
      const told: string[] = [];
      for (let count = 0; count < 4; count += 1) {
        const used = await useOnce(state, data, entryOf(count));
        const status = used.start.automatic?.status ?? 'none';
        if (status !== 'repaired') told.push(status);
        expect(restsIn(used.state)).toEqual(restsIn(end.after));
        state = used.state;
        for (let earlier = 0; earlier <= count; earlier += 1) {
          const entry = entryOf(earlier);
          expect([copiesOf(state, entry), has(state, entry)]).toEqual([1, true]);
        }
      }
      expect(told.length).toBeLessThanOrEqual(1);
      for (const status of told) {
        expect(status).toBe(data === RESTORED ? 'restored' : 'undone');
        news.add(status);
      }
      opened.add(data);

      // Once the fault is gone, so is the rest, and nothing else changes.
      await expectOpens(state, data);
    }
    // Next to a stuck `data.previous/`, only data with a number opens.
    const isOldPossible = stuck.includes(MARKER);
    expect(opened).toEqual(new Set(isOldPossible ? [OLD, RESTORED] : [RESTORED]));
    expect(news).toEqual(new Set(isOldPossible ? ['restored', 'undone'] : ['restored']));
  }, 120_000);

  it('without a number the old data still wins: the app stays closed, and nothing is lost', async () => {
    const ends = await everyEndWithARest(true);
    expect(ends.length > 0).toBe(stuck.includes(PREVIOUS));
    for (const [end, data] of ends) {
      let state = endProcess(end.after);
      for (let count = 0; count < 3; count += 1) {
        const next = await startApp(state, { fails: neverRemoved, retries: true });
        expectKept(state, next);
        expect(next.started?.status).toMatchObject({ reason: 'restore-recovery-failed' });
        expect(next.started?.toleratedMarkers).toBeUndefined();
        expect(restsIn(next.after)).toEqual(restsIn(state));
        state = endProcess(next.after);
      }
      await expectOpens(state, data);
    }
  }, 120_000);

  it('the app ends at any step of such a start: the next one opens the same data', async () => {
    for (const [end, data] of await everyEndWithARest()) {
      const state = endProcess(end.after);
      const { steps } = await startApp(state, { fails: neverRemoved });
      for (const { index, changes, waits } of steps) {
        if (!changes && !waits) continue;
        const endsAt = endsAtIndex(index, 'after');
        const ended = await startApp(state, { fails: neverRemoved, endsAt });
        expectKept(state, ended);
        await useOnce(endProcess(ended.after), data, entryOf(0));
      }
    }
  }, 120_000);

  it('a power loss undoes any changes after two starts: the entries stay in the app', async () => {
    const seen = new Set<string>();
    for (const [end, data] of await everyEndWithARest()) {
      const first = await useOnce(endProcess(end.after), data, entryOf(1));
      const second = await useOnce(first.state, data, entryOf(2));
      // Without a lost number, which is remaining risk 2 of ADR-0055.
      const changes = [...end.changes, ...first.changes, ...second.changes].filter(
        ({ kind }) => kind !== 'number',
      );
      for (const lost of selectionsOf(changes)) {
        const state = losePower(second.state, undefined, lost);
        const key = JSON.stringify(state);
        if (seen.has(key)) continue;
        seen.add(key);
        if (data === RESTORED && isUnmarkedStaging(state)) {
          // Case E of ADR-0055: both renames of the swap are gone, and so is every sign of it.
          const { cleaned } = await nextStart(state);
          for (const entry of [entryOf(1), entryOf(2)]) expect(copiesOf(cleaned, entry)).toBe(1);
          continue;
        }
        if (isClosed(state, data)) {
          // The rename that gave the old data back is gone, and now the folder is stuck, as without a
          // number before. The entries are in it, and in the app once it can be moved.
          const closed = await startApp(state, { fails: neverRemoved, retries: true });
          expectKept(state, closed);
          expect(closed.started?.status.kind).toBe('failed');
          const { cleaned } = await nextStart(endProcess(closed.after));
          expect(openedIn(cleaned)).toBe(data);
          for (const entry of [entryOf(1), entryOf(2)]) expect(has(cleaned, entry)).toBe(true);
          continue;
        }

        const next = await useOnce(state, data, entryOf(3));

        for (const entry of [entryOf(1), entryOf(2), entryOf(3)]) {
          expect([copiesOf(next.state, entry), has(next.state, entry)]).toEqual([1, true]);
        }
      }
    }
    expect(seen.size).toBeGreaterThan(50);
  }, 120_000);
});

describe('data.previous/ that was stuck, and a header that cannot be read later (#430)', () => {
  it('"Erneut versuchen" sets data/ with the new entries never aside', async () => {
    const isStuck = ({ name }: DeviceStep): boolean => name.startsWith('rename data.previous ');
    const opened = await startApp(await afterNumber(), { fails: isStuck });
    const toleratedMarkers = opened.started?.toleratedMarkers;
    expect(toleratedMarkers).toEqual(['data.previous']);
    const { after } = runSession(opened.after, { toleratedMarkers });
    const state = endProcess(after);

    // Whether the folder is still stuck or could be moved now makes no difference.
    for (const stillStuck of [true, false]) {
      const unreadable = await startApp(state, {
        retries: true,
        fails: (step) => step.name === 'read header data/home.db' || (stillStuck && isStuck(step)),
      });
      expectKept(state, unreadable);
      expect(unreadable.automatic).toMatchObject({ status: 'failed', failure: 'read-number' });
      expect(unreadable.retry).toMatchObject({ status: 'failed', failure: 'read-number' });
      expect(unreadable.after.files).toEqual(state.files);

      const next = await startApp(endProcess(unreadable.after), {
        fails: (step) => stillStuck && isStuck(step),
      });
      expect([openedIn(next.after), has(next.after, ADDED_ENTRY)]).toEqual([RESTORED, true]);
    }
  });
});

describe('restore-staging/ of a running restore', () => {
  it('is gone once the run has taken itself back, so no attempt leaves a folder behind', async () => {
    let state = beforeSwap();
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const undone = await runSwap(state, markerFor('zip'), failsAt('rename data data.previous'));
      expect(undone.outcome?.status).toBe('undone');

      const session = runSession(endProcess(undone.after), { adds: null });

      expect(session.changes).toEqual([]);
      expect(foldersIn(session.after)).toEqual([OLD]);
      // The next attempt stages the same backup again.
      const { fileStat } = filesOf(session.after);
      const staged = beforeSwap().files.filter(([path]) =>
        [STAGING, MARKER, PENDING].some((own) => path.startsWith(real(own))),
      );
      fileStat.restore([...fileStat.snapshot(), ...staged]);
      state = { ...session.after, files: fileStat.snapshot() };
    }
  });
});

describe('the ZIPs of a restore', () => {
  it.each([
    'rename backups/safety/safety.zip backups/safety/kept-1798761600000.zip',
    'rename backups/safety/pending.zip backups/safety/safety.zip',
  ])('are both still there after P2 failed at "%s"', async (step) => {
    const failed = await swapFrom({}, { ...failsAt(step), source: 'safety-zip' });
    expect(failed.outcome).toMatchObject({ status: 'restart-required', step: 'P2' });

    const { cleaned } = await nextStart(endProcess(failed.after));

    const ids = zipsIn(cleaned).map(([, entry]) => ('tag' in entry ? entry.tag?.id : undefined));
    expect(ids).toEqual(expect.arrayContaining([ENTRY_IDS.safety, ENTRY_IDS.pending]));
    expect(openedIn(cleaned)).toBe(RESTORED);
  });

  // Security review of #416: with the folder fallback, `pending.zip` is of an earlier restore.
  it('are not touched by a start if R0 had kept a pending.zip and that rename is lost', async () => {
    const leftover = 'pending.zip of an earlier restore';
    const before = createDeviceState((files) => {
      setUpRestore(files, { safety: 'folder' });
      files.fileStat.remove(real(MARKER));
      files.fileStat.remove(real(STAGING));
      files.fileStat.addFile(real(PENDING), PENDING_ZIP_SIZE);
      files.fileStat.setTag(real(PENDING), { id: leftover });
    }, '');
    const cleanup = runSession(before, { adds: null });
    expect(cleanup.changes).toMatchObject([{ kind: 'rename', from: PENDING, id: leftover }]);
    const { fileStat } = filesOf(cleanup.after);
    const staged = beforeSwap({ safety: 'folder' }).files.filter(
      ([path]) => path.startsWith(real(STAGING)) || path === real(MARKER),
    );
    fileStat.restore([...fileStat.snapshot(), ...staged]);
    const ready = { ...cleanup.after, files: fileStat.snapshot() };

    const marker = markerFor('folder');
    const { steps } = await runSwap(ready, marker);
    for (const { index } of steps.filter(({ changes }) => changes)) {
      const ended = await runSwap(ready, marker, { endsAt: endsAtIndex(index, 'after') });
      expect(ended.violations).toEqual([]);
      const state = losePower(ended.after, undefined, cleanup.changes);
      expect(sizeAt(state, PENDING)).toBe(PENDING_ZIP_SIZE);

      const next = await nextStart(state);

      expect(next.started?.status.kind).toBe('ready');
      expect(zipsIn(next.after)).toEqual(zipsIn(state));
      const kept = zipsIn(next.cleaned).filter(([, entry]) => entry.type === 'file');
      expect(kept).toHaveLength(2);
    }
  });
});

describe('a backup with a number in its header next to an old marker', () => {
  it('never becomes data/: R2 creates no home.db for it, so the start finds none', async () => {
    // `restore-staging.test.ts` shows that R2 refuses it with nothing but the empty folder made.
    const state = createDeviceState((files) => {
      setUpRestore(files);
      files.fileStat.remove(real(STAGING));
      files.fileStat.addDirectory(real(STAGING));
      files.fileStat.setTag(real(STAGING), { id: 'refused backup' });
    }, VALID);

    const next = await nextStart(state);

    expect(openedIn(next.cleaned)).toBe(OLD);
    expect(next.automatic?.status).toBe('undone');
  });

  it('is not needed for that: without a number, no marker makes it data/', async () => {
    for (const marker of [VALID, '', 'no JSON']) {
      const next = await nextStart(createDeviceState((files) => void setUpRestore(files), marker));

      expect(openedIn(next.cleaned)).toBe(OLD);
    }
  });
});

describe('a header that cannot be read (ADR-0055 §3)', () => {
  const HEADER = 'read header data/home.db';

  it('the automatic run touches nothing; the retry goes forward once the fault has passed', async () => {
    const state = await afterNumber();
    let reads = 0;
    const outcome = await startApp(state, {
      retries: true,
      fails: ({ name }) => name === HEADER && (reads += 1) === 1,
    });

    expect(outcome.automatic).toMatchObject({ status: 'failed', failure: 'read-number' });
    const automatic = await startApp(state, { fails: ({ name }) => name === HEADER });
    expect(automatic.after.files).toEqual(state.files);
    expect(outcome.retry?.status).toBe('restored');
    expect(openedIn(outcome.after)).toBe(RESTORED);
  });

  it('the retry touches nothing either while the fault stays next to data.previous/', async () => {
    const state = await afterNumber();

    const outcome = await startApp(state, {
      retries: true,
      fails: ({ name }) => name === HEADER,
    });

    expect(outcome.retry).toMatchObject({ status: 'failed', failure: 'read-number' });
    expect(outcome.after.files).toEqual(state.files);
    await expectOpens(outcome.after, RESTORED);
  });

  it('the retry counts that of the staging as no number if the fault stays', async () => {
    const state = await betweenRenames();

    const outcome = await startApp(state, {
      retries: true,
      fails: ({ name }) => name === 'read header restore-staging/home.db',
    });

    expectKept(state, outcome);
    expect(outcome.automatic).toMatchObject({ status: 'failed', failure: 'read-number' });
    expect(outcome.retry?.status).toBe('undone');
    expect([openedIn(outcome.after), outcome.started?.status.kind]).toEqual([OLD, 'ready']);
  });
});

describe('a result whose run failed', () => {
  it.each<[string, () => Promise<DeviceState>, string]>([
    ['undone', betweenRenames, 'undone'],
    ['restored', afterNumber, 'restored'],
  ])('is told by the retry that finishes it: %s', async (_label, arrange, status) => {
    let isUnclear = false;
    let hasFailed = false;
    const outcome = await startApp(await arrange(), {
      retries: true,
      // After the delete, one look at `data/` fails, so nobody knows whether the marker may stay.
      fails: ({ name }) => {
        if (name === 'delete restore.json' && !hasFailed) {
          isUnclear = true;
          hasFailed = true;
          return 'landed';
        }
        if (!isUnclear || name !== 'lstat data') return false;
        isUnclear = false;
        return true;
      },
    });

    expect(outcome.automatic).toMatchObject({ status: 'failed', failure: 'delete-marker' });
    expect(outcome.retry?.status).toBe(status);
  });
});

describe('the app crashes at the same call at every start', () => {
  /** Starts the app until a start does not crash; returns the crashes and that last start. */
  async function crashUntilItEnds(root: DeviceState, start: AppStart) {
    let state = root;
    for (let crashes = 0; crashes <= MAX_UNFINISHED_RECOVERIES; crashes += 1) {
      const outcome = await startApp(state, start);
      expectKept(state, outcome);
      if (!outcome.ended) return { crashes, last: outcome, before: state };
      state = endProcess(outcome.after);
    }
    throw new Error('the crashes do not end');
  }

  /**
   * Every call a repair from `root` makes behind its guard file, by name. Without the normal open
   * of the database: the repair is over by then, and that call has no guard at any start.
   */
  async function callsBehindGuard(root: DeviceState): Promise<readonly string[]> {
    const names = namesOf((await startApp(root)).steps);
    const first = names.indexOf('load latch');
    expect(first).toBeGreaterThan(0);
    return [...new Set(names.slice(first))].filter((name) => name !== 'open normally');
  }

  it.each<[string, () => Promise<DeviceState>, string]>([
    ['a restore that has passed', afterNumber, RESTORED],
    ['a restore that is undone', betweenRenames, OLD],
  ])('at most three times, then the message: %s', async (_label, arrange, data) => {
    const root = await arrange();
    const calls = await callsBehindGuard(root);
    let messages = 0;
    for (const call of calls) {
      for (const when of ['before', 'after'] as const) {
        const endsAt = endsWhen(({ name }) => name === call, when);
        const { crashes, last, before } = await crashUntilItEnds(root, { endsAt });

        expect(crashes).toBeGreaterThan(0);
        expect(crashes).toBeLessThanOrEqual(MAX_UNFINISHED_RECOVERIES);
        await expectOpens(last.after, data);
        if (last.automatic?.status !== 'failed') continue;
        messages += 1;
        expect(crashes).toBe(MAX_UNFINISHED_RECOVERIES);
        expect(last.automatic).toMatchObject({ failure: 'crash-guard', stoppedByGuard: true });
        // At the limit nothing is loaded, opened or changed.
        expect(namesOf(last.steps)).toEqual(['guard read']);
        expectNothingTouched(last, before);

        // The user taps "Erneut versuchen", it crashes again: the message, no loop.
        const tapped = await startApp(before, { endsAt, retries: true });
        expect(tapped.ended).toBe(true);
        expectKept(before, tapped);
        const next = await startApp(endProcess(tapped.after), { endsAt });
        expect(next.ended).toBe(false);
        // Null if the tapped run had finished the repair before it crashed: a normal start.
        if (next.automatic !== null) {
          expect(next.automatic).toMatchObject({ failure: 'crash-guard' });
        }
      }
    }
    expect(messages).toBeGreaterThan(3);
  });

  it('counts the crashes at the n-th call of a start as well', async () => {
    const root = await afterNumber();
    const { steps } = await startApp(root);
    const first = namesOf(steps).indexOf('load latch');
    for (const { index } of steps.slice(first)) {
      const { last } = await crashUntilItEnds(root, { endsAt: endsAtIndex(index, 'before') });
      await expectOpens(last.after, RESTORED);
    }
  });
});

describe('the app is ended three times during the repair', () => {
  it('is finished by "Erneut versuchen", wherever it was ended', async () => {
    const root = await afterNumber();
    const { steps } = await startApp(root);
    const changing = steps.filter(({ changes }) => changes);
    const begins = changing.findIndex(({ name }) => name === 'acquire latch');
    let finishedByRetry = 0;
    for (const { name } of changing.slice(begins)) {
      let state = root;
      let ends = 0;
      for (let start = 0; start < MAX_UNFINISHED_RECOVERIES; start += 1) {
        // Where the call is no longer made, the system ends the app at the latch.
        const outcome = await startApp(state, {
          endsAt: endsWhen((step) => step.name === (start === 0 ? name : 'acquire latch')),
        });
        if (outcome.ended) ends += 1;
        state = endProcess(outcome.after);
      }
      const message = await startApp(state, { retries: true });
      expectKept(state, message);
      expect(message.started?.status.kind).toBe('ready');
      if (ends < MAX_UNFINISHED_RECOVERIES) continue;
      expect(message.automatic).toMatchObject({ stoppedByGuard: true });
      expect(message.retry?.status).toBe('restored');
      expect(message.after.guard).toBeNull();
      finishedByRetry += 1;
    }
    expect(finishedByRetry).toBeGreaterThan(3);
  });
});

describe('the count of the guard file', () => {
  it('begins at 1 for a new build at the limit, and the repair runs', async () => {
    const atLimit = { ...(await afterNumber()), guard: guardRecord(DEVICE_BUILD, 3) };

    const crashed = await startApp(atLimit, {
      build: '1.4.1',
      endsAt: endsWhen(({ name }) => name === 'load latch'),
    });
    expect(crashed.after.guard).toBe(guardRecord('1.4.1', 1));

    const outcome = await startApp(atLimit, { build: '1.4.1' });
    expect(outcome.automatic?.status).toBe('restored');
    expect(outcome.after.guard).toBeNull();
    expectKept(atLimit, outcome);
  });

  it.each([1, 2])(
    'is lost at %s if a retry cannot write it; then at most three more starts crash',
    async (attempts) => {
      const crashesAtLatch = endsWhen(({ name }) => name === 'load latch');
      const state = { ...(await afterNumber()), guard: guardRecord(DEVICE_BUILD, attempts) };

      const tapped = await startApp(state, {
        retries: true,
        fails: ({ name }) => name === 'guard create',
        endsAt: crashesAtLatch,
      });

      expect(tapped.ended).toBe(true);
      expect(tapped.after.guard).toBeNull();
      let next = endProcess(tapped.after);
      for (let crash = 1; crash <= MAX_UNFINISHED_RECOVERIES; crash += 1) {
        const crashed = await startApp(next, { endsAt: crashesAtLatch });
        expect(crashed.after.guard).toBe(guardRecord(DEVICE_BUILD, crash));
        next = endProcess(crashed.after);
      }
      const stopped = await startApp(next, { endsAt: crashesAtLatch });
      expect(stopped.automatic).toMatchObject({ failure: 'crash-guard' });
      await expectOpens(stopped.after, RESTORED);
    },
  );
});

describe('a connection of the running restore that may still be open (ADR-0046 §5)', () => {
  /** A swap whose step `failing` fails, and whose connection then cannot be closed. */
  const failingAt = (failing: string, checkPasses = true): SwapStart => ({
    checkPasses,
    fails: ({ name }) => name === failing || name === 'close',
  });

  /** How the swap ends, the name it leaves, and the data in the end. */
  type Row = readonly [label: string, start: SwapStart, left: string, finalData: string];

  it.each<Row>([
    ['a reload while the check opens the database', { endsAt: endsAfter('open') }, MARKER, OLD],
    ['a reload during the quick check', { endsAt: endsAfter('quick check') }, MARKER, OLD],
    ['a reload after the number', { endsAt: endsAfter('sync number') }, MARKER, RESTORED],
    ['P1 failed', failingAt('rename data.previous data.discard'), MARKER, RESTORED],
    [
      'P2 failed',
      failingAt('rename backups/safety/pending.zip backups/safety/safety.zip'),
      MARKER,
      RESTORED,
    ],
    [
      'renaming the marker failed',
      failingAt('rename restore.json restore-rollback.json', false),
      MARKER,
      OLD,
    ],
    ['closing failed in the rollback', failingAt('close', false), ROLLBACK, OLD],
    ['P3 failed at the marker', failingAt('delete restore.json'), MARKER, RESTORED],
    [
      'P3 failed at restore-check.started',
      failingAt('delete restore-check.started'),
      CHECK_STARTED,
      RESTORED,
    ],
  ])('%s', async (_label, start, left, finalData) => {
    const first = await swapFrom({}, start);
    if (first.outcome !== null) {
      expect(first.outcome).toMatchObject({ connectionMayBeOpen: true });
    }
    expect(first.after).toMatchObject({ latchHeld: true, openConnections: 1 });
    expect(filesOf(first.after).fileStat.lstat(left)?.type).toBe('file');

    // Reloads change nothing, however often, also once the guard file is at its limit.
    for (const guard of [null, guardRecord(DEVICE_BUILD, 2), guardRecord(DEVICE_BUILD, 3)]) {
      const state = { ...first.after, guard };
      const reloaded = await startApp(state);
      expectNothingTouched(reloaded, state);

      const tapped = await startApp(state, { retries: true });
      expectNothingTouched(tapped, state);
      expect(tapped.started?.status).toMatchObject({ restartRequired: true });
      expect(tapped.retry).toMatchObject(
        guard === guardRecord(DEVICE_BUILD, 3)
          ? { failure: 'latch-held' }
          : { status: 'not-started', reason: 'restart-required' },
      );
    }

    await expectOpens(first.after, finalData);
  });
});

describe('the app ends while it writes the marker (R9)', () => {
  it.each(['zip', 'folder'] as const)(
    'the next start opens the old data, and undoes the restore if there is a marker (safety: %s)',
    async (safety) => {
      const marker = markerFor(safety);
      /** What a power loss leaves of a file: nothing, some of it, all but its last character. */
      const cuts = [0, 100, markerText(marker).length - 1];
      const beforeR9 = createDeviceState((files) => {
        setUpRestore(files, { safety });
        files.fileStat.remove(real(MARKER));
      }, '');
      const running = (await startApp(beforeR9)).after;
      const whole = await writeMarker(running, marker);
      expect(whole).toMatchObject({ ended: false, error: null, violations: [] });
      expect(textOf(whole.after, MARKER)).toBe(markerText(marker));
      expect(textOf(whole.after, PARTIAL)).toBeNull();

      const ends = [whole.after];
      for (const { index } of whole.steps) {
        for (const when of ['before', 'after'] as const) {
          const ended = await writeMarker(running, marker, { endsAt: endsAtIndex(index, when) });
          expect([ended.ended, ended.violations]).toEqual([true, []]);
          ends.push(ended.after);
        }
      }
      // The search met every text of the partial file, and the marker.
      const partials = new Set(ends.map((state) => textOf(state, PARTIAL)?.length));
      const { length } = markerText(marker);
      expect(partials).toEqual(new Set([undefined, 0, Math.floor(length / 2), length]));

      const results = new Set<string>();
      for (const end of ends) {
        for (const next of [endProcess(end), ...cuts.map((cut) => losePower(end, cut))]) {
          const started = await startApp(next);
          expectKept(next, started);
          const expected = textOf(next, MARKER) === null ? undefined : 'undone';
          expect(started.automatic?.status).toBe(expected);
          results.add(String(expected));
          await expectOpens(next, OLD);
        }
      }
      expect(results).toEqual(new Set(['undefined', 'undone']));
    },
  );
});

describe('the fake device', () => {
  it('ends at each step of reading the marker and a header, and changes nothing by it', async () => {
    const root = await afterNumber();
    const reading = [
      'open restore.json',
      'read restore.json',
      'close restore.json',
      'read header data/home.db',
    ];
    const { steps } = await startApp(root);
    expect(namesOf(steps)).toEqual(expect.arrayContaining(reading));
    for (const call of reading) {
      const ended = await startApp(root, { endsAt: endsWhen(({ name }) => name === call) });
      expect(ended.ended).toBe(true);
      expect(ended.after.files).toEqual(root.files);
    }
  });

  it('cuts the marker short when the power is lost', () => {
    const { length } = VALID;
    for (const [kept, reason] of [
      [0, 'empty'],
      [1, 'syntax'],
      [length - 1, 'syntax'],
    ] as const) {
      const text = textOf(losePower(beforeSwap(), kept), MARKER) ?? '';
      expect(text).toHaveLength(kept);
      const bytes = Uint8Array.from(text, (character) => character.charCodeAt(0));
      expect(classifyRestoreMarker(bytes)).toEqual({ status: 'unreadable', reason });
    }
    expect(textOf(losePower(beforeSwap()), MARKER)).toBe(VALID.slice(0, 100));
    expect(losePower(beforeSwap(), length)).toEqual(beforeSwap());
  });

  it('takes back the changes a power loss undid, with what was written since', async () => {
    const root = beforeSwap();
    const { after, changes } = await swapFrom({}, { checkPasses: false });
    expect(textOf(losePower(after), MARKER)).toBeNull();
    // Everything but `restore-check.started`, whose creation is not among them.
    const { files } = losePower(after, 0, changes);
    expect(files.filter(([path]) => path !== real(CHECK_STARTED))).toEqual(root.files);

    const session = runSession(endProcess(after));
    const back = losePower(session.after, undefined, [...changes, ...session.changes]);
    expect(dataSetAt(filesOf(back).fileStat, STAGING)).toBe('restored');
    expect(has(back, ADDED_ENTRY)).toBe(true);
    // A name that is taken again is never replaced.
    const taken: FileChange[] = [
      { kind: 'rename', from: DATA, to: STAGING, id: RESTORED },
      { kind: 'delete', path: MARKER, entries: [] },
    ];
    expect(losePower(back, VALID.length, taken)).toEqual(back);
  });

  it('reports the delete of a folder the app has used, whoever deletes it', async () => {
    const files = filesOf(beforeSwap());
    files.fileStat.setTag(real(STAGING), { id: RESTORED, used: true });
    const state = { ...beforeSwap(), files: files.fileStat.snapshot() };
    const undo = failsAt('rename data data.previous');

    const used = await runSwap(state, markerFor('zip'), undo);
    expect(used.violations).toEqual([`deleted a folder the app has used: ${RESTORED}`]);
    expect((await swapFrom({}, undo)).violations).toEqual([]);
  });

  it('knows which folders the app has used', async () => {
    const usedIn = (state: DeviceState): string[] =>
      [OLD, RESTORED].filter((id) => {
        const path = pathOf(state.files, id);
        return path !== null && filesOf(state).fileStat.tagAt(path).used === true;
      });
    expect(usedIn(beforeSwap())).toEqual([OLD]);
    expect(usedIn((await swapFrom({}, { endsAt: endsAfter('sync number') })).after)).toEqual([OLD]);
    expect(usedIn((await swapFrom({})).after)).toEqual([OLD, RESTORED]);
    expect(usedIn((await startApp(await afterNumber())).after)).toEqual([OLD, RESTORED]);
  });

  it('takes a rename back only for the entry it moved', () => {
    const files = filesOf(beforeSwap());
    files.fileStat.move(real(DATA), real(DISCARD));
    files.fileStat.move(real(STAGING), real(DATA));
    const state = { ...beforeSwap(), files: files.fileStat.snapshot() };
    const renamed = (id: string): FileChange => ({ kind: 'rename', from: PREVIOUS, to: DATA, id });

    // `data/` is another entry now, so the lost rename of the old data no longer finds it there.
    expect(losePower(state, VALID.length, [renamed(OLD)])).toEqual(state);
    expect(pathOf(losePower(state, VALID.length, [renamed(RESTORED)]).files, RESTORED)).toBe(
      real(PREVIOUS),
    );
  });

  it('takes back a number only until it is synced', async () => {
    const unsynced = await swapFrom({}, { endsAt: endsAfter('checkpoint number') });
    expect(expectedData(unsynced)).toBe(RESTORED);
    const lost = losePower(unsynced.after, undefined, unsynced.changes.slice(-1));
    expect(expectedData({ after: lost })).toBe(OLD);
    expect(sizeAt(lost, `${DATA}/home.db-wal`)).toBeGreaterThan(0);

    const synced = await swapFrom({}, { endsAt: endsAfter('sync number') });
    expect(synced.changes.map(({ kind }) => kind)).toEqual(['rename', 'rename']);
  });

  it('knows a reload that closes the connection of the app and one that leaves it open', async () => {
    const beforeR9 = createDeviceState((files) => {
      setUpRestore(files);
      files.fileStat.remove(real(MARKER));
    }, '');
    const first = await startApp(beforeR9);
    const closed = reloadRuntime(first, 'closes');
    const open = reloadRuntime(first, 'leaves-it-open');
    expect([closed.openConnections, open.openConnections]).toEqual([0, 1]);

    expect((await startApp(closed)).violations).toEqual([]);
    expect((await startApp(open)).violations).toEqual([SECOND_CONNECTION]);

    // A repair in the new runtime would rename `data/` under the old connection.
    const between = { ...(await betweenRenames()), openConnections: open.openConnections };
    const renamed = 'renamed data/ under an open connection';
    expect((await startApp(between)).violations).toEqual([renamed, SECOND_CONNECTION]);
  });

  it('starts normally without a repair, and loads nothing for it', async () => {
    const state = createDeviceState((files) => {
      setUpRestore(files);
      files.fileStat.remove(real(MARKER));
    }, VALID);

    const outcome = await startApp(state);

    expect(outcome.automatic).toBeNull();
    expect(namesOf(outcome.steps)).toEqual(['open normally']);
    expect(outcome.started?.status.kind).toBe('ready');
  });
});
