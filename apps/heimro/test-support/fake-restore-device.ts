/**
 * A fake device whose app can end at any step of a restore or of the start repair, for tests over
 * several starts (ADR-0046 §9, ADR-0055). `runSwap` runs R11 to P3 of the running restore, `startApp`
 * one start of the app, each on a `DeviceState`, and returns the state it leaves; a test passes that
 * to the next start, after `endProcess`, `losePower` or `reloadRuntime`.
 *
 * Every call to the platform is a step: the guard file, the latch, `FileStat`, the swap's file
 * operations, reading the marker and a header, and the database. When the app ends at a step, that
 * step and every later one throws and changes nothing, so whatever the code still does has no
 * effect, as if it had never run. The code itself is the real one, from `restoreRecoveryNeed` to the
 * database slot.
 *
 * `restore.json` and `restore.json.partial` are files with a text, part of `DeviceState.files`.
 * `writeMarker` writes them with the real R9, step by step, and `losePower` cuts them short.
 *
 * The device marks each folder the app has used as its data (`FakeEntryTag.used`) and records every
 * delete of a folder. If the folder was a used one, whatever its name, that is a violation (ADR-0055
 * §4).
 *
 * Outside `__tests__/`, because Jest runs every file there as a test file. Import it from tests only.
 */
import type { DeviceId, MigratedDatabase } from '@nordbrise/home-core';

import type { ReadableFile, WritableFile } from '../services/backup/backup-archive';
import {
  PARTIAL_SUFFIX,
  RESTORE_CHECK_STARTED,
  RESTORE_MARKER_FILE,
  RESTORE_ROLLBACK_MARKER_FILE,
  RESTORE_STAGING_FOLDER,
} from '../services/backup/backup-layout';
import type { BackupReport } from '../services/backup/backup-service';
import { createDataLock } from '../services/backup/data-lock';
import type { RestoreLatch } from '../services/backup/restore-latch';
import {
  encodeRestoreMarker,
  readRestoreMarker,
  writeRestoreMarker,
  type RestoreMarker,
  type RestoreMarkerFiles,
} from '../services/backup/restore-marker';
import {
  swapRestoredData,
  type RestoredDatabase,
  type RestoreSource,
  type SwapRestoredDataOutcome,
} from '../services/backup/restore-swap';
import {
  retryRestoreRecovery,
  runRestoreRecovery,
  type RestoreRecoveryRetryResult,
  type RestoreRecoveryRunResult,
  type RunRestoreRecoveryOptions,
} from '../services/backup/run-restore-recovery';
import type { GuardFile } from '../services/backup/start-cleanup-guard';
import {
  heldDatabase,
  startDatabaseOnce,
  type SlotScope,
} from '../services/database/live-database-slot';
import { restoreRecoveryNeed } from '../services/database/restore-recovery-need';
import { parentOf } from '../services/database/paths';
import type { StartedDatabase } from '../services/database/start-database';
import type { FakeFileStatSnapshot } from './fake-file-stat';
import {
  cleanUpAfterStart,
  createFakeSwapFiles,
  DATA,
  doc,
  DOCUMENT,
  ENTRY_IDS,
  headerWith,
  MARKER,
  PENDING,
  PENDING_ZIP_SIZE,
  real,
  setNumber,
  setUpRestore,
  STAGING,
  type FakeConnection,
  type FakeSwapFiles,
} from './fake-restore-swap';

/** Everything that outlives one JavaScript runtime. Plain data, so equal states compare equal. */
export interface DeviceState {
  /** The document directory, with the text of `restore.json` and `restore.json.partial`. */
  readonly files: FakeFileStatSnapshot;
  /** The text of `restore-recovery.started`, or null. */
  readonly guard: string | null;
  /** The process: gone after `endProcess`, kept by `reloadRuntime`. */
  readonly latchHeld: boolean;
  /** Connections to `data/home.db` that are open in this process. */
  readonly openConnections: number;
}

