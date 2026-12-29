/**
 * A whole restore from R0 to the open database, ended at any step, and the starts after it (#368,
 * ADR-0046 §9, ADR-0055). The states come from the real `runRestore` (`fake-device-restore.ts`), the
 * real start repair and the real leftover cleanup, and the points to end at from the steps they really
 * take. What follows several ends in a row, also in the repair itself, is in
 * `restore-recovery-crashes.test.ts`; this file adds everything before the marker, R10 and the
 * hand-over. Synthetic data.
 */
import { describe, expect, it, jest } from '@jest/globals';
import type { DeviceId, MigratedDatabase, SyncDatabase } from '@nordbrise/home-core';

import {
  runDeviceRestore,
  type DeviceRestoreRun,
  type DeviceRestoreStart,
} from '../../../test-support/fake-device-restore';
import {
  ADDED_ENTRY,
  createDeviceState,
  DEVICE_NOW,
  endProcess,
  expectedData,
  filesOf,
  foldersIn,
  has,
  losePower,
  markerText,
  openedIn,
  reloadRuntime,
  runSession,
  startApp,
  type AppStartOutcome,
  type DeviceState,
  type DeviceStep,
  type FileChange,
} from '../../../test-support/fake-restore-device';
import {
  CHECK_STARTED,
  DATA,
  DISCARD,
  doc,
  ENTRY_IDS,
  FAILED,
  MARKER,
  markerFor,
  PENDING,
  PREVIOUS,
  real,
  ROLLBACK,
  SAFETY,
  setUpRestore,
  STAGING,
  startUpRow,
} from '../../../test-support/fake-restore-swap';
import { createFakeRuntimeCountProcess } from '../../../test-support/fake-runtime-count';

jest.mock('@nordbrise/home-core', () => ({
  ...jest.requireActual<typeof import('@nordbrise/home-core')>('@nordbrise/home-core'),
  setUpConnection: () => undefined,
  runMigrations: (database: SyncDatabase) => ({
    fromVersion: 2,
    toVersion: 2,
    appliedVersions: [],
    snapshotPath: null,
    database: database as MigratedDatabase,
  }),
  ensureDeviceId: () => '019a0000-0000-7000-8000-0000000000aa' as DeviceId,
}));

const { old: OLD, restored: RESTORED } = ENTRY_IDS;
/** What a restore before this one replaced; R0 sets it aside. */
const EARLIER = 'data of an earlier restore';
const SECOND_CONNECTION = 'a second connection to home.db';

const PARTIAL = `${MARKER}.partial`;
const DAMAGED = `data.damaged-${DEVICE_NOW}`;
const KEPT = `backups/safety/kept-${DEVICE_NOW}.zip`;
/** The names that ask for a repair at the start (ADR-0046 §1), next to `data/`. */
const REPAIR_NAMES = [MARKER, ROLLBACK, PREVIOUS, FAILED, CHECK_STARTED];
/** What no restore may leave behind once the cleanup has run. */
const LEFTOVERS = [
  ...REPAIR_NAMES,
  PARTIAL,
  STAGING,
  DISCARD,
  PENDING,
  `${PENDING}.partial`,
  doc('backup-work'),
];

type Way = DeviceRestoreStart & { readonly safety?: 'zip' | 'folder' };

const failsAt = (name: string): Way => ({ fails: (step) => step.name === name });

/** The ways a restore can go, besides its end. */
const WAYS: readonly (readonly [string, Way])[] = [
  ['a ZIP as safety backup', {}],
  ['restored from safety.zip', { source: 'safety-zip' }],
  ['a connection only for the safety backup', { live: 'reopened' }],
  ['the folder fallback', { live: 'unreadable', safety: 'folder' }],
  ['the check fails', { checkPasses: false }],
  [
    'the check fails after the folder fallback',
    { checkPasses: false, live: 'unreadable', safety: 'folder' },
  ],
  ['data/ cannot be renamed', failsAt('rename data data.previous')],
  [
    'data/ cannot be renamed, and home.db is deleted last',
    { ...failsAt('rename data data.previous'), deletesFirst: 'files' },
  ],
  ['restore-staging/ cannot be renamed', failsAt('rename restore-staging data')],
  ['the safety backup fails', failsAt('write backups/safety/pending.zip.partial 2/2')],
  ['the marker cannot be written', failsAt('write restore.json.partial 2/2')],
];

