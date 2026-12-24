/**
 * The start repair over several starts of the app (ADR-0046 §7 and §9): the app ends at every step,
 * as often as it likes, and the data is never lost. The crash points come from the steps a start
 * really takes (`fake-restore-device.ts`), so a new step is covered without a change here.
 */
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  ensureDeviceId,
  runMigrations,
  type DeviceId,
  type MigratedDatabase,
} from '@nordbrise/home-core';

import { classifyRestoreMarker } from '../../../services/backup/restore-marker';
import { MAX_UNFINISHED_RECOVERIES } from '../../../services/backup/restore-recovery-guard';
import { guardRecord } from '../../../test-support/fake-guard-file';
import {
  ADDED_ENTRY,
  ADDED_ENTRY_SIZE,
  createDeviceState,
  DEVICE_BUILD,
  DEVICE_NOW,
  endProcess,
  filesOf,
  losePower,
  markerText,
  reloadRuntime,
  runSession,
  startApp,
  writeMarker,
  type AppStart,
  type AppStartOutcome,
  type DeviceState,
  type DeviceStep,
  type EndsAt,
  type FileChange,
} from '../../../test-support/fake-restore-device';
import {
  CHECK_STARTED,
  CREATED_AT,
  DATA,
  dataSetAt,
  DISCARD,
  expectCompleteData,
  FAILED,
  MARKER,
  markerFor,
  PENDING,
  PENDING_ZIP_SIZE,
  PREVIOUS,
  real,
  ROLLBACK,
  SAFETY,
  setUpRestore,
  sizeOf,
  STAGING,
  startUpRow,
  type FakeSwapFiles,
  type StartUpRow,
} from '../../../test-support/fake-restore-swap';

// As in start-after-restore.test.ts: these steps run on real SQLite in home-core's own tests.
jest.mock('@nordbrise/home-core', () => ({
  ...jest.requireActual<typeof import('@nordbrise/home-core')>('@nordbrise/home-core'),
  setUpConnection: jest.fn(),
  runMigrations: jest.fn(),
  ensureDeviceId: jest.fn(),
}));

/** What `restore.json` holds. */
const VALID = markerText(markerFor('zip'));
const FOLDER = markerText(markerFor('folder'));
const UNREADABLE = VALID.slice(0, 100);

const PARTIAL = `${MARKER}.partial`;

/** What an interrupted restore left, by the row of the start-up table (ADR-0012 §5). */
const interruptedAt: Readonly<Record<string, (files: FakeSwapFiles) => void>> = {
  R11: (files) => void setUpRestore(files),
  'R11-second': (files) => void setUpRestore(files, { row: 'R11-second' }),
  R12: (files) => {
    setUpRestore(files, { row: 'R11-second' });
    files.rename(STAGING, DATA);
  },
  'finish-pass': (files) => {
    setUpRestore(files);
    files.removeDirectory(DATA);
    files.rename(STAGING, DATA);
  },
};

/** By default between R11's renames: the first row in which a start goes on with the restore. */
const interrupted = (row = 'R11-second', marker = VALID): DeviceState => {
  const arrange = interruptedAt[row];
  if (arrange === undefined) throw new Error(`test: no row ${row}`);
  return createDeviceState(arrange, marker);
};

const rowOf = (state: DeviceState): StartUpRow => startUpRow(filesOf(state).fileStat);
const dataOf = (state: DeviceState) => dataSetAt(filesOf(state).fileStat, DATA);
const textOf = (state: DeviceState, path: string) => filesOf(state).fileStat.textAt(real(path));
const namesOf = (steps: readonly DeviceStep[]): string[] => steps.map(({ name }) => name);
const isGuardStep = ({ name }: DeviceStep): boolean => name.startsWith('guard ');
const automaticStepsOf = ({ steps, automaticSteps }: AppStartOutcome) =>
  steps.slice(0, automaticSteps);

const endsWhen =
  (matches: (step: DeviceStep) => boolean, when: 'before' | 'after' = 'before'): EndsAt =>
  (step) =>
    matches(step) ? when : null;
const endsAtIndex = (index: number, when: 'before' | 'after'): EndsAt =>
  endsWhen((step) => step.index === index, when);

/** Old or new data is complete, in a state the start-up table knows, and nothing forbidden ran. */
function expectSafe(outcome: Pick<AppStartOutcome, 'violations' | 'after'>): void {
  expect(outcome.violations).toEqual([]);
  const { fileStat } = filesOf(outcome.after);
  const row = startUpRow(fileStat);
  expectCompleteData(fileStat, row, dataSetAt(fileStat, DATA) === 'restored');
}

