/**
 * The app stays closed while the data that wins cannot get to `data/` (ADR-0056, cases 1 to 3c). Case 3d
 * is in `restore-recovery-crashes.test.ts`.
 *
 * The states come from the real swap: every end of every restore, and every selection of its changes a
 * power loss can take back (`restore-ends.ts`). What wins in a state is said here by the rule of ADR-0055
 * §3, not asked from the code. Many ends lead to the same state, so each state is tried once.
 */
import { beforeAll, describe, expect, it } from '@jest/globals';

import { findSafetyBackups } from '../../../services/backup/safety-backup-copy';
import { findSupportDataSources } from '../../../services/backup/support-data-sources';
import {
  endProcess,
  expectedData,
  filesOf,
  foldersIn,
  has,
  losePower,
  openedIn,
  pathOf,
  runSession,
  startApp,
  type AppStart,
  type AppStartOutcome,
  type DeviceState,
  type DeviceStep,
  type FileChange,
} from '../../../test-support/fake-restore-device';
import {
  DATA,
  DISCARD,
  doc,
  DOCUMENT,
  ENTRY_IDS,
  FAILED,
  leftoverFilesOf,
  MARKER,
  PREVIOUS,
  real,
  ROLLBACK,
  STAGING,
} from '../../../test-support/fake-restore-swap';
import {
  BACKUPS,
  copiesOf,
  endsAtIndex,
  everyEndOf,
  expectKept,
  expectOpens,
  isUnmarkedStaging,
  mayHoldEntries,
  nextStart,
  selectionsOf,
  swaps,
  zipsIn,
} from '../../../test-support/restore-ends';

const { old: OLD, restored: RESTORED } = ENTRY_IDS;

/** An entry of the user that is in the folder that wins before the first closed start. */
const ENTRY_IN_FOLDER = '/files/photo/0194f3a2-7c1e-7abc-8def-0123456789b2.jpg';
const ENTRY = `${DATA}${ENTRY_IN_FOLDER}`;

const hasNumber = (state: DeviceState, folder: string): boolean =>
  filesOf(state).fileStat.tagAt(real(`${folder}/home.db`)).restoreNumber !== undefined;

/** Whether the staging has a number, and something makes a start repair, so that it wins. */
const stagingWins = (state: DeviceState): boolean =>
  hasNumber(state, STAGING) &&
  (!has(state, DATA) || [MARKER, ROLLBACK, PREVIOUS, FAILED].some((path) => has(state, path)));

/** Whether the old data in `data.previous/` wins. */
const previousWins = (state: DeviceState): boolean =>
  has(state, PREVIOUS) && !hasNumber(state, DATA) && !hasNumber(state, STAGING);

interface Case {
  /** Its number in ADR-0056. */
  readonly id: string;
  readonly label: string;
  /** The folder that cannot be renamed. */
  readonly stuck: string;
  /** The step of the repair that fails for it. */
  readonly step: string;
  /** The data that wins, and the name it is under. */
  readonly data: string;
  readonly folder: string;
  readonly matches: (state: DeviceState) => boolean;
  /** The restores in `swaps` that never lead to it, wherever they end. */
  readonly never: readonly string[];
}

const NO_SWAP = 'data/ cannot be renamed';
/** Restores that never give the restored data a number. */
const NO_NUMBER = [NO_SWAP, 'the check fails', 'restore-staging/ cannot be renamed'];