/** One call to the platform. */
export interface DeviceStep {
  /** The call and its names relative to the document directory, such as `rename data data.previous`. */
  readonly name: string;
  /** True if it changes something that outlives the runtime. */
  readonly changes: boolean;
  /**
   * True if JavaScript waits for it. Only there can a reload fall into a run: the code between two
   * such calls runs in one go.
   */
  readonly waits: boolean;
  /** Its number in this start, from 0. */
  readonly index: number;
}

/** When the app ends at a step: before it took effect, or right after. */
export type EndsAt = (step: DeviceStep) => 'before' | 'after' | null;

/** How one start of the app goes. */
export interface AppStart {
  readonly endsAt?: EndsAt;
  /**
   * True for a step that throws and changes nothing, `landed` for one that throws although it took
   * effect; the app goes on.
   */
  readonly fails?: (step: DeviceStep) => boolean | 'landed';
  /** Whether the user taps "Erneut versuchen" once, if the automatic run failed. */
  readonly retries?: boolean;
  readonly build?: string;
}

/** A change that never was synced, so `losePower` can take it back. Paths are as the app names them. */
export type FileChange =
  | { readonly kind: 'delete'; readonly path: string; readonly entries: FakeFileStatSnapshot }
  | {
      readonly kind: 'rename';
      readonly from: string;
      readonly to: string;
      /** The entry that was moved (`FakeEntryTag.id`); undefined if it has no tag. */
      readonly id: string | undefined;
    }
  /** The checkpoint wrote the number into `home.db` of the folder `id`, but did not sync it yet. */
  | { readonly kind: 'number'; readonly id: string | undefined }
  /** The file or folder `id` was created. Taken back, it is gone with all in it. */
  | { readonly kind: 'create'; readonly id: string }
  /** The file `id` was written. Taken back, only its first half is left. */
  | { readonly kind: 'content'; readonly id: string };

/** How one run of the swap goes. */
export interface SwapStart extends Pick<AppStart, 'endsAt' | 'fails'> {
  /** What the user restores from. Default `other`. */
  readonly source?: RestoreSource;
  /** What `PRAGMA quick_check` says. Default true. */
  readonly checkPasses?: boolean;
}

/** What R11 to P3 of the running restore did. */
export interface SwapRunOutcome {
  /** True if the app ended at a step; `outcome` is then null. */
  readonly ended: boolean;
  readonly outcome: SwapRestoredDataOutcome<FakeConnection> | null;
  readonly steps: readonly DeviceStep[];
  readonly violations: readonly string[];
  readonly changes: readonly FileChange[];
  readonly after: DeviceState;
}

/** What one start did. */
export interface AppStartOutcome {
  /** True if the app ended at a step; the results are then null. */
  readonly ended: boolean;
  /** The automatic run; null if the start needed none. */
  readonly automatic: RestoreRecoveryRunResult | null;
  /** "Erneut versuchen"; null if it was not tapped. */
  readonly retry: RestoreRecoveryRetryResult | null;
  /** What the database slot holds at the end. */
  readonly started: StartedDatabase | undefined;
  readonly steps: readonly DeviceStep[];
  /** How many of `steps` belong to the automatic run or the normal start. */
  readonly automaticSteps: number;
  /** What must never happen, such as a second connection. */
  readonly violations: readonly string[];
  readonly reports: readonly BackupReport[];
  /** What this start deleted and renamed, in order; the guard file is not part of it. */
  readonly changes: readonly FileChange[];
  /** The device in the moment the app ended, or with the app still open. */
  readonly after: DeviceState;
}

/** What writing the marker did. */
export interface MarkerWriteOutcome {
  /** True if the app ended at a step. */
  readonly ended: boolean;
  /** What `writeRestoreMarker` threw; null if it returned, or the app ended. */
  readonly error: unknown;
  readonly steps: readonly DeviceStep[];
  readonly violations: readonly string[];
  readonly after: DeviceState;
}

export const DEVICE_BUILD = '1.4.0';
export const DEVICE_NOW = 1_798_999_999_999;

/** What the user adds in `runSession`: durable on its own, unlike the deletes next to `data/`. */
export const ADDED_ENTRY = `${DATA}/files/photo/0194f3a2-7c1e-7abc-8def-0123456789af.jpg`;
export const ADDED_ENTRY_SIZE = 9;

