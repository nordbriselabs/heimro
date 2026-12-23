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

import type { RestoreMarkerReading } from '../../../services/backup/restore-marker';
import { MAX_UNFINISHED_RECOVERIES } from '../../../services/backup/restore-recovery-guard';
import { guardRecord } from '../../../test-support/fake-guard-file';
import {
  createDeviceState,
  DEVICE_BUILD,
  endProcess,
  filesOf,
  reloadRuntime,
  startApp,
  type AppStart,
  type AppStartOutcome,
  type DeviceState,
  type DeviceStep,
  type EndsAt,
} from '../../../test-support/fake-restore-device';
import {
  CHECK_STARTED,
  DATA,
  dataSetAt,
  expectCompleteData,
  MARKER,
  markerFor,
  PREVIOUS,
  real,
  ROLLBACK,
  setUpRestore,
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

const VALID: RestoreMarkerReading = { status: 'valid', marker: markerFor('zip') };
const FOLDER: RestoreMarkerReading = { status: 'valid', marker: markerFor('folder') };
const UNREADABLE: RestoreMarkerReading = { status: 'unreadable', reason: 'syntax' };

/** What an interrupted restore left, by the row of the start-up table (ADR-0012 §5). */
const interruptedAt: Readonly<Record<string, (files: FakeSwapFiles) => void>> = {
  R11: (files) => void setUpRestore(files),
  'R11-second': (files) => {
    setUpRestore(files);
    files.rename(DATA, PREVIOUS);
  },
  R12: (files) => {
    setUpRestore(files);
    files.rename(DATA, PREVIOUS);
    files.rename(STAGING, DATA);
  },
  'finish-pass': (files) => {
    setUpRestore(files);
    files.removeDirectory(DATA);
    files.rename(STAGING, DATA);
  },
};

const interrupted = (row = 'R11', marker: RestoreMarkerReading = VALID): DeviceState => {
  const arrange = interruptedAt[row];
  if (arrange === undefined) throw new Error(`test: no row ${row}`);
  return createDeviceState(arrange, marker);
};

const rowOf = (state: DeviceState): StartUpRow => startUpRow(filesOf(state).fileStat);
const dataOf = (state: DeviceState) => dataSetAt(filesOf(state).fileStat, DATA);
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
function expectSafe(outcome: AppStartOutcome): void {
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

describe('the app ends at any step, any number of times', () => {
  /** What a start may meet besides its end: each is one way a step can go wrong on the device. */
  const conditions: readonly AppStart[] = [
    {},
    { checkPasses: false },
    { checkPasses: false, fails: ({ name }) => name === 'close' },
    { fails: ({ name }) => name === 'guard create' },
    { fails: ({ name }) => name === 'guard remove' },
    { fails: ({ name }) => name === 'release latch' },
  ];

  /**
   * Every state the starts can reach from `roots`: from each state, a start under each condition,
   * ended after each step that changes something, and reloaded wherever a reload can fall. A state
   * seen before is not run again, so sequences of any length are covered, not only up to a depth.
   */
  async function reachableFrom(roots: readonly DeviceState[]): Promise<readonly DeviceState[]> {
    const seen = new Map<string, DeviceState>();
    const add = (state: DeviceState): void => {
      const key = JSON.stringify(state);
      if (!seen.has(key)) seen.set(key, state);
    };
    roots.forEach(add);
    // A `Map` also visits what is added while it is iterated.
    for (const state of seen.values()) {
      for (const condition of conditions) {
        const start = { ...condition, retries: true };
        const whole = await startApp(state, start);
        const untried = await startApp(state, condition);
        for (const outcome of [whole, untried]) {
          expectSafe(outcome);
          if (state.latchHeld && outcome.automatic !== null) {
            // The guard file may differ here: some conditions make putting it back fail.
            expectNothingTouched(outcome, { ...state, guard: outcome.after.guard });
          }
          add(endProcess(outcome.after));
          add(reloadRuntime(outcome));
        }
        for (const { index, changes, waits } of whole.steps) {
          if (!changes && !waits) continue;
          const ended = await startApp(state, { ...start, endsAt: endsAtIndex(index, 'after') });
          expectSafe(ended);
          add(endProcess(ended.after));
          if (waits) add(reloadRuntime(ended));
        }
      }
    }
    return [...seen.values()];
  }

  const everyRow: readonly StartUpRow[] = [
    'R11',
    'R11-second',
    'R12',
    'finish-pass',
    'rollback-first',
    'rollback-second',
    'rollback-finish',
    'normal',
  ];

  it.each<[string, readonly DeviceState[]]>([
    ['with a ZIP as safety backup', [interrupted()]],
    [
      'after the folder fallback',
      [createDeviceState((files) => void setUpRestore(files, { safety: 'folder' }), FOLDER)],
    ],
    [
      'with an unreadable marker',
      ['R11', 'R11-second', 'R12', 'finish-pass'].map((row) => interrupted(row, UNREADABLE)),
    ],
  ])(
    '%s: the data stays complete, and the app is usable in the end',
    async (_label, roots) => {
      const states = await reachableFrom(roots);

      for (const state of states) await expectUsableAfter(state);

      // The search reached what it is about: every row, the limit, and an open connection.
      expect(new Set(states.map(rowOf))).toEqual(new Set(everyRow));
      const guards = new Set(states.map(({ guard }) => guard));
      expect(guards).toContain(guardRecord(DEVICE_BUILD, MAX_UNFINISHED_RECOVERIES));
      expect(guards).toContain('');
      expect(states.some(({ latchHeld }) => latchHeld)).toBe(true);
      // Thousands of starts: about 3 seconds here, more on a slow machine.
    },
    60_000,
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

describe('the fake device', () => {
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
