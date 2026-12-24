/**
 * Manual backups between restores and power losses (ADR-0054, addendum of #402, "Tests for the
 * implementation"), on one fake device: the real swap, start repair, cleanup and backup, B1 to B9
 * (`fake-restore-device.ts`, `fake-device-backup.ts`). Without `fsync` a power loss can take back each
 * change on its own, so the tests take back every subset.
 *
 * After each one the app starts and makes two more backups. A backup may be gone then only if it was
 * made from the data that is open and everything in it is still there (`expectNothingLost`). Synthetic
 * data only.
 */
import { describe, expect, it } from '@jest/globals';

import {
  dataFilesIn,
  dataNumberIn,
  folderOf,
  intactBackupsIn,
  runDeviceBackup,
  zipOf,
  type DeviceBackup,
  type DeviceBackupRun,
  type DeviceBackupStart,
} from '../../../test-support/fake-device-backup';
import {
  ADDED_ENTRY,
  createDeviceState,
  endProcess,
  filesOf,
  losePower,
  runSession,
  runSwap,
  stageRestore,
  startApp,
  textOf,
  type DeviceState,
  type FileChange,
  type SwapRunOutcome,
  type SwapStart,
} from '../../../test-support/fake-restore-device';
import {
  CREATED_AT,
  DATA,
  doc,
  ENTRY_IDS,
  MARKER,
  markerFor,
  PENDING,
  real,
  setUpRestore,
  STAGING,
  startUpRow,
} from '../../../test-support/fake-restore-swap';
import { cutShortZip } from '../../../test-support/stored-zip';

const { old: OLD, restored: RESTORED } = ENTRY_IDS;
const SECOND = 'second restored data';
const SECOND_CREATED_AT = CREATED_AT + 86_400_000;
const FILES = `${DATA}/files/`;
/** The entry of the first session, as a stored file path. */
const FIRST_ENTRY = ADDED_ENTRY.slice(FILES.length);
const SECOND_ENTRY = 'photo/0194f3a2-7c1e-7abc-8def-0123456789b1.jpg';
/** A photo the user has and that later is missing on the device. */
const PHOTO = 'photo/0194f3a2-7c1e-7abc-8def-0123456789b2.jpg';

/** An app in use that was never restored. */
function usedDevice(): DeviceState {
  return createDeviceState((files) => {
    setUpRestore(files);
    for (const path of [STAGING, MARKER, PENDING]) files.fileStat.remove(real(path));
  }, '');
}

/** Changes the files of a device whose app is closed. */
function edit(
  state: DeviceState,
  change: (stat: ReturnType<typeof filesOf>['fileStat']) => void,
): DeviceState {
  const { fileStat } = filesOf(state);
  change(fileStat);
  return { ...state, files: fileStat.snapshot() };
}

const addPhoto = (state: DeviceState, path: string): DeviceState =>
  edit(state, (stat) => stat.addFile(real(FILES + path), 7));

/** A backup that has to end `done` without a warning. */
async function backUp(state: DeviceState, start: DeviceBackupStart): Promise<DeviceBackupRun> {
  const run = await runDeviceBackup(state, start);
  expect(run.outcome).toMatchObject({ status: 'done', value: { status: 'done', warnings: [] } });
  return run;
}

/** How one restore goes, and what the user adds after it. */
interface RestoreStart extends SwapStart {
  readonly id?: string;
  readonly createdAt?: number;
  readonly adds?: string;
}

/** A restore up to its end, on a closed app; the app then is in use with one more entry. */
async function restore(
  state: DeviceState,
  { id = RESTORED, createdAt = CREATED_AT, adds = ADDED_ENTRY, ...start }: RestoreStart = {},
): Promise<{ swap: SwapRunOutcome; after: DeviceState; changes: readonly FileChange[] }> {
  const marker = markerFor('zip', createdAt);
  const swap = await runSwap(stageRestore(state, marker, id), marker, start);
  expect(swap.violations).toEqual([]);
  const session = runSession(endProcess(swap.after), { adds });
  const changes = [...swap.changes, ...session.changes];
  return { swap, after: endProcess(session.after), changes };
}

/** The next start, which has to open the data, and its cleanup. */
async function open(state: DeviceState): Promise<DeviceState> {
  const start = await startApp(endProcess(state), { retries: true });
  expect(start.violations).toEqual([]);
  expect(start.started?.status.kind).toBe('ready');
  const { after } = runSession(endProcess(start.after), { adds: null });
  // Neither the start nor the cleanup deletes a backup that can be restored.
  expect(intactBackupsIn(after).sort()).toEqual(intactBackupsIn(state).sort());
  return endProcess(after);
}