/** The app is open on the old data, next to an older safety.zip and what an earlier restore replaced. */
async function openApp(): Promise<AppStartOutcome> {
  const state = createDeviceState((files) => {
    setUpRestore(files);
    for (const path of [MARKER, STAGING, PENDING]) files.fileStat.remove(real(path));
    files.fileStat.addFile(real(`${DISCARD}/home.db`), 33);
    files.fileStat.setTag(real(DISCARD), { id: EARLIER, used: true });
  }, '');
  return startApp(state);
}

async function restore({ safety = 'zip', ...start }: Way = {}): Promise<DeviceRestoreRun> {
  const { after } = await openApp();
  const isOpen = (start.live ?? 'held') === 'held';
  const running = { ...after, openConnections: isOpen ? 1 : 0 };
  return runDeviceRestore(running, markerFor(safety), start);
}

/** The steps after which something is different, or at which a reload can fall into the run. */
const isPoint = ({ changes, waits }: DeviceStep): boolean => changes || waits;

const below = (state: DeviceState, path: string) =>
  state.files.filter(([entry]) => entry === real(path) || entry.startsWith(`${real(path)}/`));
const textOf = (state: DeviceState, path: string) => filesOf(state).fileStat.textAt(real(path));
const present = (state: DeviceState, paths: readonly string[]): string[] =>
  paths.filter((path) => has(state, path));

/** Runs `check` once for each different state in `states`. */
async function forEachState<T extends { readonly after: DeviceState }>(
  ends: readonly T[],
  statesOf: (end: T) => readonly DeviceState[],
  check: (state: DeviceState, end: T) => Promise<void>,
): Promise<void> {
  const seen = new Set<string>();
  for (const end of ends) {
    for (const state of statesOf(end)) {
      const key = JSON.stringify(state);
      if (seen.has(key)) continue;
      seen.add(key);
      await check(state, end);
    }
  }
}

/** After the end of the process, and after a power loss that cuts the marker short. */
const restartsOf = ({ after }: { readonly after: DeviceState }): DeviceState[] => {
  const { length } = markerText(markerFor('folder'));
  return [endProcess(after), ...[0, 100, length - 4].map((kept) => losePower(after, kept))];
};

/**
 * The next start of `state`, the cleanup and one more start: `data` is open and whole, nothing the app
 * has used is gone, the start says what happened, and nothing of the restore is left in the way.
 */
async function expectNextStart(state: DeviceState, data: string): Promise<void> {
  const wasNeeded = present(state, REPAIR_NAMES).length > 0;
  const isReadable = [markerText(markerFor('zip')), markerText(markerFor('folder'))].includes(
    textOf(state, MARKER) ?? '',
  );

  const next = await startApp(state);

  expect(next.violations).toEqual([]);
  expect(next.started?.status.kind).toBe('ready');
  expect(next.after).toMatchObject({ latchHeld: false, openConnections: 1, guard: null });
  expect(openedIn(next.after)).toBe(data);
  expect(foldersIn(next.after).sort()).toEqual(foldersIn(state).sort());
  expect(next.automatic === null).toBe(!wasNeeded);
  if (isReadable) {
    expect(next.automatic?.status).toBe(data === RESTORED ? 'restored' : 'undone');
  } else {
    // Without a readable marker no start may claim that the restore passed.
    expect(next.automatic?.status).not.toBe('restored');
  }

  const cleaned = runSession(next.after, { adds: null }).after;
  expect(present(cleaned, LEFTOVERS)).toEqual([]);
  expect(openedIn(cleaned)).toBe(data);
  expect(foldersIn(cleaned)).toEqual(expect.arrayContaining([OLD, EARLIER]));
  const second = await startApp(endProcess(cleaned));
  expect([second.automatic, second.violations, openedIn(second.after)]).toEqual([null, [], data]);
}