const MARKER_PARTIAL = `${MARKER}${PARTIAL_SUFFIX}`;

/** How much of a marker a power loss leaves by default: some of it, but no valid JSON. */
const CUT_MARKER_LENGTH = 100;

/** Names at the top of the document directory that decide whether a repair is needed. */
const TOP_NAMES = [
  'data',
  'data.previous',
  'data.failed',
  'data.discard',
  RESTORE_STAGING_FOLDER,
  RESTORE_MARKER_FILE,
  `${RESTORE_MARKER_FILE}${PARTIAL_SUFFIX}`,
  RESTORE_ROLLBACK_MARKER_FILE,
  RESTORE_CHECK_STARTED,
];

const DEVICE_ID = '017f22e2-79b0-7cc3-98c4-dc0c0c07398f' as DeviceId;

/** The only entries a start may delete (ADR-0055 §3). */
const DELETED_BY_A_START: readonly string[] = [
  RESTORE_MARKER_FILE,
  RESTORE_ROLLBACK_MARKER_FILE,
  RESTORE_CHECK_STARTED,
];

/** The log of the restored `home.db` after the commit of the number, and its size. */
const LOG = `${DATA}/home.db-wal`;
const LOG_SIZE = 4152;

/** Thrown by every step from the moment the app ended. */
class AppEnded extends Error {
  override readonly name = 'AppEnded';
}

/** Thrown by a step a test makes fail. */
class StepFailed extends Error {
  override readonly name = 'StepFailed';
}

/** The text of `restore.json` for `marker`. The bytes of a marker are ASCII. */
export function markerText(marker: RestoreMarker): string {
  return textOf(encodeRestoreMarker(marker));
}

/**
 * A device with a restore in the state `arrange` sets up, no guard file and no open connection. If
 * `arrange` leaves a `restore.json`, it holds `marker`.
 */
export function createDeviceState(
  arrange: (files: FakeSwapFiles) => void,
  marker: string,
): DeviceState {
  const files = createFakeSwapFiles();
  arrange(files);
  if (files.fileStat.lstat(MARKER) !== null) files.fileStat.addTextFile(real(MARKER), marker);
  return {
    files: files.fileStat.snapshot(),
    guard: null,
    latchHeld: false,
    openConnections: 0,
  };
}

/**
 * R2 to R9 of a restore with `marker` on a device whose cleanup (R0) is done: the staged data gets the
 * tag `id`, and `pending.zip` and `restore.json` tags of their own.
 */
export function stageRestore(state: DeviceState, marker: RestoreMarker, id: string): DeviceState {
  const { fileStat } = filesOf(state);
  const template = createFakeSwapFiles();
  setUpRestore(template);
  for (const [path, entry] of template.fileStat.snapshot()) {
    if (path.startsWith(real(`${STAGING}/`)) && entry.type === 'file') {
      fileStat.addFile(path, entry.size);
    }
  }
  fileStat.addFile(real(PENDING), PENDING_ZIP_SIZE);
  fileStat.addTextFile(real(MARKER), markerText(marker));
  fileStat.setTag(real(STAGING), { id });
  fileStat.setTag(real(PENDING), { id: `pending.zip of ${id}` });
  fileStat.setTag(real(MARKER), { id: `marker of ${id}` });
  return { ...state, files: fileStat.snapshot() };
}

/** The files of `state`, to look at or to change. */
export function filesOf(state: DeviceState): FakeSwapFiles {
  const files = createFakeSwapFiles();
  files.fileStat.restore(state.files);
  return files;
}

/** The process ended: its connections are closed and the latch is free. */
export function endProcess(state: DeviceState): DeviceState {
  return { ...state, latchHeld: false, openConnections: 0 };
}