/** Which data set `data/` is. */
const openedIn = (state: DeviceState) => filesOf(state).fileStat.tagAt(real(DATA)).id;

/** Case E of ADR-0055: nothing says that a restore was interrupted, so the older data opens. */
const isCaseE = (state: DeviceState): boolean => {
  const { fileStat } = filesOf(state);
  return fileStat.lstat(STAGING) !== null && startUpRow(fileStat) === 'normal';
};

/** The names of the folders in the document directory that hold the stored file `path`. */
const holdersOf = (state: DeviceState, path: string): string[] => {
  const suffix = `/files/${path}`;
  return state.files
    .filter(([stored]) => stored.endsWith(suffix))
    .map(([stored]) => stored.slice(real(doc('')).length, -suffix.length));
};

/** Every backup made in a test, by its tag. */
function known(...runs: readonly Pick<DeviceBackupRun, 'backup'>[]): Map<string, DeviceBackup> {
  return new Map(runs.map(({ backup }) => [backup.id, backup]));
}

/**
 * Every backup that could be restored in `before` and is gone in `after` was made from the data that is
 * open, and each file in it is still in `data/`.
 */
function expectNothingLost(
  before: DeviceState,
  after: DeviceState,
  backups: ReadonlyMap<string, DeviceBackup>,
): void {
  const left = intactBackupsIn(after);
  const files = dataFilesIn(after);
  for (const id of intactBackupsIn(before)) {
    if (left.includes(id)) continue;
    expect([id, backups.get(id)?.number]).toEqual([id, dataNumberIn(after)]);
    const missing = backups.get(id)?.files.filter((path) => !files.includes(path));
    expect([id, missing]).toEqual([id, []]);
  }
}

/**
 * Starts the app after a power loss and makes two more backups, none of which may cost anything.
 *
 * @returns the device after the first start, and after the second backup.
 */
async function goOn(
  state: DeviceState,
  backups: ReadonlyMap<string, DeviceBackup>,
  start: Omit<DeviceBackupStart, 'takenAt'> = {},
): Promise<{ opened: DeviceState; latest: DeviceState }> {
  const opened = await open(state);
  const all = new Map(backups);
  let latest = opened;
  const made: string[] = [];
  for (const takenAt of [9000, 9001]) {
    const run = await backUp(latest, { ...start, takenAt });
    expectNothingLost(latest, run.after, all);
    made.push(run.backup.id);
    // The second replaces the first, so the storage does not grow with each backup.
    expect(intactBackupsIn(run.after).filter((id) => made.includes(id))).toEqual([run.backup.id]);
    all.set(run.backup.id, run.backup);
    latest = await open(run.after);
  }
  return { opened, latest };
}

/** Every selection of `items`, the empty one first: lost changes, singly and together. */
function selectionsOf<T>(items: readonly T[]): T[][] {
  return items.reduce<T[][]>((sets, item) => [...sets, ...sets.map((set) => [...set, item])], [[]]);
}

/** The states among `states` that differ, by their files. */
function distinct(states: readonly DeviceState[]): DeviceState[] {
  return [...new Map(states.map((state) => [JSON.stringify(state.files), state])).values()];
}