const CASES: readonly Case[] = [
  {
    id: '1',
    label: 'data/ with unchecked data is stuck',
    stuck: 'data',
    step: 'data-aside',
    data: OLD,
    folder: PREVIOUS,
    matches: (state) => previousWins(state) && has(state, DATA),
    never: [NO_SWAP],
  },
  {
    id: '2',
    label: 'data.previous/ is stuck',
    stuck: 'data.previous',
    step: 'previous-to-data',
    data: OLD,
    folder: PREVIOUS,
    matches: previousWins,
    never: [],
  },
  {
    id: '3a',
    label: 'restore-staging/ with a number is stuck',
    stuck: 'restore-staging',
    step: 'staging-to-data',
    data: RESTORED,
    folder: STAGING,
    matches: stagingWins,
    never: NO_NUMBER,
  },
  {
    id: '3b',
    label: 'data/ makes no room for a restore-staging/ with a number',
    stuck: 'data',
    step: 'data-aside',
    data: RESTORED,
    folder: STAGING,
    matches: (state) => stagingWins(state) && has(state, DATA),
    never: NO_NUMBER,
  },
  {
    id: '3c',
    label: 'data.discard/ is the last data set and is stuck',
    stuck: 'data.discard',
    step: 'discard-to-data',
    data: OLD,
    folder: DISCARD,
    matches: (state) =>
      has(state, DISCARD) &&
      ![DATA, PREVIOUS].some((path) => has(state, path)) &&
      !hasNumber(state, STAGING),
    // The folder fallback gives the old data the name `data.damaged-<ms>/` at once.
    never: [...NO_NUMBER, 'the folder fallback', 'the number cannot be written'],
  },
];

/** The states of one case. */
interface Found {
  /** By their files without the ZIPs. */
  readonly states: Map<string, DeviceState>;
  /** The restores that lead to them, by their label in `swaps`. */
  readonly restores: Set<string>;
  /** Those of a restore with `safety: 'folder'`. */
  readonly afterFolderFallback: DeviceState[];
}

const foundFor = new Map<string, Found>(
  CASES.map(({ id }) => [id, { states: new Map(), restores: new Set(), afterFolderFallback: [] }]),
);

function foundIn(id: string): Found {
  const found = foundFor.get(id);
  if (found === undefined) throw new Error(`no case ${id}`);
  return found;
}

/**
 * What a power loss can take besides the unsynced changes after a restore that has passed: the synced
 * number, if the storage breaks its promise, and the whole restored folder (ADR-0055, remaining risks 3
 * and 4). Only then `data.discard/` can be the last data set.
 */
const STORAGE_LOSSES: readonly FileChange[] = [
  { kind: 'number', id: RESTORED },
  { kind: 'create', id: RESTORED },
];

/** `state` with `ENTRY` in the folder that wins. */
function withEntry(state: DeviceState, folder: string): DeviceState {
  const { fileStat } = filesOf(state);
  fileStat.addFile(real(`${folder}${ENTRY_IN_FOLDER}`), 9);
  return { ...state, files: fileStat.snapshot() };
}

/** Once for all tests: the search is the same for each case. */
beforeAll(async () => {
  for (const [label, setup, start] of swaps) {
    const seen = new Set<string>();
    const add = (state: DeviceState): void => {
      const key = JSON.stringify(state.files);
      if (seen.has(key)) return;
      seen.add(key);
      // Without the ZIPs, in which alone many states differ: a start that looks at one is a violation.
      const once = JSON.stringify(
        state.files.filter(([path]) => !path.startsWith(real(`${BACKUPS}/`))),
      );
      for (const { id, folder, matches } of CASES) {
        if (!matches(state)) continue;
        const { states, restores, afterFolderFallback } = foundIn(id);
        restores.add(label);
        if (states.has(once)) continue;
        const ready = withEntry(state, folder);
        states.set(once, ready);
        if (setup.safety === 'folder') afterFolderFallback.push(ready);
      }
    };
    const searched = new Set<string>();
    for (const { after, changes, outcome } of await everyEndOf(setup, start)) {
      const ends = [{ after, changes }];
      if (outcome?.status === 'restored' || outcome?.status === 'undone') {
        // The app was used, and its cleanup ran, before the power fails.
        const session = runSession(endProcess(after));
        ends.push({ after: session.after, changes: [...changes, ...session.changes] });
      }
      for (const end of ends) {
        add(endProcess(end.after));
        const key = JSON.stringify([end.after.files, end.changes]);
        if (searched.has(key)) continue;
        searched.add(key);
        const losses = expectedData(end) === RESTORED ? STORAGE_LOSSES : [];
        for (const lost of selectionsOf(end.changes)) {
          // The marker is whole or cut short.
          add(losePower(end.after, Number.POSITIVE_INFINITY, lost));
          add(losePower(end.after, undefined, lost));
          for (const loss of losses) add(losePower(end.after, undefined, [...lost, loss]));
        }
      }
    }
  }
}, 120_000);