/**
 * The power is lost: the process ended, and as nothing is synced to the disk (no `fsync`), only the
 * first `length` characters of `restore.json` and `restore.json.partial` are left.
 *
 * The changes in `lost`, given in the order they were made, never reached the disk. They are taken
 * back from the last to the first: a deleted entry is there again, whole, a renamed one has its
 * earlier name with whatever was written into it since, a number is only in the log, a new entry is
 * gone, and a new content is cut short. A change stays if a later one that did reach the disk is in its
 * way, such as the delete of the folder of a deleted file. So does a rename whose entry is not at its
 * target any more: another entry that has that name now is never moved.
 *
 * `pendingZipSize` is what is left of `pending.zip` under either name, null for nothing.
 */
export function losePower(
  state: DeviceState,
  length = CUT_MARKER_LENGTH,
  lost: readonly FileChange[] = [],
  pendingZipSize?: number | null,
): DeviceState {
  const { fileStat } = filesOf(state);
  for (const path of [real(MARKER), real(MARKER_PARTIAL)]) {
    const text = fileStat.textAt(path);
    if (text !== null) fileStat.addTextFile(path, text.slice(0, length));
  }
  const isFree = (path: string): boolean => fileStat.lstat(path) === null;
  for (const change of [...lost].reverse()) {
    if (change.kind === 'rename') {
      const isThere = !isFree(change.to) && fileStat.tagAt(real(change.to)).id === change.id;
      if (isFree(change.from) && isThere) fileStat.move(real(change.to), real(change.from));
    } else if (change.kind === 'number') {
      const folder = pathOf(fileStat.snapshot(), change.id);
      if (folder !== null) fileStat.setTag(`${folder}/home.db`, {});
    } else if (change.kind === 'create') {
      const path = pathOf(fileStat.snapshot(), change.id);
      if (path !== null) fileStat.remove(path);
    } else if (change.kind === 'content') {
      const path = pathOf(fileStat.snapshot(), change.id);
      const text = path === null ? null : fileStat.textAt(path);
      if (path !== null && text !== null) {
        fileStat.addTextFile(path, text.slice(0, Math.floor(text.length / 2)));
      }
    } else if (isFree(change.path) && !isFree(parentOf(change.path))) {
      fileStat.restore([...fileStat.snapshot(), ...change.entries]);
    }
  }
  for (const path of [PENDING, `${PENDING}${PARTIAL_SUFFIX}`]) {
    if (pendingZipSize === undefined || isFree(path)) continue;
    if (pendingZipSize === null) fileStat.remove(real(path));
    else fileStat.addFile(real(path), pendingZipSize);
  }
  return { ...endProcess(state), files: fileStat.snapshot() };
}

/** The real path of the entry `id` in `snapshot`, or null. */
export function pathOf(snapshot: FakeFileStatSnapshot, id: string | undefined): string | null {
  const found = snapshot.find(
    ([, entry]) => id !== undefined && 'tag' in entry && entry.tag?.id === id,
  );
  return found?.[0] ?? null;
}

/** Whether anything is at `path`, as the app names it. */
export function has(state: DeviceState, path: string): boolean {
  return filesOf(state).fileStat.lstat(path) !== null;
}

/** Which data set `data/` is, by the entry and not by its content; undefined for none. */
export function openedIn(state: DeviceState): string | undefined {
  return filesOf(state).fileStat.tagAt(real(DATA)).id;
}

/** Every data folder on the device, by its entry, under whatever name. */
export function foldersIn(state: DeviceState): string[] {
  return state.files.flatMap(([, entry]) =>
    entry.type === 'directory' && entry.tag?.id !== undefined ? [entry.tag.id] : [],
  );
}

/** The data the next start has to open: the restored one only if its number is in the file. */
export function expectedData({ after }: { readonly after: DeviceState }): string {
  const { old, restored } = ENTRY_IDS;
  const folder = pathOf(after.files, restored);
  if (folder === null) return old;
  const { restoreNumber } = filesOf(after).fileStat.tagAt(`${folder}/home.db`);
  return restoreNumber === undefined ? old : restored;
}

/** Marks the folder that is `data/` now as used by the app. */
function markDataUsed({ fileStat }: FakeSwapFiles): void {
  fileStat.setTag(real(DATA), { ...fileStat.tagAt(real(DATA)), used: true });
}