describe('a power loss undoes any subset of the steps around B8', () => {
  /** An interrupted attempt and a backup cut short, which the cleanup of B1 deletes. */
  const ATTEMPT = 100;
  const CUT_SHORT = 200;

  /**
   * A device with a backup from before a restore, one that holds a photo missing now, one that can be
   * replaced but lost its final name, and two folders with nothing to restore. No `keep.mark` is left.
   */
  async function deviceWithEveryKind(mode: 'normal' | 'safe') {
    const beforeRestore = await backUp(usedDevice(), { takenAt: 1000 });
    const restored = await restore(await open(beforeRestore.after));
    const withPhoto = await backUp(addPhoto(restored.after, PHOTO), { takenAt: 2000, mode });
    const lost = edit(withPhoto.after, (stat) => stat.remove(real(FILES + PHOTO)));
    const own = await backUp(lost, { takenAt: 3000, mode, missingFiles: [PHOTO] });
    const state = edit(own.after, (stat) => {
      for (const takenAt of [1000, 2000]) stat.remove(real(`${folderOf(takenAt)}/keep.mark`));
      stat.move(real(zipOf(3000)), real(`${zipOf(3000)}.partial`));
      stat.addFile(real(`${folderOf(ATTEMPT)}/normal-mode.mark`), 0);
      stat.addTextFile(real(zipOf(CUT_SHORT)), textOf(cutShortZip()));
      if (mode === 'normal') stat.addFile(real(`${folderOf(CUT_SHORT)}/normal-mode.mark`), 0);
    });
    return { state, beforeRestore, withPhoto, own };
  }

  it.each(['normal', 'safe'] as const)(
    'and no backup is lost, also if the app ends at any step (%s mode)',
    async (mode) => {
      const { state, beforeRestore, withPhoto, own } = await deviceWithEveryKind(mode);
      const start = { mode, missingFiles: [PHOTO] };
      const whole = await backUp(state, { ...start, takenAt: 4000 });
      const kept = [beforeRestore.backup.id, withPhoto.backup.id];
      expect(intactBackupsIn(whole.after)).toEqual([...kept, whole.backup.id]);
      const backups = known(beforeRestore, withPhoto, own, whole);

      const ends = [whole];
      for (const { index, changes } of whole.steps) {
        if (!changes) continue;
        const endsAt = (step: { readonly index: number }) =>
          step.index === index ? ('after' as const) : null;
        const ended = await runDeviceBackup(state, { ...start, takenAt: 4000, endsAt });
        expect(ended.ended).toBe(true);
        ends.push(ended);
      }
      // The rename, both marks, and the folder that was replaced with all in it.
      const kinds = whole.changes.map(({ kind }) => kind);
      expect(kinds.filter((kind) => kind === 'rename')).toHaveLength(2);
      expect(
        whole.steps.filter(({ name }) => name.endsWith('/keep.mark') && /^create/.test(name)),
      ).toHaveLength(2);

      // What the cleanup of B1 did is lost as a whole or not at all.
      const b2 = whole.changes.findIndex(
        (change) => change.kind === 'create' && change.id === 'backups/manual/4000',
      );
      const cleanup = whole.changes.slice(0, b2);
      expect(cleanup.map(({ kind }) => kind)).toEqual(expect.arrayContaining(['rename', 'delete']));
      const states = distinct([
        ...ends.map(({ after }) => after),
        // An app that ended earlier is the same as one whose later changes are all lost.
        ...selectionsOf(whole.changes.slice(b2)).flatMap((lost) => [
          losePower(whole.after, undefined, lost),
          losePower(whole.after, undefined, [...cleanup, ...lost]),
        ]),
      ]);
      const seen = { newNamedAgain: 0, ownBack: 0, noneOfThisData: 0 };
      for (const lostPower of states) {
        const intact = intactBackupsIn(lostPower);
        expect(intact).toEqual(expect.arrayContaining(kept));
        const { fileStat } = filesOf(lostPower);
        if (
          intact.includes(whole.backup.id) &&
          !intact.includes(own.backup.id) &&
          fileStat.lstat(`${zipOf(4000)}.partial`) !== null
        ) {
          seen.newNamedAgain += 1;
        }
        if (intact.includes(own.backup.id)) seen.ownBack += 1;
        // Remaining risk 1: the delete stayed and the new ZIP did not. The data is in `data/`.
        if (intact.length === kept.length) seen.noneOfThisData += 1;

        const { opened, latest } = await goOn(lostPower, backups, start);

        expect([openedIn(latest), dataFilesIn(latest)]).toEqual([RESTORED, dataFilesIn(state)]);
        const left = intactBackupsIn(latest);
        expect(left).toEqual(expect.arrayContaining(kept));
        // What stays besides them and the newest lost its origin marker.
        const files = filesOf(opened).fileStat;
        for (const { backup } of [own, whole]) {
          if (!left.includes(backup.id)) continue;
          const names = files.snapshot().map(([path]) => path);
          const prefix = real(`${folderOf(backup.takenAt)}/origin-`);
          expect(names.some((path) => path.startsWith(prefix))).toBe(false);
        }
      }
      for (const count of Object.values(seen)) expect(count).toBeGreaterThan(0);
      // Thousands of states with two backups each, more time on a slow machine. Every subset is
      // replayed, so each further step around B8 doubles the time.
    },
    180_000,
  );
});