describe.each(CASES)('case $id: $label', ({ id, stuck, step, data, folder, never }) => {
  const isStuck = ({ name }: DeviceStep): boolean => name.startsWith(`rename ${stuck} `);
  const statesFound = (): readonly DeviceState[] => {
    const states = [...foundIn(id).states.values()];
    expect(states.length).toBeGreaterThan(0);
    return states;
  };
  /**
   * One of the states for each set of folders and markers, whatever the markers say: that changes the
   * message only, and the test over three starts tries them all.
   */
  const layoutsFound = (): readonly DeviceState[] => {
    const layouts = new Map<string, DeviceState>();
    for (const state of statesFound()) {
      const entries = state.files.map((entry) =>
        [real(MARKER), real(ROLLBACK)].includes(entry[0]) ? entry[0] : entry,
      );
      const key = JSON.stringify(entries);
      if (!layouts.has(key)) layouts.set(key, state);
    }
    return [...layouts.values()];
  };

  /** The start ended with the message: it opened nothing, and named nothing to open next to. */
  function expectClosed({ started, steps, after }: AppStartOutcome): void {
    expect(started?.status).toMatchObject({ kind: 'failed', reason: 'restore-recovery-failed' });
    expect(started?.toleratedMarkers ?? []).toEqual([]);
    expect(after.openConnections).toBe(0);
    expect(steps.filter(({ name }) => name === 'open normally')).toEqual([]);
  }

  /** Without the fault, the data that wins opens with its entry, and no data folder is lost. */
  async function expectWinnerOpens(state: DeviceState): Promise<void> {
    const cleaned = await expectOpens(state, data);
    expect([has(cleaned, ENTRY), copiesOf(cleaned, ENTRY)]).toEqual([true, 1]);
  }

  /** The start `start` from `root`, whole and ended before and after each of its steps. */
  async function everyStartFrom(root: DeviceState, start: AppStart): Promise<AppStartOutcome[]> {
    const whole = await startApp(root, start);
    const starts = [whole];
    for (const { index, changes, waits } of whole.steps) {
      if (!changes && !waits) continue;
      for (const when of ['before', 'after'] as const) {
        starts.push(await startApp(root, { ...start, endsAt: endsAtIndex(index, when) }));
      }
    }
    for (const outcome of starts) expectKept(root, outcome);
    return starts;
  }

  /** The folder is stuck at this start: the app is closed, or the data that wins is open already. */
  async function startsClosed(state: DeviceState): Promise<boolean> {
    const outcome = await startApp(state, { fails: isStuck, retries: true });
    expectKept(state, outcome);
    if (outcome.started?.status.kind === 'ready') {
      expect(openedIn(outcome.after)).toBe(data);
      return false;
    }
    expectClosed(outcome);
    return true;
  }

  it('is reached from every restore that can lead to it', () => {
    const others = swaps.map(([label]) => label).filter((label) => !never.includes(label));
    expect([...foundIn(id).restores]).toEqual(others);
  });

  it('stays closed at every start and try, changes nothing more, and then opens the right data', async () => {
    for (const root of statesFound()) {
      let state = root;
      for (let count = 0; count < 3; count += 1) {
        const outcome = await startApp(state, { fails: isStuck, retries: true });
        expectKept(state, outcome);
        expectClosed(outcome);
        expect(outcome.automatic).toMatchObject({ status: 'failed', failure: step });
        expect(outcome.retry).toMatchObject({ status: 'failed', failure: step });
        // Only the first start may move something: a `data/` that makes room before the stuck rename.
        const mayMove = count === 0 && stuck !== 'data' && has(root, DATA);
        if (!mayMove) expect(outcome.after.files).toEqual(state.files);
        state = endProcess(outcome.after);
      }
      expect(pathOf(state.files, data)).toBe(real(folder));
      await expectWinnerOpens(state);
    }
  }, 60_000);

  it('the app ends at any step of a closed start: the same data wins', async () => {
    const roots = layoutsFound();
    const ends = new Map<string, DeviceState>();
    for (const root of roots) {
      for (const { after } of await everyStartFrom(root, { fails: isStuck, retries: true })) {
        const next = endProcess(after);
        ends.set(JSON.stringify(next), next);
      }
    }
    // At least the count of the guard file tells the ends of one root apart.
    expect(ends.size).toBeGreaterThan(roots.length);
    for (const state of ends.values()) {
      expect(await startsClosed(state)).toBe(true);
      await expectWinnerOpens(state);
    }
  }, 60_000);

  it('a power loss undoes any changes of a start, wherever it ended: the same data wins', async () => {
    let caseE = 0;
    let closed = 0;
    const undone = new Map<string, DeviceState>();
    for (const root of layoutsFound()) {
      let hasLanded = false;
      const starts = [
        // The rename lands but reports a failure.
        await startApp(root, {
          fails: (current) => {
            if (hasLanded || !isStuck(current)) return false;
            hasLanded = true;
            return 'landed';
          },
        }),
        // The folder can be renamed again.
        ...(await everyStartFrom(root, {})),
        // It is still stuck, but `data/` made room for it.
        await startApp(root, { fails: isStuck, retries: true }),
      ];
      expect(hasLanded).toBe(true);
      const folders = foldersIn(root).sort();
      for (const { after, changes } of starts) {
        for (const lost of [[], ...selectionsOf(changes)]) {
          const state = losePower(after, undefined, lost);
          expect(foldersIn(state).sort()).toEqual(folders);
          // Without the guard file, which only counts the starts that did not end: see the test above.
          undone.set(JSON.stringify(state.files), state);
        }
      }
    }
    for (const state of undone.values()) {
      if (isUnmarkedStaging(state) && openedIn(state) !== data) {
        // The limit in ADR-0056: both renames are undone, but not the delete of the last sign. The
        // other data opens, the entry is set aside whole, and the notice says so.
        caseE += 1;
        expect(await mayHoldEntries(state)).toBe(true);
        const { cleaned } = await nextStart(state);
        expect([has(cleaned, ENTRY), copiesOf(cleaned, ENTRY)]).toEqual([false, 1]);
        continue;
      }
      if (await startsClosed(state)) closed += 1;
      await expectWinnerOpens(state);
    }
    expect(closed).toBeGreaterThan(0);
    // Only a staging with a number can lose against a `data/` next to no sign of a restore.
    expect(caseE > 0).toBe(folder === STAGING);
  }, 120_000);
});