/**
 * The app is used after a start: the user adds the file `adds`, by default `ADDED_ENTRY`, or nothing,
 * and the real cleanup runs, next to the markers that start tolerates (`StartedDatabase`).
 *
 * @throws if the cleanup deleted a folder the app has used.
 */
export function runSession(
  state: DeviceState,
  {
    adds = ADDED_ENTRY,
    toleratedMarkers,
  }: { readonly adds?: string | null; readonly toleratedMarkers?: readonly string[] } = {},
): Pick<AppStartOutcome, 'after' | 'changes'> {
  const files = filesOf(state);
  if (adds !== null) files.fileStat.addFile(real(adds), ADDED_ENTRY_SIZE);
  markDataUsed(files);
  const changes: FileChange[] = [];
  const violations: string[] = [];
  cleanUpAfterStart(noteChanges(files, changes, violations), DEVICE_NOW, toleratedMarkers);
  if (violations.length > 0) throw new Error(`the cleanup ${violations.join(', ')}`);
  // The cleanup deletes a guard file that stayed too; the fake keeps it outside `files`.
  return { after: { ...state, files: files.fileStat.snapshot(), guard: null }, changes };
}

/**
 * `files` with everything it deletes and renames noted in `changes`, and each delete of a folder the
 * app has used in `violations`.
 */
function noteChanges(
  files: FakeSwapFiles,
  changes: FileChange[],
  violations: string[],
): FakeSwapFiles {
  const noted = (path: string, remove: () => void): void => {
    const stored = real(path);
    const entries = files.fileStat
      .snapshot()
      .filter(([entry]) => entry === stored || entry.startsWith(`${stored}/`));
    remove();
    changes.push({ kind: 'delete', path, entries });
  };
  return {
    ...files,
    rename: (from, to) => {
      const { id } = files.fileStat.tagAt(real(from));
      files.rename(from, to);
      changes.push({ kind: 'rename', from, to, id });
    },
    removeFile: (path) => noted(path, () => files.removeFile(path)),
    removeDirectory: (path) => {
      const { id, used } = files.fileStat.tagAt(real(path));
      noted(path, () => files.removeDirectory(path));
      if (used) violations.push(`deleted a folder the app has used: ${id ?? path}`);
    },
  };
}

/**
 * A JavaScript reload after a start: the process and its latch stay. When expo-sqlite tears the
 * runtime down, it closes the app's own handle or, as it drops every error, `leaves-it-open`. Every
 * other connection is taken to stay open, the worst case ADR-0046 §5 is about.
 *
 * With a connection still open, each rename of `data/` and each open is a violation of a later start.
 */
export function reloadRuntime(
  { after, started }: Pick<AppStartOutcome, 'after' | 'started'>,
  ownHandle: 'closes' | 'leaves-it-open' = 'closes',
): DeviceState {
  const closed = ownHandle === 'closes' && started?.status.kind === 'ready' ? 1 : 0;
  return { ...after, openConnections: after.openConnections - closed };
}

/** True if the start needs a repair, by the names in the document directory alone. */
function repairNeed(files: FakeSwapFiles) {
  return restoreRecoveryNeed({
    files: {
      documentDirectory: DOCUMENT,
      list: () => TOP_NAMES.filter((name) => files.fileStat.lstat(doc(name)) !== null),
    },
    reportError: () => undefined,
  });
}

/** One start of the app: the repair if it is needed, else the normal start. */
export async function startApp(state: DeviceState, start: AppStart = {}): Promise<AppStartOutcome> {
  const runtime = createRuntime(state, start, 'start');
  let automatic: RestoreRecoveryRunResult | null = null;
  let retry: RestoreRecoveryRetryResult | null = null;
  if (repairNeed(filesOf(state)) === 'not-needed') runtime.startNormally();
  else automatic = await runRestoreRecovery(runtime.options());
  const automaticSteps = runtime.steps.length;
  if (start.retries === true && !runtime.hasEnded() && automatic?.status === 'failed') {
    retry = await retryRestoreRecovery(runtime.options());
  }
  const ended = runtime.hasEnded();
  return {
    ended,
    automatic: ended ? null : automatic,
    retry: ended ? null : retry,
    started: ended ? undefined : heldDatabase(runtime.scope),
    steps: runtime.steps,
    automaticSteps,
    violations: runtime.violations,
    reports: runtime.reports,
    changes: runtime.changes,
    after: runtime.state(),
  };
}