/** One more start without a disturbance, and "Erneut versuchen": the app is usable. */
async function expectUsableAfter(state: DeviceState): Promise<void> {
  const outcome = await startApp(endProcess(state), { retries: true });
  expectSafe(outcome);
  expect(outcome.started?.status.kind).toBe('ready');
  expect(outcome.after).toMatchObject({ latchHeld: false, openConnections: 1 });
  // After a start without a repair, the leftover cleanup deletes a guard file that stayed.
  if (outcome.automatic !== null) expect(outcome.after.guard).toBeNull();
  expect(rowOf(outcome.after)).toBe('normal');
  const result = outcome.retry ?? outcome.automatic;
  if (result?.status === 'restored') expect(dataOf(outcome.after)).toBe('restored');
  if (result?.status === 'undone') expect(dataOf(outcome.after)).toBe('old');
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

beforeEach(() => {
  jest.mocked(runMigrations).mockImplementation((database) => ({
    fromVersion: 2,
    toVersion: 2,
    appliedVersions: [],
    snapshotPath: null,
    database: database as MigratedDatabase,
  }));
  jest.mocked(ensureDeviceId).mockReturnValue('017f22e2-79b0-7cc3-98c4-dc0c0c07398f' as DeviceId);
});

/** The violation a second open of `data/home.db` is, as the fake device names it. */
const SECOND_CONNECTION = 'a second connection to home.db';

/**
 * The renames and deletes of the pass (P1 to P3), each as one that fails. P2 has two of them after a
 * ZIP, and one without `pending.zip`; P3 has two.
 */
const failedPassSteps: Readonly<Record<string, (step: DeviceStep) => boolean>> = {
  P1: ({ name }) =>
    name.startsWith('rename data.previous data.discard') ||
    name.startsWith('rename data.previous data.damaged-'),
  'P2, the earlier safety backup': ({ name }) => name === 'delete backups/safety/safety.zip',
  'P2, the rename': ({ name }) =>
    name.startsWith('rename backups/safety/pending.zip ') ||
    name.startsWith('rename data.discard data.damaged-'),
  'P3, the marker': ({ name }) => name === 'delete restore.json',
  'P3, restore-check.started': ({ name }) => name === 'delete restore-check.started',
};

/** Every selection of `items` but the empty one: lost deletes, singly and together. */
function selectionsOf<T>(items: readonly T[]): T[][] {
  return items
    .reduce<T[][]>((sets, item) => [...sets, ...sets.map((set) => [...set, item])], [[]])
    .slice(1);
}

/**
 * Starts the app once more on `state`, uses it, and expects the same data as in `used`, with the
 * entry the user added there and the same `safety.zip`. Only P2 may replace that one, by a
 * `pending.zip` that came back with the marker (ADR-0012, addendum on #396, residual risk).
 */
async function expectNothingLost(state: DeviceState, used: DeviceState): Promise<void> {
  const next = await startApp(state, { retries: true });
  expect(next.violations).toEqual([]);
  const stat = filesOf(state).fileStat;
  if (stat.lstat(FAILED) !== null && stat.lstat(ROLLBACK) === null) {
    // Only `data.failed/` came back, not the marker deleted after it: a state the table does not
    // know (ADR-0012 §5). The app does not open, but the data stays as it is.
    expect(next.automatic).toMatchObject({ status: 'failed', failure: 'unknown-state' });
    expect(next.after.files).toEqual(state.files);
    return;
  }
  expect(next.started?.status.kind).toBe('ready');
  const replaced = rowOf(state) === 'finish-pass' && stat.lstat(PENDING) !== null;
  const kept = (device: DeviceState): unknown => {
    const { fileStat } = filesOf(device);
    const safety = replaced ? 'replaced' : sizeOf(fileStat, SAFETY);
    return [dataSetAt(fileStat, DATA), sizeOf(fileStat, ADDED_ENTRY), safety];
  };
  expect(kept(next.after)).toEqual(kept(used));
  expect(kept(runSession(next.after).after)).toEqual(kept(used));
  expect(sizeOf(filesOf(next.after).fileStat, ADDED_ENTRY)).toBe(ADDED_ENTRY_SIZE);
}

/** How many folders hold the entry the user added, whatever the folder is called now. */
function copiesOfEntry(state: DeviceState): number {
  const inFolder = ADDED_ENTRY.slice(DATA.length);
  return state.files.filter(([path]) => path.endsWith(inFolder)).length;
}

/** The data from before the restore is complete in a folder, whatever the folder is called now. */
function oldFolderIsKept(state: DeviceState): boolean {
  const { fileStat } = filesOf(state);
  return state.files.some(([path]) => dataSetAt(fileStat, path) === 'old');
}

/** `state` after one more start, "Erneut versuchen" and the cleanup, which only an open app runs. */
async function afterNextStart(state: DeviceState): Promise<DeviceState> {
  const { started, violations, after } = await startApp(state, { retries: true });
  expect(violations).toEqual([]);
  return started?.status.kind === 'ready' ? runSession(after, { adds: false }).after : after;
}

describe('a power loss undoes renames and deletes after a passed restore (#396, #406)', () => {
  const passed = (safety: 'zip' | 'folder'): DeviceState =>
    createDeviceState(
      (files) => void setUpRestore(files, { safety, row: 'R11-second' }),
      markerText(markerFor(safety)),
    );
  /** The first rename of R11, which the running restore made before `passed`. */
  const renamedData: FileChange = { kind: 'rename', from: DATA, to: PREVIOUS };

  it.each(['zip', 'folder'] as const)(
    'neither the new entries nor the folder with the old data is deleted (safety: %s)',
    async (safety) => {
      const first = await startApp(passed(safety));
      expect(first.automatic?.status).toBe('restored');
      const session = runSession(first.after);
      const keptRows = new Set<StartUpRow>();
      const lostRows = new Set<StartUpRow>();
      for (const lost of selectionsOf([renamedData, ...first.changes, ...session.changes])) {
        for (const cut of [undefined, 0]) {
          const back = losePower(session.after, undefined, lost);
          // Also with a marker that is there but unreadable.
          const state = cut === undefined ? back : losePower(back, cut);
          const end = await afterNextStart(state);
          expect(oldFolderIsKept(end)).toBe(true);
          // Without a marker the cleanup deletes `restore-staging/` (#406).
          const unmarkedStaging =
            rowOf(state) === 'normal' && filesOf(state).fileStat.lstat(STAGING) !== null;
          if (unmarkedStaging) continue;
          (copiesOfEntry(end) === 1 ? keptRows : lostRows).add(rowOf(state));
        }
      }
      expect([...keptRows]).toEqual(expect.arrayContaining(['R11', 'finish-pass', 'normal']));
      // Left to the start in #411: a rollback over the new entries.
      const gaps: StartUpRow[] = ['R11-second', 'R12'];
      expect([...lostRows].filter((row) => !gaps.includes(row))).toEqual([]);
    },
    60_000,
  );

  it.each<[string, (size: number) => number | null]>([
    ['whole', (size) => size],
    ['cut short', () => 100],
    ['gone', () => null],
  ])(
    'keeps the old data next to an older safety.zip if the new safety backup is %s',
    async (_label, sizeAfter) => {
      const first = await startApp(passed('zip'));
      const session = runSession(first.after);
      const PENDING_PARTIAL = `${PENDING}.partial`;
      /** B8 of the safety backup, which the running restore did before `passed`. */
      const renamedZip: FileChange = { kind: 'rename', from: PENDING_PARTIAL, to: PENDING };
      const inSafety = first.changes.filter((change) =>
        (change.kind === 'delete' ? change.path : change.from).includes('/backups/safety/'),
      );
      expect(inSafety).toHaveLength(2);
      const found = new Set<string>();
      for (const lost of selectionsOf([renamedZip, ...inSafety, ...session.changes])) {
        const back = losePower(session.after, undefined, lost);
        const pending = [PENDING, PENDING_PARTIAL].map(real);
        const files = back.files.flatMap(([path, entry]): (typeof back.files)[number][] => {
          if (!pending.includes(path) || entry.type !== 'file') return [[path, entry]];
          const size = sizeAfter(entry.size);
          return size === null ? [] : [[path, { ...entry, size }]];
        });
        const state = { ...back, files };
        const { fileStat } = filesOf(state);
        for (const path of [DISCARD, PENDING, PENDING_PARTIAL]) {
          if (fileStat.lstat(path) !== null) found.add(path);
        }

        const end = await afterNextStart(state);

        expect(oldFolderIsKept(end)).toBe(true);
        const after = filesOf(end).fileStat;
        expect(sizeOf(after, SAFETY)).toBe(sizeOf(fileStat, SAFETY));
        expect([dataOf(end), copiesOfEntry(end)]).toEqual(['restored', 1]);
        // R8 of the next restore needs both names, and `data.discard/` is P1's target.
        for (const path of [DISCARD, PENDING, PENDING_PARTIAL]) {
          expect(after.lstat(path)).toBeNull();
        }
      }
      const present = sizeAfter(PENDING_ZIP_SIZE) === null ? [] : [PENDING, PENDING_PARTIAL];
      expect(found).toEqual(new Set([DISCARD, ...present]));
    },
  );

  it('keeps the entries of both sessions if it strikes again after the undo', async () => {
    const first = await startApp(passed('zip'));
    const session = runSession(first.after);
    const lost = [renamedData, ...first.changes, ...session.changes];
    const back = losePower(session.after, undefined, lost);
    expect(rowOf(back)).toBe('R11');
    const undone = await startApp(back);
    expect(undone.automatic?.status).toBe('undone');
    const second = runSession(undone.after);
    expect(copiesOfEntry(second.after)).toBe(2);

    for (const again of selectionsOf([...undone.changes, ...second.changes])) {
      const state = losePower(second.after, undefined, again);
      const end = await afterNextStart(state);
      expect(sizeOf(filesOf(end).fileStat, ADDED_ENTRY)).toBe(ADDED_ENTRY_SIZE);
      expect(oldFolderIsKept(end)).toBe(true);
      // Without a marker the cleanup deletes `restore-staging/` (#406).
      const { fileStat } = filesOf(state);
      const unmarked = rowOf(state) === 'normal' && fileStat.lstat(STAGING) !== null;
      expect([rowOf(state), copiesOfEntry(end)]).toEqual([rowOf(state), unmarked ? 1 : 2]);
    }
  });
});

describe('a restore that never moved data/ (#396)', () => {
  it.each([
    ['zip', VALID],
    ['folder', FOLDER],
  ] as const)(
    'is undone, and no entry added later is lost, whatever a power loss undoes (safety: %s)',
    async (safety, marker) => {
      const root = createDeviceState((files) => void setUpRestore(files, { safety }), marker);
      const whole = await startApp(root);
      expectSafe(whole);
      expect(whole.automatic?.status).toBe('undone');
      const changes = namesOf(whole.steps.filter((step) => step.changes && !isGuardStep(step)));
      expect(changes).toEqual([
        'acquire latch',
        'rename restore.json restore-rollback.json',
        `rename restore-staging data.damaged-${DEVICE_NOW}`,
        ...(safety === 'zip' ? ['delete backups/safety/pending.zip'] : []),
        'delete restore-rollback.json',
        'open normally',
        'release latch',
      ]);

      const rows = new Set<StartUpRow>();
      const seen = new Set<string>();
      for (const { index } of whole.steps) {
        for (const when of ['before', 'after'] as const) {
          const ended = await startApp(root, { endsAt: endsAtIndex(index, when) });
          expect(ended.ended).toBe(true);
          expectSafe(ended);
          for (const state of [endProcess(ended.after), losePower(ended.after)]) {
            const next = await startApp(state);
            expectSafe(next);
            expect(next.started?.status.kind).toBe('ready');
            expect([dataOf(next.after), rowOf(next.after)]).toEqual(['old', 'normal']);

            // The changes of both starts and of the cleanup, since none is ever synced.
            const session = runSession(next.after);
            const changed = [...ended.changes, ...next.changes, ...session.changes];
            for (const lost of selectionsOf(changed)) {
              const back = losePower(session.after, undefined, lost);
              const key = JSON.stringify([back, session.after]);
              if (seen.has(key)) continue;
              seen.add(key);
              rows.add(rowOf(back));
              await expectNothingLost(back, session.after);
            }
          }
        }
      }
      expect(rows).toEqual(
        new Set(['normal', 'R11', 'undo-staging', 'rollback-finish', 'finish-pass']),
      );
    },
    60_000,
  );

  it('opens the old data at the retry if deleting the marker landed but reported a failure', async () => {
    const outcome = await startApp(interrupted('R11'), {
      retries: true,
      fails: ({ name }) => name === 'delete restore-rollback.json' && 'landed',
    });

    expectSafe(outcome);
    expect(outcome.automatic).toMatchObject({ status: 'failed', failure: 'rollback-cleanup' });
    expect(outcome.retry?.status).toBe('not-needed');
    expect(outcome.started?.status.kind).toBe('ready');
    expect([dataOf(outcome.after), rowOf(outcome.after)]).toEqual(['old', 'normal']);
  });
});

describe('the app ends at any step, any number of times', () => {
  /** What a start may meet besides its end: each is one way a step can go wrong on the device. */
  const conditions: readonly AppStart[] = [
    {},
    { checkPasses: false },
    { checkPasses: false, fails: ({ name }) => name === 'close' },
    { fails: ({ name }) => name === 'guard create' },
    { fails: ({ name }) => name === 'guard remove' },
    { fails: ({ name }) => name === 'release latch' },
    { fails: ({ name }) => name === 'delete restore.json' && 'landed' },
    { fails: ({ name }) => name === 'delete restore-rollback.json' && 'landed' },
    { fails: ({ name }) => name.startsWith('rename restore-staging data.damaged-') },
    { fails: ({ name }) => name.startsWith('rename restore-staging data.damaged-') && 'landed' },
    ...Object.values(failedPassSteps).flatMap((fails): readonly AppStart[] => [
      { fails },
      { fails: (step) => fails(step) || step.name === 'close' },
    ]),
  ];

  /**
   * The gap ADR-0046 leaves ("an old connection after a reload"): the next start does not know that
   * the app's own connection is still open and opens a second one, unless the latch is still held.
   * It must do nothing worse: never rename `data/`. A running restore closes the gap by asking for a restart (#361).
   */
  async function expectOnlyReopened(state: DeviceState): Promise<void> {
    const { violations, after } = await startApp(state, { retries: true });
    expect(violations.filter((violation) => violation !== SECOND_CONNECTION)).toEqual([]);
    expectSafe({ violations: [], after });
  }

  /**
   * Every state the starts can reach from `roots`: from each state, a start under each condition,
   * ended after each step that changes something, by the system or a power loss, and reloaded
   * wherever a reload can fall. A state seen before is not run again, so sequences of any length are
   * covered, not only up to a depth.
   *
   * @returns those states, the steps of the pass that failed in between, and the states after a
   *   reload that left the app's own connection open. Those are not searched further. Neither are
   *   those of `broughtBack`: the app was used after a start, then a power loss undid deletes of that
   *   start and its cleanup, singly and together.
   */
  async function reachableFrom(roots: readonly DeviceState[]) {
    const seen = new Map<string, DeviceState>();
    const broughtBack = new Map<string, readonly [state: DeviceState, used: DeviceState]>();
    // Only deletes here: lost renames have tests of their own above, and known gaps (#406).
    const addBroughtBack = (after: DeviceState, changes: readonly FileChange[]): void => {
      const session = runSession(after);
      const deletes = [...changes, ...session.changes].filter(({ kind }) => kind === 'delete');
      for (const lost of selectionsOf(deletes)) {
        const state = losePower(session.after, undefined, lost);
        broughtBack.set(JSON.stringify([state, session.after]), [state, session.after]);
      }
    };
    const leftOpen = new Map<string, DeviceState>();
    const failed = new Set<string>();
    const ends = new Set<string>();
    const add = (state: DeviceState, to = seen): void => {
      const key = JSON.stringify(state);
      if (!to.has(key)) to.set(key, state);
    };
    for (const root of roots) add(root);
    // A `Map` also visits what is added while it is iterated.
    for (const state of seen.values()) {
      for (const condition of conditions) {
        const start = { ...condition, retries: true };
        const whole = await startApp(state, start);
        const failures = whole.steps.filter((step) => Boolean(condition.fails?.(step)));
        // Up to its first failure, a start is the same as under the condition without `fails`,
        // which runs too. So nothing new happens before it, or at all if nothing failed.
        const from = condition.fails === undefined ? 0 : failures[0]?.index;
        if (from === undefined) continue;
        for (const { name } of failures) failed.add(name);
        const outcomes = [whole];
        // Without the tap; the same start if there was nothing to tap.
        if (whole.retry !== null) outcomes.push(await startApp(state, condition));
        for (const outcome of outcomes) {
          expectSafe(outcome);
          if (state.latchHeld && outcome.automatic !== null) {
            // The guard file may differ here: some conditions make putting it back fail.
            expectNothingTouched(outcome, { ...state, guard: outcome.after.guard });
          }
          add(endProcess(outcome.after));
          add(losePower(outcome.after));
          add(reloadRuntime(outcome));
          if (outcome.started?.status.kind === 'ready') {
            add(reloadRuntime(outcome, 'leaves-it-open'), leftOpen);
            addBroughtBack(outcome.after, outcome.changes);
          }
        }
        for (const { index, changes, waits } of whole.steps.slice(from)) {
          if (!changes && !waits) continue;
          const ended = await startApp(state, { ...start, endsAt: endsAtIndex(index, 'after') });
          // Many ends leave the same device; one of them is enough to check and to go on from.
          const end = JSON.stringify([ended.after, ended.violations, waits]);
          if (ends.has(end)) continue;
          ends.add(end);
          expectSafe(ended);
          add(endProcess(ended.after));
          add(losePower(ended.after));
          if (waits) add(reloadRuntime(ended));
        }
      }
    }
    return {
      states: [...seen.values()],
      leftOpen: [...leftOpen.values()],
      broughtBack: [...broughtBack.values()],
      failed,
    };
  }

  const everyRow: readonly StartUpRow[] = [
    'R11',
    'R11-second',
    'R12',
    'finish-pass',
    'undo-staging',
    'rollback-first',
    'rollback-second',
    'rollback-finish',
    'normal',
  ];

  const damaged = `data.damaged-${CREATED_AT}`;
  const p2WithZip = [
    'delete backups/safety/safety.zip',
    'rename backups/safety/pending.zip backups/safety/safety.zip',
  ];
  const p3 = ['delete restore.json', 'delete restore-check.started'];

  it.each<[string, readonly DeviceState[], failedSteps: readonly string[]]>([
    [
      'with a ZIP as safety backup',
      [interrupted('R11'), interrupted()],
      [
        'rename data.previous data.discard',
        ...p2WithZip,
        // P2 (b), at a start after P2 (a) that found the marker again.
        `rename data.discard ${damaged}`,
        ...p3,
      ],
    ],
    [
      'after the folder fallback',
      (['R11', 'R11-second'] as const).map((row) =>
        createDeviceState((files) => void setUpRestore(files, { safety: 'folder', row }), FOLDER),
      ),
      [`rename data.previous ${damaged}`, ...p3],
    ],
    [
      'with an unreadable marker',
      ['R11', 'R11-second', 'R12', 'finish-pass'].map((row) => interrupted(row, UNREADABLE)),
      // P1 is done, or never runs; so there is no check to finish either.
      [...p2WithZip, 'delete restore.json'],
    ],
  ])(
    '%s: the data stays complete, and the app is usable in the end',
    async (_label, roots, failedSteps) => {
      const { states, leftOpen, broughtBack, failed } = await reachableFrom(roots);

      for (const state of states) await expectUsableAfter(state);
      for (const state of leftOpen) await expectOnlyReopened(state);
      for (const [state, used] of broughtBack) await expectNothingLost(state, used);
      expect(broughtBack.length).toBeGreaterThan(0);

      // The search reached what it is about: every row, the limit, and an open connection.
      expect(new Set(states.map(rowOf))).toEqual(new Set(everyRow));
      const guards = new Set(states.map(({ guard }) => guard));
      expect(guards).toContain(guardRecord(DEVICE_BUILD, MAX_UNFINISHED_RECOVERIES));
      expect(guards).toContain('');
      expect(states.some(({ latchHeld }) => latchHeld)).toBe(true);
      expect([...failed]).toEqual(expect.arrayContaining([...failedSteps]));
      expect(leftOpen.length).toBeGreaterThan(0);
      // Thousands of starts: up to 20 seconds here, more on a slow machine.
    },
    120_000,
  );
});

describe('the app crashes at the same call at every start', () => {
  /** Starts the app until a start does not crash; returns the crashes and that last start. */
  async function crashUntilItEnds(root: DeviceState, start: AppStart) {
    let state = root;
    for (let crashes = 0; crashes <= MAX_UNFINISHED_RECOVERIES; crashes += 1) {
      const outcome = await startApp(state, start);
      expectSafe(outcome);
      if (!outcome.ended) return { crashes, last: outcome, before: state };
      state = endProcess(outcome.after);
    }
    throw new Error('the crashes do not end');
  }

  /**
   * Every call a repair from `root` makes behind its guard file, by name. Without the normal open
   * of the database: the repair is over by then, and that call has no guard at any start.
   */
  async function callsBehindGuard(root: DeviceState, start: AppStart): Promise<readonly string[]> {
    const names = namesOf((await startApp(root, start)).steps);
    const first = names.indexOf('load latch');
    expect(first).toBeGreaterThan(0);
    return [...new Set(names.slice(first))].filter((name) => name !== 'open normally');
  }

  it.each<[string, DeviceState, AppStart]>([
    ['a restore that passes', interrupted(), {}],
    ['a restore that is rolled back', interrupted(), { checkPasses: false }],
    ['a restore that is undone', interrupted('R11-second', UNREADABLE), {}],
  ])('at most three times, then the message: %s', async (_label, root, start) => {
    const calls = await callsBehindGuard(root, start);
    let messages = 0;
    for (const call of calls) {
      for (const when of ['before', 'after'] as const) {
        const endsAt = endsWhen(({ name }) => name === call, when);
        const { crashes, last, before } = await crashUntilItEnds(root, { ...start, endsAt });

        expect(crashes).toBeGreaterThan(0);
        expect(crashes).toBeLessThanOrEqual(MAX_UNFINISHED_RECOVERIES);
        await expectUsableAfter(last.after);
        if (last.automatic?.status !== 'failed') continue;
        messages += 1;
        expect(crashes).toBe(MAX_UNFINISHED_RECOVERIES);
        expect(last.automatic).toMatchObject({ failure: 'crash-guard', stoppedByGuard: true });
        // At the limit nothing is loaded, opened or changed.
        expect(namesOf(last.steps)).toEqual(['guard read']);
        expectNothingTouched(last, before);

        // The user taps "Erneut versuchen", it crashes again: the message, no loop.
        const tapped = await startApp(before, { ...start, endsAt, retries: true });
        expect(tapped.ended).toBe(true);
        expectSafe(tapped);
        const next = await startApp(endProcess(tapped.after), { ...start, endsAt });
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
    const { steps } = await startApp(interrupted());
    const first = namesOf(steps).indexOf('load latch');
    for (const { index } of steps.slice(first)) {
      const { last } = await crashUntilItEnds(interrupted(), {
        endsAt: endsAtIndex(index, 'before'),
      });
      await expectUsableAfter(last.after);
    }
  });
});

describe('a crash in the check', () => {
  it.each([
    [null, 1],
    [guardRecord(DEVICE_BUILD, 1), 2],
  ])(
    'is rolled back at the next start, before the limit (guard file: %s)',
    async (guard, count) => {
      for (const call of ['open', 'set up', 'quick check']) {
        const crashed = await startApp(
          { ...interrupted(), guard },
          { endsAt: endsWhen(({ name }) => name === call, 'after') },
        );
        expect(crashed.ended).toBe(true);
        expect(crashed.after.guard).toBe(guardRecord(DEVICE_BUILD, count));

        const next = await startApp(endProcess(crashed.after));

        expectSafe(next);
        expect(next.automatic?.status).toBe('undone');
        expect(namesOf(next.steps)).not.toContain('open');
        expect(dataOf(next.after)).toBe('old');
        expect(next.after.guard).toBeNull();
      }
    },
  );
});

describe('the app is ended three times during the repair', () => {
  it('is finished by "Erneut versuchen", wherever it was ended', async () => {
    const { steps } = await startApp(interrupted());
    const changing = steps.filter(({ changes }) => changes);
    const begins = changing.findIndex(({ name }) => name === 'acquire latch');
    let finishedByRetry = 0;
    for (const { name } of changing.slice(begins)) {
      let state = interrupted();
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
      expectSafe(message);
      expect(message.started?.status.kind).toBe('ready');
      if (ends < MAX_UNFINISHED_RECOVERIES) continue;
      expect(message.automatic).toMatchObject({ stoppedByGuard: true });
      expect(['restored', 'undone', 'not-needed']).toContain(message.retry?.status);
      expect(message.after.guard).toBeNull();
      finishedByRetry += 1;
    }
    expect(finishedByRetry).toBeGreaterThan(5);
  });
});

describe('the count of the guard file', () => {
  it('begins at 1 for a new build at the limit, and the repair runs', async () => {
    const atLimit = { ...interrupted(), guard: guardRecord(DEVICE_BUILD, 3) };

    const crashed = await startApp(atLimit, {
      build: '1.4.1',
      endsAt: endsWhen(({ name }) => name === 'load latch'),
    });
    expect(crashed.after.guard).toBe(guardRecord('1.4.1', 1));

    const outcome = await startApp(atLimit, { build: '1.4.1' });
    expect(outcome.automatic?.status).toBe('restored');
    expect(outcome.after.guard).toBeNull();
    expectSafe(outcome);
  });

  it.each([1, 2])(
    'is lost at %s if a retry cannot write it; then at most three more starts crash',
    async (attempts) => {
      const crashesAtLatch = endsWhen(({ name }) => name === 'load latch');
      const state = { ...interrupted(), guard: guardRecord(DEVICE_BUILD, attempts) };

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
      expectSafe(stopped);
      await expectUsableAfter(stopped.after);
    },
  );
});

describe('a connection that may still be open (ADR-0046 §5)', () => {
  /** A start whose step `failing` fails, and whose connection then cannot be closed. */
  const failingAt = (failing: string, checkPasses = true): AppStart => ({
    checkPasses,
    fails: ({ name }) => name === failing || name === 'close',
  });

  /** One row of the table: how the start ends, the name it leaves, and the data in the end. */
  type Row = readonly [
    label: string,
    start: AppStart,
    failure: string | null,
    left: string,
    finalData: 'old' | 'restored',
  ];

  it.each<Row>([
    [
      'a reload while the check opens the database',
      { endsAt: endsWhen(({ name }) => name === 'open', 'after') },
      null,
      MARKER,
      'old',
    ],
    [
      'a reload during the quick check',
      { endsAt: endsWhen(({ name }) => name === 'quick check', 'after') },
      null,
      MARKER,
      'old',
    ],
    ['P1 failed', failingAt('rename data.previous data.discard'), 'P1', MARKER, 'old'],
    [
      'P2 failed',
      failingAt('rename backups/safety/pending.zip backups/safety/safety.zip'),
      'P2',
      MARKER,
      'restored',
    ],
    [
      'renaming the marker failed',
      failingAt('rename restore.json restore-rollback.json', false),
      'rollback-marker',
      MARKER,
      'old',
    ],
    [
      'closing failed in the rollback',
      failingAt('close', false),
      'rollback-close',
      ROLLBACK,
      'old',
    ],
    ['P3 failed at the marker', failingAt('delete restore.json'), 'P3', MARKER, 'restored'],
    [
      'P3 failed at restore-check.started',
      failingAt('delete restore-check.started'),
      'P3',
      CHECK_STARTED,
      'restored',
    ],
  ])('%s', async (_label, start, failure, left, finalData) => {
    const first = await startApp(interrupted(), start);
    expectSafe(first);
    if (failure === null) expect(first.ended).toBe(true);
    else expect(first.automatic).toMatchObject({ failure, restartRequired: true });
    expect(first.after).toMatchObject({ latchHeld: true, openConnections: 1 });
    expect(filesOf(first.after).fileStat.lstat(left)?.type).toBe('file');

    // Reloads change nothing, however often, also once the guard file is at its limit.
    for (const guard of [first.after.guard, null, guardRecord(DEVICE_BUILD, 3)]) {
      const state = { ...reloadRuntime(first), guard };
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

    const restarted = await startApp(endProcess(first.after));
    expectSafe(restarted);
    expect(restarted.started?.status.kind).toBe('ready');
    expect(restarted.after).toMatchObject({ guard: null, latchHeld: false, openConnections: 1 });
    expect(dataOf(restarted.after)).toBe(finalData);
  });
});

describe('the app ends while it writes the marker (R9)', () => {
  /** What a power loss leaves of a file: nothing, some of it, all but its last character. */
  const cuts = [0, 100, VALID.length - 1];

  it.each(['zip', 'folder'] as const)(
    'the next start opens the old data, and undoes the restore if there is a marker (safety: %s)',
    async (safety) => {
      const marker = markerFor(safety);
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
          expect(ended.ended).toBe(true);
          expectSafe(ended);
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
          expectSafe(started);
          const expected = textOf(next, MARKER) === null ? undefined : 'undone';
          expect(started.automatic?.status).toBe(expected);
          expect(dataOf(started.after)).toBe('old');
          results.add(String(expected));
          await expectUsableAfter(next);
        }
      }
      expect(results).toEqual(new Set(['undefined', 'undone']));
    },
  );
});

describe('the fake device', () => {
  it('ends at each step of reading the marker, and changes nothing by it', async () => {
    const reading = ['open restore.json', 'read restore.json', 'close restore.json'];
    const { steps } = await startApp(interrupted());
    expect(namesOf(steps)).toEqual(expect.arrayContaining(reading));
    for (const call of reading) {
      const ended = await startApp(interrupted(), {
        endsAt: endsWhen(({ name }) => name === call),
      });
      expect(ended.ended).toBe(true);
      expect(ended.after.files).toEqual(interrupted().files);
    }
  });

  it('cuts the marker short when the power is lost', () => {
    const { length } = VALID;
    for (const [kept, reason] of [
      [0, 'empty'],
      [1, 'syntax'],
      [length - 1, 'syntax'],
    ] as const) {
      const text = textOf(losePower(interrupted(), kept), MARKER) ?? '';
      expect(text).toHaveLength(kept);
      const bytes = Uint8Array.from(text, (character) => character.charCodeAt(0));
      expect(classifyRestoreMarker(bytes)).toEqual({ status: 'unreadable', reason });
    }
    expect(textOf(losePower(interrupted()), MARKER)).toBe(UNREADABLE);
    expect(losePower(interrupted(), length)).toEqual(interrupted());
  });

  it('takes back only the changes a power loss undid, with what was written since', async () => {
    const root = interrupted('R11');
    const { after, changes } = await startApp(root);
    expect(changes.map(({ kind }) => kind)).toEqual(['rename', 'rename', 'delete', 'delete']);
    expect(textOf(losePower(after), MARKER)).toBeNull();
    // Everything: the state before the start, with the marker whole again.
    expect(losePower(after, 0, changes)).toEqual(root);

    const session = runSession(after);
    const back = losePower(session.after, undefined, [...changes, ...session.changes]);
    expect(dataSetAt(filesOf(back).fileStat, STAGING)).toBe('restored');
    expect(sizeOf(filesOf(back).fileStat, ADDED_ENTRY)).toBe(ADDED_ENTRY_SIZE);
    // A name that is taken again is never replaced.
    const taken: FileChange[] = [
      { kind: 'rename', from: DATA, to: STAGING },
      { kind: 'delete', path: MARKER, entries: [] },
    ];
    expect(losePower(back, VALID.length, taken)).toEqual(back);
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

    // A restore in the new runtime would swap `data/` under the old connection.
    const between = { ...interrupted(), openConnections: open.openConnections };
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
    expect(namesOf(automaticStepsOf(outcome))).toEqual(['open normally']);
    expect(outcome.started?.status.kind).toBe('ready');
  });
});