describe("the ways out after the folder fallback, safety: 'folder' (ADR-0056)", () => {
  const relative = (path: string): string => path.slice(DOCUMENT.length + 1);
  const statesOf = (id: string): readonly DeviceState[] => {
    const states = foundIn(id).afterFolderFallback;
    expect(states.length).toBeGreaterThan(0);
    return states;
  };

  it.each(CASES.filter(({ id }) => id !== '3c'))(
    'case $id: support data has every file of the folder that wins',
    ({ id, folder }) => {
      for (const state of statesOf(id)) {
        const files = filesOf(state);

        const { sources, missing } = findSupportDataSources(
          DOCUMENT,
          { ...files, listPossiblyIncomplete: files.list },
          { withSnapshots: false },
        );

        const inFolder = state.files
          .filter(([path, { type }]) => type === 'file' && path.startsWith(`${real(folder)}/`))
          .map(([path]) => path.slice(real(doc('')).length));
        expect(inFolder).toContain(`${relative(folder)}/home.db`);
        expect(inFolder).toContain(`${relative(folder)}${ENTRY_IN_FOLDER}`);
        expect(sources.map(({ name }) => name)).toEqual(expect.arrayContaining(inFolder));
        expect(missing).toEqual({ databaseFiles: 0, walFiles: 0, storedFiles: 0, folders: 0 });
      }
    },
  );

  it.each(CASES.filter(({ id }) => id !== '3c'))(
    'case $id: the earlier safety.zip is offered, and there is no other',
    ({ id }) => {
      for (const state of statesOf(id)) {
        const found = findSafetyBackups(leftoverFilesOf(filesOf(state)), ({ name }) => {
          throw new Error(name);
        });
        expect(found).toEqual(['safety']);
        expect(zipsIn(state)).toHaveLength(1);
      }
    },
  );
});