/**
 * R11 to P3 in the running app, with the real `swapRestoredData`: the live connection is closed, and
 * R9 took the latch. After `restored` the connection is the app's one handle.
 */
export async function runSwap(
  state: DeviceState,
  marker: RestoreMarker,
  { source = 'other', checkPasses = true, ...start }: SwapStart = {},
): Promise<SwapRunOutcome> {
  const running = { ...state, latchHeld: true, openConnections: 0 };
  const runtime = createRuntime(running, start, 'restore');
  const outcome = await swapRestoredData({
    files: runtime.swapFiles,
    database: runtime.restoredDatabase(checkPasses),
    marker,
    source,
    removeDocumentCopies: () => undefined,
    report: (entry) => runtime.reports.push(entry),
  });
  const ended = runtime.hasEnded();
  if (!ended && outcome.status === 'restored') runtime.handOver();
  return {
    ended,
    outcome: ended ? null : outcome,
    steps: runtime.steps,
    violations: runtime.violations,
    changes: runtime.changes,
    after: runtime.state(),
  };
}

/**
 * R9 in the running app: writes `restore.json` with the real `writeRestoreMarker`. Only the marker's
 * own steps; the latch and the other steps of a restore are not taken here.
 */
export async function writeMarker(
  state: DeviceState,
  marker: RestoreMarker,
  start: Pick<AppStart, 'endsAt' | 'fails'> = {},
): Promise<MarkerWriteOutcome> {
  const runtime = createRuntime(state, start, 'restore');
  let error: unknown = null;
  try {
    await writeRestoreMarker(runtime.markerFiles, marker);
  } catch (thrown) {
    error = thrown;
  }
  const ended = runtime.hasEnded();
  return {
    ended,
    error: ended ? null : error,
    steps: runtime.steps,
    violations: runtime.violations,
    after: runtime.state(),
  };
}

/** `bytes` as the text of a fake file, one character per byte. */
export const textOf = (bytes: Uint8Array): string => String.fromCharCode(...bytes);
const bytesOf = (text: string): Uint8Array =>
  Uint8Array.from(text, (character) => character.charCodeAt(0));

/** Runs the steps of one start in order, and ends the app where the test says so. */
export function createStepper({ endsAt, fails }: Pick<AppStart, 'endsAt' | 'fails'>) {
  const steps: DeviceStep[] = [];
  let ended = false;
  function step<T>(
    name: string,
    kind: { readonly changes?: true; readonly waits?: true },
    action: () => T,
  ): T {
    if (ended) throw new AppEnded();
    const { changes = false, waits = false } = kind;
    const current: DeviceStep = { name, changes, waits, index: steps.length };
    steps.push(current);
    const end = endsAt?.(current) ?? null;
    ended = end !== null;
    if (end === 'before') throw new AppEnded();
    const failure = fails?.(current) ?? false;
    if (failure === true) throw new StepFailed();
    const result = action();
    if (ended) throw new AppEnded();
    if (failure === 'landed') throw new StepFailed();
    return result;
  }
  return { steps, step, hasEnded: () => ended };
}

/**
 * One JavaScript runtime over `state`: its own slot and lock, and the ports of the repair and of the
 * running restore. In a `start`, each touch of a ZIP, each delete of more than the markers and the
 * check file, and each new file is a violation (ADR-0055 §3).
 */