/** Every end of `way`: whole, and before and after each step. */
async function everyEndOf(way: Way): Promise<DeviceRestoreRun[]> {
  const whole = await restore(way);
  const ends = [whole];
  for (const { index } of whole.steps.filter(isPoint)) {
    for (const when of ['before', 'after'] as const) {
      const ended = await restore({
        ...way,
        endsAt: (step) => (step.index === index ? when : null),
      });
      expect(ended.ended).toBe(true);
      ends.push(ended);
    }
  }
  return ends;
}

/** expo-sqlite closes every connection with the runtime, or none. */
const reloadsOf = ({ after }: DeviceRestoreRun): DeviceState[] => [
  after,
  { ...after, openConnections: 0 },
];

/**
 * A reload after `run`. If the start needs a repair and the latch is held, it changes nothing; returns
 * whether that was so. Else it opens the right data once and moves no `data/` under an open connection.
 */
async function expectReload(state: DeviceState, run: DeviceRestoreRun): Promise<boolean> {
  const next = await startApp(state, { retries: true });
  const isLocked = state.latchHeld && next.automatic !== null;
  if (isLocked) {
    expect(next.after).toEqual(state);
    expect(next.started?.status).toMatchObject({ kind: 'failed', restartRequired: true });
    expect(next.started?.connection).toBeNull();
    expect([next.changes, next.violations]).toEqual([[], []]);
    return true;
  }
  expect(next.started?.status.kind).toBe('ready');
  expect(next.after.openConnections).toBe(state.openConnections + 1);
  expect(openedIn(next.after)).toBe(expectedData(run));
  // The gap of ADR-0046: nothing knows about the app's own connection. At most one more is opened.
  const isOpen = state.openConnections > 0;
  expect(next.violations).toEqual(isOpen ? [SECOND_CONNECTION] : []);
  // From R10 on, a connection that could not be closed is never in that gap: a name was left for it.
  // Before the marker the one of R8 is: nothing was renamed, and nothing is after the reload.
  const { outcome } = run;
  const isStray = isOpen && outcome !== null && run.started?.status.kind !== 'ready';
  if (isStray) expect(outcome).toMatchObject({ cause: 'safety-backup-connection' });
  return false;
}

describe('the app ends at any step from R0 to the open database', () => {
  it.each(WAYS)('%s: the next start opens the old or the restored data', async (_label, way) => {
    const running = (await openApp()).after;
    const ends = await everyEndOf(way);
    for (const { violations } of ends) expect(violations).toEqual([]);
    expect(ends[0]?.locksHeld).toBe(false);
    // Only where JavaScript waits can a reload fall into the run.
    const waiting = ends.filter(({ ended, steps }) => ended && steps.at(-1)?.waits === true);
    await forEachState(waiting, reloadsOf, async (state, run) => {
      await expectReload(state, run);
    });

    await forEachState(ends, restartsOf, async (state, end) => {
      await expectNextStart(state, expectedData(end));
      if (present(state, [...REPAIR_NAMES, DISCARD]).length > 0) return;
      if (expectedData(end) === RESTORED) return;
      // Before the marker or after the undo: the user's data and the older safety backup as they were.
      expect(below(state, DATA)).toEqual(below(running, DATA));
      expect(below(state, SAFETY)).toEqual(below(running, SAFETY));
    });
  });

  it('meets every step of ADR-0012 §4, and both kinds of end', async () => {
    const names = (await restore()).steps.filter(isPoint).map(({ name }) => name);
    const order = [
      `rename data.discard ${DAMAGED}`,
      'create restore-staging',
      'rename backups/safety/pending.zip.partial backups/safety/pending.zip',
      'delete backup-work',
      'acquire latch',
      'create restore.json.partial',
      'rename restore.json.partial restore.json',
      'close',
      'rename data data.previous',
      'rename restore-staging data',
      'create restore-check.started',
      'open',
      'quick check',
      'sync number',
      'rename data.previous data.discard',
      'rename backups/safety/pending.zip backups/safety/safety.zip',
      'delete restore.json',
      'delete restore-check.started',
      'release latch',
    ];
    // The first `acquire latch` is the look in R0.
    const last = names.map((name, index) => (order.includes(name) ? index : -1));
    const met = last.filter((index) => index >= 0).map((index) => names[index]);
    expect(met.slice(0, 2)).toEqual(['acquire latch', 'release latch']);
    expect(met.slice(2)).toEqual(order);
  });

  it('meets a restore-staging/ that is half deleted, with and without home.db', async () => {
    const inStaging = new Set<string>();
    for (const deletesFirst of ['database', 'files'] as const) {
      const way = { ...failsAt('rename data data.previous'), deletesFirst };
      const { steps } = await restore(way);
      const deletes = steps.filter(({ name }) => name.startsWith('delete restore-staging'));
      expect(deletes).toHaveLength(4);
      for (const { index } of deletes) {
        const { after } = await restore({
          ...way,
          endsAt: (step) => (step.index === index ? 'after' : null),
        });
        const isWhole = below(after, `${STAGING}/home.db`).length > 0;
        inStaging.add(has(after, STAGING) ? `home.db: ${String(isWhole)}` : 'gone');
        expect(has(after, MARKER)).toBe(false);
      }
    }
    expect(inStaging).toEqual(new Set(['home.db: true', 'home.db: false', 'gone']));
  });
});