describe('case E of ADR-0055: a power loss undoes a restore that had passed', () => {
  it('and the backup with the newer entries stays, whatever is undone', async () => {
    const before = await backUp(usedDevice(), { takenAt: 1000 });
    const restored = await restore(await open(before.after));
    const newer = await backUp(restored.after, { takenAt: 2000 });
    expect(newer.backup).toMatchObject({ number: CREATED_AT });
    expect(newer.backup.files).toContain(FIRST_ENTRY);
    // What does not cost the ZIP itself: its marks, its final name, and the keep.mark of the other.
    const names = newer.changes.filter(
      (change) =>
        change.kind === 'rename' || (change.kind === 'create' && change.id.endsWith('.mark')),
    );
    expect(names).toHaveLength(4);

    let caseE = 0;
    const states = distinct(
      selectionsOf(restored.changes).flatMap((lost) =>
        [[], ...names.map((change) => [change]), names].map((lostNames) =>
          losePower(newer.after, undefined, [...lost, ...lostNames]),
        ),
      ),
    );
    for (const state of states) {
      const isUndone = isCaseE(state);
      const { latest } = await goOn(state, known(before, newer));

      if (!isUndone) continue;
      const data = openedIn(latest);
      if (data === RESTORED) continue;
      caseE += 1;
      expect(data).toBe(OLD);
      expect(intactBackupsIn(latest)).toContain(newer.backup.id);
      expect(holdersOf(latest, FIRST_ENTRY)).toEqual([expect.stringMatching(/^data[.]damaged-/)]);
    }
    expect(caseE).toBeGreaterThan(0);
  }, 180_000);

  it('together with B8: the old data is in the app, the entries are aside (remaining risk 1)', async () => {
    const restored = await restore(usedDevice());
    const first = await backUp(restored.after, { takenAt: 1000 });
    const second = await backUp(first.after, { takenAt: 2000 });
    expect(intactBackupsIn(second.after)).toEqual([second.backup.id]);
    const undone = selectionsOf(restored.changes).filter((lost) => {
      const state = losePower(second.after, undefined, lost);
      return isCaseE(state) && openedIn(state) === OLD;
    });
    const [fewest] = undone;
    if (fewest === undefined) throw new Error('test: no case E');

    const seen = { inABackup: 0, onlyAside: 0 };
    const states = distinct(
      selectionsOf(second.changes).map((lost) =>
        losePower(second.after, undefined, [...fewest, ...lost]),
      ),
    );
    for (const state of states) {
      const intact = intactBackupsIn(state);

      const { latest } = await goOn(state, known(first, second));

      expect(openedIn(latest)).toBe(OLD);
      expect(dataFilesIn(latest)).not.toContain(FIRST_ENTRY);
      // Both hold the entry, and the old data replaces neither.
      expect(intactBackupsIn(latest)).toEqual(expect.arrayContaining(intact));
      if (intact.length > 0) seen.inABackup += 1;
      else seen.onlyAside += 1;
      // On the device it is in any case, in a folder the app cannot open yet.
      expect(holdersOf(latest, FIRST_ENTRY)).toEqual([expect.stringMatching(/^data[.]damaged-/)]);
    }
    expect(seen.inABackup).toBeGreaterThan(0);
    // The named risk: the second ZIP is lost, and the delete of the first one stayed.
    expect(seen.onlyAside).toBeGreaterThan(0);
  }, 180_000);
});

describe('two restores with a backup between them', () => {
  it('keeps each backup of the data that is not open, whichever restore is undone', async () => {
    const first = await restore(usedDevice());
    const between = await backUp(first.after, { takenAt: 1000 });
    const second = await restore(await open(between.after), {
      id: SECOND,
      createdAt: SECOND_CREATED_AT,
      adds: FILES + SECOND_ENTRY,
    });
    expect(second.swap.outcome?.status).toBe('restored');
    const latest = await backUp(second.after, { takenAt: 2000 });
    expect([between.backup.number, latest.backup.number]).toEqual([CREATED_AT, SECOND_CREATED_AT]);
    // The one from before the second restore stays.
    expect(intactBackupsIn(latest.after)).toEqual([between.backup.id, latest.backup.id]);

    const opened = new Map<string, number>();
    const states = distinct(
      selectionsOf(second.changes).flatMap((lost) => [
        losePower(latest.after, undefined, lost),
        losePower(latest.after, undefined, [...first.changes, ...lost]),
      ]),
    );
    for (const state of states) {
      const { latest: later } = await goOn(state, known(between, latest));

      const data = openedIn(later) ?? 'none';
      opened.set(data, (opened.get(data) ?? 0) + 1);
      const left = intactBackupsIn(later);
      expect(left.includes(latest.backup.id)).toBe(data !== SECOND);
      // Also if its own data is open again: the later backup had given it a `keep.mark`.
      expect(left).toContain(between.backup.id);
    }
    expect([...opened.keys()]).toEqual(expect.arrayContaining([RESTORED, SECOND]));
  }, 180_000);

  it('replaces the earlier backup as usual after a restore that did not pass', async () => {
    const before = await backUp(usedDevice(), { takenAt: 1000 });
    const failed = await restore(await open(before.after), { checkPasses: false });
    expect(failed.swap.outcome?.status).toBe('undone');

    const after = await backUp(failed.after, { takenAt: 2000 });

    expect(openedIn(after.after)).toBe(OLD);
    expect(after.backup.number).toBeNull();
    expect(intactBackupsIn(after.after)).toEqual([after.backup.id]);
  });
});