export function createRuntime(state: DeviceState, start: AppStart, kind: 'start' | 'restore') {
  const changes: FileChange[] = [];
  const violations: string[] = [];
  const files = noteChanges(filesOf(state), changes, violations);
  const { steps, step, hasEnded } = createStepper(start);
  const scope: SlotScope = {};
  const lock = createDataLock();
  const reports: BackupReport[] = [];
  let { guard, latchHeld, openConnections } = state;
  let connections = 0;
  /** The number that is only in the log so far. */
  let committed: number | null = null;

  const relative = (path: string): string => path.slice(DOCUMENT.length + 1);
  const notByAStart = (allowed: boolean, what: string): void => {
    if (kind === 'start' && !allowed) violations.push(`a start ${what}`);
  };
  const touch = (path: string): void =>
    notByAStart(!relative(path).startsWith('backups'), `touched ${relative(path)}`);

  function connect(): FakeConnection {
    if (openConnections > 0) violations.push('a second connection to home.db');
    if (files.fileStat.lstat(`${DATA}/home.db`) === null) violations.push('opened without home.db');
    openConnections += 1;
    connections += 1;
    return { id: connections };
  }
  /** Brings a committed number into the file, as a checkpoint does. */
  function checkpoint(): void {
    if (committed !== null) setNumber(files.fileStat, DATA, committed);
  }
  function emptyLog(): void {
    if (committed !== null) files.fileStat.addFile(real(LOG), 0);
    committed = null;
  }
  const close = (): void =>
    step('close', { changes: true }, () => {
      openConnections -= 1;
      checkpoint();
      emptyLog();
    });

  const restoredDatabase = (checkPasses: boolean): RestoredDatabase<FakeConnection> => ({
    open: async () => step('open', { changes: true, waits: true }, connect),
    quickCheck: async () => step('quick check', { waits: true }, () => checkPasses),
    writeNumber: (_connection, number) => {
      step('commit number', { changes: true }, () => {
        committed = number;
        files.fileStat.addFile(real(LOG), LOG_SIZE);
      });
      // The pages first, then the sync: in between, only the memory of the system has them.
      const { id } = files.fileStat.tagAt(real(DATA));
      const unsynced: FileChange = { kind: 'number', id };
      step('checkpoint number', { changes: true }, () => {
        checkpoint();
        changes.push(unsynced);
      });
      step('sync number', { changes: true }, () => {
        changes.splice(changes.indexOf(unsynced), 1);
        emptyLog();
      });
    },
    close,
  });

  function startDatabase(toleratedMarkers: readonly string[] = []): StartedDatabase {
    step('open normally', { changes: true }, () => {
      connect();
      markDataUsed(files);
    });
    const database = {} as MigratedDatabase;
    return {
      status: { kind: 'ready', database, deviceId: DEVICE_ID, snapshotPath: null },
      connection: { database, close },
      dataFolder: 'ready',
      ...(toleratedMarkers.length === 0 ? {} : { toleratedMarkers }),
    };
  }

  const guardFile: GuardFile = {
    read: () => step('guard read', {}, () => guard),
    create: (text) => {
      // Two calls on the device: the new file is empty before its text is written.
      step('guard create', { changes: true }, () => {
        if (guard !== null) throw new Error('fake device: the guard file exists');
        guard = '';
      });
      step('guard write', { changes: true }, () => {
        guard = text;
      });
    },
    remove: () =>
      step('guard remove', { changes: true }, () => {
        guard = null;
      }),
  };

  const swapFiles: FakeSwapFiles = {
    ...files,
    fileStat: {
      ...files.fileStat,
      lstat: (path) =>
        step(`lstat ${relative(path)}`, {}, () => {
          touch(path);
          return files.fileStat.lstat(path);
        }),
      realpath: (path) =>
        step(`realpath ${relative(path)}`, {}, () => files.fileStat.realpath(path)),
    },
    list: (path) => step('list documents', {}, () => files.list(path)),
    readHeader: async (path) =>
      step(`read header ${relative(path)}`, { waits: true }, () => {
        const { restoreNumber } = files.fileStat.tagAt(real(path));
        return headerWith(restoreNumber);
      }),
    rename: (from, to) =>
      step(`rename ${relative(from)} ${relative(to)}`, { changes: true }, () => {
        touch(from);
        if (openConnections > 0 && (from === DATA || to === DATA)) {
          violations.push('renamed data/ under an open connection');
        }
        files.rename(from, to);
      }),
    createEmptyFile: (path) =>
      step(`create ${relative(path)}`, { changes: true }, () => {
        notByAStart(false, `created ${relative(path)}`);
        files.createEmptyFile(path);
      }),
    removeFile: (path) =>
      step(`delete ${relative(path)}`, { changes: true }, () => {
        const name = relative(path);
        notByAStart(DELETED_BY_A_START.includes(name), `deleted ${name}`);
        files.removeFile(path);
      }),
    removeDirectory: (path) =>
      step(`delete ${relative(path)}`, { changes: true }, () => {
        notByAStart(false, `deleted ${relative(path)}`);
        files.removeDirectory(path);
      }),
  };

  const textAt = (path: string): string => {
    const text = files.fileStat.textAt(real(path));
    if (text === null) throw new Error('fake device: no file with a text');
    return text;
  };
  const markerFiles: RestoreMarkerFiles = {
    documentDirectory: DOCUMENT,
    fileStat: swapFiles.fileStat,
    createNew: (path): WritableFile => {
      const name = relative(path);
      // Two calls on the device: the file is there before it is open.
      swapFiles.createEmptyFile(path);
      step(`open ${name}`, {}, () => files.fileStat.addTextFile(real(path), ''));
      const append = (part: string, bytes: Uint8Array): void =>
        step(`write ${name} ${part}`, { changes: true, waits: true }, () =>
          files.fileStat.addTextFile(real(path), textAt(path) + textOf(bytes)),
        );
      return {
        // One call on the device, but its bytes can land in part.
        writeBytes: async (bytes) => {
          const half = Math.floor(bytes.length / 2);
          append('1/2', bytes.subarray(0, half));
          append('2/2', bytes.subarray(half));
        },
        close: () => step(`close ${name}`, {}, () => undefined),
      };
    },
    openForReading: (path): ReadableFile => {
      const name = relative(path);
      const bytes = step(`open ${name}`, {}, () => bytesOf(textAt(path)));
      const handle = {
        offset: 0,
        size: bytes.length,
        readBytes: (length: number): Uint8Array =>
          step(`read ${name}`, { waits: true }, () => {
            const chunk = bytes.slice(handle.offset, handle.offset + length);
            handle.offset += chunk.length;
            return chunk;
          }),
        close: () => step(`close ${name}`, {}, () => undefined),
      };
      return handle as unknown as ReadableFile;
    },
    rename: swapFiles.rename,
    removeFile: swapFiles.removeFile,
  };

  const loadLatch = (): RestoreLatch =>
    step('load latch', {}, () => ({
      acquire: () =>
        step('acquire latch', { changes: true }, () => {
          const free = !latchHeld;
          latchHeld = true;
          return free;
        }),
      release: () =>
        step('release latch', { changes: true }, () => {
          latchHeld = false;
        }),
    }));

  const options = (): RunRestoreRecoveryOptions => ({
    lock,
    noticeDrawn: Promise.resolve(),
    guardFile,
    build: () => start.build ?? DEVICE_BUILD,
    loadLatch,
    loadRepair: () =>
      step('load file stat', {}, () => ({
        files: swapFiles,
        readMarker: (name) => readRestoreMarker(markerFiles, name),
        now: () => DEVICE_NOW,
        // The database start of this device never migrates, so it has no copy to delete.
        keepSnapshots: () => undefined,
      })),
    startDatabase,
    endBlockedNote: () => undefined,
    reportDatabaseError: () => undefined,
    report: (entry) => reports.push(entry),
    scope,
  });

  return {
    scope,
    lock,
    step,
    steps,
    connect,
    close,
    loadLatch,
    startDatabase,
    violations,
    reports,
    changes,
    hasEnded,
    markerFiles,
    swapFiles,
    restoredDatabase,
    /** The app gets the connection of a restore that has passed, and uses its data from now on. */
    handOver: () => markDataUsed(files),
    options,
    startNormally: () => {
      try {
        startDatabaseOnce(startDatabase, scope);
      } catch (error) {
        if (!hasEnded()) throw error;
      }
    },
    state: (): DeviceState => ({
      files: files.fileStat.snapshot(),
      guard,
      latchHeld,
      openConnections,
    }),
  };
}