describe('what a start and its cleanup leave of a restore', () => {
  const endsAfter = (name: string): Way => ({
    endsAt: (step) => (step.name === name ? 'after' : null),
  });

  it('undoes a restore that ended between the marker and the first rename, and keeps both copies', async () => {
    for (const last of ['rename restore.json.partial restore.json', 'close']) {
      const { after } = await restore(endsAfter(last));

      const next = await startApp(endProcess(after));

      // R0 took the name for the earlier data, so this folder gets the next one.
      expect(next.automatic?.status).toBe('undone');
      const aside = doc(`data.damaged-${DEVICE_NOW + 1}`);
      expect(filesOf(next.after).fileStat.tagAt(real(aside)).id).toBe(RESTORED);
      const { after: cleaned } = runSession(next.after, { adds: null });
      expect(filesOf(cleaned).fileStat.tagAt(real(doc(KEPT))).id).toBe(ENTRY_IDS.pending);
      expect(filesOf(cleaned).fileStat.tagAt(real(SAFETY)).id).toBe(ENTRY_IDS.safety);
      expect(foldersIn(cleaned).sort()).toEqual([EARLIER, OLD, RESTORED].sort());
    }
  });

  it('sets the replaced data aside after a restore that passed', async () => {
    const { after, outcome } = await restore();
    expect(outcome?.status).toBe('restored');
    expect(filesOf(after).fileStat.tagAt(real(DISCARD)).id).toBe(OLD);

    const { after: cleaned } = runSession(after, { adds: null });

    const aside = doc(`data.damaged-${DEVICE_NOW + 1}`);
    expect(filesOf(cleaned).fileStat.tagAt(real(aside)).id).toBe(OLD);
    expect(has(cleaned, DISCARD)).toBe(false);
  });

  it('opens the data also if the app ends between the last marker, the start and the latch', async () => {
    const undo = failsAt('rename data data.previous');
    for (const [way, first, data] of [
      [{}, 'delete restore.json', RESTORED],
      [undo, 'delete restore.json', OLD],
      [{ checkPasses: false }, 'delete restore-rollback.json', OLD],
    ] as const) {
      const names = (await restore(way)).steps.filter(isPoint).map(({ name }) => name);
      const from = names.indexOf(first);
      const tail = names.slice(from);
      expect(tail.at(-1)).toBe('release latch');
      expect(tail.includes('open normally')).toBe(data === OLD);
      for (const [offset] of tail.entries()) {
        let left = names.slice(0, from + offset + 1).length;
        const { after } = await restore({
          ...way,
          endsAt: (step) => (isPoint(step) && (left -= 1) === 0 ? 'after' : null),
        });
        await expectNextStart(endProcess(after), data);
      }
    }
  });
});

/** Every single fault of the whole restore, alone and with a connection that cannot be closed. */
async function everyFaultOf(way: Way): Promise<DeviceRestoreRun[]> {
  const whole = await restore(way);
  const runs: DeviceRestoreRun[] = [];
  for (const { index, name } of whole.steps.filter(isPoint)) {
    // An open that throws has closed its connection again: the contract of both ports.
    const landings = name.startsWith('open') ? [true] : [true, 'landed' as const];
    for (const failure of landings) {
      for (const staysOpen of ['none', 'any', 'R12'] as const) {
        let isR12 = false;
        const run = await restore({
          ...way,
          fails: (step) => {
            isR12 ||= step.name === 'open';
            if (step.index === index) return failure;
            if (step.name !== 'close') return way.fails?.(step) ?? false;
            return staysOpen === 'any' || (staysOpen === 'R12' && isR12);
          },
        });
        runs.push(run);
      }
    }
  }
  return runs;
}

describe('a step fails, then the runtime is reloaded or the process ends', () => {
  it.each(WAYS.filter(([, { fails }]) => fails === undefined))(
    '%s: a reload opens and renames nothing while the latch is held, a restart goes on',
    async (_label, way) => {
      const runs = await everyFaultOf(way);
      const reloaded = new Set<string>();
      for (const { violations, locksHeld } of runs) {
        expect([violations, locksHeld]).toEqual([[], false]);
      }
      await forEachState(runs, reloadsOf, async (state, run) => {
        reloaded.add((await expectReload(state, run)) ? 'locked' : 'opened');
      });
      expect(reloaded).toEqual(new Set(['locked', 'opened']));

      await forEachState(
        runs,
        ({ after }) => [endProcess(after), losePower(after)],
        (state, run) => expectNextStart(state, expectedData(run)),
      );
    },
  );

  it.each<[string, Way, string, string, string]>([
    ['R10', failsAt('close'), 'live-connection', OLD, 'undone'],
    [
      'the rollback',
      {
        checkPasses: false,
        fails: ({ name, index }) => name === 'close' && index > 0,
        live: 'unreadable',
        safety: 'folder',
      },
      'rollback-close',
      OLD,
      'undone',
    ],
    [
      'P1',
      {
        live: 'unreadable',
        safety: 'folder',
        fails: ({ name }) => name === 'close' || name.startsWith('rename data.previous '),
      },
      'P1',
      RESTORED,
      'restored',
    ],
  ])(
    'a connection not shown closed in %s: no reload touches anything, a restart goes on',
    async (_label, way, cause, data, status) => {
      const run = await restore(way);
      expect(run.outcome).toMatchObject({ status: 'restart-required', cause });
      expect(run.after).toMatchObject({ latchHeld: true, openConnections: 1 });
      if (cause === 'live-connection') {
        expect(run.steps.map(({ name }) => name)).not.toContain('rename data data.previous');
        expect(present(run.after, [MARKER, DATA, STAGING])).toHaveLength(3);
      }

      for (const openConnections of [1, 0]) {
        let state: DeviceState = { ...run.after, openConnections };
        for (let reload = 0; reload < 5; reload += 1) {
          const next = await startApp(state, { retries: true });
          expect([next.after, next.changes, next.violations]).toEqual([state, [], []]);
          expect(next.started?.connection).toBeNull();
          state = reloadRuntime(next);
        }
        const next = await startApp(endProcess(state));
        expect(next.automatic?.status).toBe(status);
        await expectNextStart(endProcess(state), data);
      }
    },
  );

  // Accepted in ADR-0046 (addendum on #485): before the marker no name leads to the latch.
  it.each([
    ['R8 fails', 'write backups/safety/pending.zip.partial 2/2'],
    ['R9 fails', 'create restore.json.partial'],
  ])(
    'the connection of R8 is not shown closed after %s: a reload opens the old data once more and renames nothing',
    async (_label, failing) => {
      const process = createFakeRuntimeCountProcess();
      const running = (await openApp()).after;
      const run = await restore({
        live: 'reopened',
        fails: ({ name }) => name === 'close' || name === failing,
        loadRuntimeCount: process.load,
      });
      expect(run.outcome).toMatchObject({
        status: 'restart-required',
        cause: 'safety-backup-connection',
      });
      expect(run.after).toMatchObject({ latchHeld: false, openConnections: 1 });
      expect(present(run.after, REPAIR_NAMES)).toEqual([]);
      expect(below(run.after, DATA)).toEqual(below(running, DATA));

      process.reload();
      const next = await startApp(run.after, { retries: true });

      expect([next.automatic, next.started?.status.kind]).toEqual([null, 'ready']);
      expect(next.steps.map(({ name }) => name)).toEqual(['open normally']);
      expect(next.violations).toEqual([SECOND_CONNECTION]);
      expect(next.after.openConnections).toBe(2);
      expect(next.changes).toEqual([]);
      expect(openedIn(next.after)).toBe(OLD);
      expect(below(next.after, DATA)).toEqual(below(running, DATA));

      const refused = await runDeviceRestore(next.after, markerFor('zip'), {
        loadRuntimeCount: process.load,
      });
      expect(refused.outcome).toEqual({ status: 'refused', reason: 'earlier-runtime' });
      expect([refused.steps, refused.after]).toEqual([[], next.after]);

      await expectNextStart(endProcess(next.after), OLD);
    },
  );
});

describe('a restore in a new runtime of the same process', () => {
  it.each(['closes', 'leaves-it-open'] as const)(
    'asks for a restart and changes nothing, if expo-sqlite %s the old connection',
    async (ownHandle) => {
      const process = createFakeRuntimeCountProcess();
      const first = await openApp();
      process.reload();
      const second = await startApp(reloadRuntime(first, ownHandle));
      expect(second.after.openConnections).toBe(ownHandle === 'closes' ? 1 : 2);

      const refused = await runDeviceRestore(second.after, markerFor('zip'), {
        loadRuntimeCount: process.load,
      });

      expect(refused.outcome).toEqual({ status: 'refused', reason: 'earlier-runtime' });
      expect([refused.steps, refused.violations, refused.locksHeld]).toEqual([[], [], false]);
      expect(refused.after).toEqual(second.after);

      process.restart();
      const third = await startApp(endProcess(refused.after));
      const passed = await runDeviceRestore(third.after, markerFor('zip'), {
        loadRuntimeCount: process.load,
      });
      expect([passed.outcome?.status, passed.violations]).toEqual(['restored', []]);
    },
  );
});

describe('a power loss undoes changes of the whole restore, after new entries', () => {
  /** One change, two of them, and every last part: what a disk that writes in order would lose. */
  function lossesOf(changes: readonly FileChange[]): FileChange[][] {
    const pairs = changes.flatMap((one, index) =>
      changes.slice(index + 1).map((other): FileChange[] => [one, other]),
    );
    const lastParts = changes.map((_change, index) => changes.slice(index));
    return [...changes.map((change) => [change]), ...pairs, ...lastParts];
  }

  it.each(WAYS.slice(0, 6))('%s: no entry is lost, and no data set', async (_label, way) => {
    const run = await restore(way);
    const data = expectedData(run);
    const used = runSession(endProcess(run.after));
    const changes = [...run.changes, ...used.changes];
    expect(changes.some(({ kind }) => kind === 'rename')).toBe(true);
    const inFolder = ADDED_ENTRY.slice(DATA.length);
    const copies = (state: DeviceState): string[] =>
      state.files.map(([path]) => path).filter((path) => path.endsWith(inFolder));

    for (const lost of lossesOf(changes)) {
      for (const length of [undefined, Number.MAX_SAFE_INTEGER]) {
        const state = losePower(used.after, length, lost);

        const next = await startApp(state, { retries: true });

        expect(next.violations).toEqual([]);
        expect(next.started?.status.kind).toBe('ready');
        const cleaned = runSession(next.after, { adds: null }).after;
        expect(foldersIn(cleaned)).toEqual(expect.arrayContaining([OLD, EARLIER]));
        expect(copies(cleaned)).toHaveLength(1);
        // Case E of ADR-0055: no marker names the restore any more, so its data is set aside whole.
        const isUnmarked = has(state, STAGING) && startUpRow(filesOf(state).fileStat) === 'normal';
        if (isUnmarked) {
          expect(openedIn(cleaned)).toBe(OLD);
        } else {
          expect([openedIn(cleaned), has(cleaned, ADDED_ENTRY)]).toEqual([data, true]);
        }
      }
    }
  });
});
