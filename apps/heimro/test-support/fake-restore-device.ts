/**
 * A fake device whose app can end at any step of the start repair, for tests over several starts
 * (ADR-0046 §9). `startApp` runs one start of the app on a `DeviceState` and returns the state it
 * leaves; a test passes that to the next start, after `endProcess` or `reloadRuntime`.
 *
 * Every call of the repair to the platform is a step: the guard file, the latch, `FileStat`, the
 * swap's file operations, reading the marker and the database. When the app ends at a step, that
 * step and every later one throws and changes nothing, so whatever the code still does has no
 * effect, as if it had never run. The code itself is the real one, from `restoreRecoveryNeed` to the
 * database slot.
 *
 * `restore.json` and `restore.json.partial` are files with a text, part of `DeviceState.files`.
 * `writeMarker` writes them with the real R9, step by step, and `losePower` cuts them short.
 *
 * Outside `__tests__/`, because Jest runs every file there as a test file. Import it from tests
 * only. A test file mocks `setUpConnection`, `runMigrations` and `ensureDeviceId` of home-core.
 */
import type { SyncDeps } from '@nordbrise/home-core';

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
import {
  encodeRestoreMarker,
  readRestoreMarker,
  writeRestoreMarker,
  type RestoreMarker,
  type RestoreMarkerFiles,
} from '../services/backup/restore-marker';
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
import type {
  OpenedDatabase,
  StartedDatabase,
  SyncDatabase,
} from '../services/database/start-database';
import { createFakeDatabaseFiles } from './fake-database-files';
import type { FakeFileStatSnapshot } from './fake-file-stat';
import {
  cleanUpAfterStart,
  createFakeSwapFiles,
  DATA,
  doc,
  DOCUMENT,
  MARKER,
  real,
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
  /** What `PRAGMA quick_check` says. Default true. */
  readonly checkPasses?: boolean;
  /** Whether the user taps "Erneut versuchen" once, if the automatic run failed. */
  readonly retries?: boolean;
  readonly build?: string;
}

/** A delete or a rename that `losePower` can take back. Paths are as the app names them. */
export type FileChange =
  | { readonly kind: 'delete'; readonly path: string; readonly entries: FakeFileStatSnapshot }
  | { readonly kind: 'rename'; readonly from: string; readonly to: string };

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

const syncDeps: SyncDeps = {
  clock: { now: () => new Date(DEVICE_NOW) },
  newId: () => '017f22e2-79b0-7cc3-98c4-dc0c0c07398f',
};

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
 * back from the last to the first: a deleted entry is there again, whole, and a renamed one has its
 * earlier name with whatever was written into it since. A change stays if a later one that did reach
 * the disk is in its way.
 */
export function losePower(
  state: DeviceState,
  length = CUT_MARKER_LENGTH,
  lost: readonly FileChange[] = [],
): DeviceState {
  const { fileStat } = filesOf(state);
  for (const path of [real(MARKER), real(MARKER_PARTIAL)]) {
    const text = fileStat.textAt(path);
    if (text !== null) fileStat.addTextFile(path, text.slice(0, length));
  }
  const isFree = (path: string): boolean => fileStat.lstat(path) === null;
  for (const change of [...lost].reverse()) {
    if (change.kind === 'rename') {
      if (isFree(change.from) && !isFree(change.to)) {
        fileStat.move(real(change.to), real(change.from));
      }
    } else if (isFree(change.path)) {
      fileStat.restore([...fileStat.snapshot(), ...change.entries]);
    }
  }
  return { ...endProcess(state), files: fileStat.snapshot() };
}

/** The app is used after a start: the user `adds` `ADDED_ENTRY` or nothing, and the real cleanup runs. */
export function runSession(
  state: DeviceState,
  { adds = true }: { readonly adds?: boolean } = {},
): Pick<AppStartOutcome, 'after' | 'changes'> {
  const files = filesOf(state);
  if (adds) files.fileStat.addFile(real(ADDED_ENTRY), ADDED_ENTRY_SIZE);
  const changes: FileChange[] = [];
  cleanUpAfterStart(noteChanges(files, changes), DEVICE_NOW);
  // The cleanup deletes a guard file that stayed too; the fake keeps it outside `files`.
  return { after: { ...state, files: files.fileStat.snapshot(), guard: null }, changes };
}

/** `files` with everything it deletes and renames noted in `changes`. */
function noteChanges(files: FakeSwapFiles, changes: FileChange[]): FakeSwapFiles {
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
      files.rename(from, to);
      changes.push({ kind: 'rename', from, to });
    },
    removeFile: (path) => noted(path, () => files.removeFile(path)),
    removeDirectory: (path) => noted(path, () => files.removeDirectory(path)),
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

/** One start of the app as #304 will do it: the repair if it is needed, else the normal start. */
export async function startApp(state: DeviceState, start: AppStart = {}): Promise<AppStartOutcome> {
  const runtime = createRuntime(state, start);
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
 * R9 in the running app: writes `restore.json` with the real `writeRestoreMarker`. Only the marker's
 * own steps; the latch and the other steps of a restore are not taken here.
 */
export async function writeMarker(
  state: DeviceState,
  marker: RestoreMarker,
  start: Pick<AppStart, 'endsAt' | 'fails'> = {},
): Promise<MarkerWriteOutcome> {
  const runtime = createRuntime(state, start);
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

const textOf = (bytes: Uint8Array): string => String.fromCharCode(...bytes);
const bytesOf = (text: string): Uint8Array =>
  Uint8Array.from(text, (character) => character.charCodeAt(0));

/** Runs the steps of one start in order, and ends the app where the test says so. */
function createStepper({ endsAt, fails }: AppStart) {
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

/** One JavaScript runtime over `state`: its own slot and lock, and the ports of the repair. */
function createRuntime(state: DeviceState, start: AppStart) {
  const changes: FileChange[] = [];
  const files = noteChanges(filesOf(state), changes);
  const { steps, step, hasEnded } = createStepper(start);
  const scope: SlotScope = {};
  const lock = createDataLock();
  const violations: string[] = [];
  const reports: BackupReport[] = [];
  let { guard, latchHeld, openConnections } = state;
  let connections = 0;
  const databases = new WeakMap<FakeConnection, SyncDatabase>();

  const relative = (path: string): string => path.slice(DOCUMENT.length + 1);

  function connect(): FakeConnection {
    if (openConnections > 0) violations.push('a second connection to home.db');
    if (files.fileStat.lstat(`${DATA}/home.db`) === null) violations.push('opened without home.db');
    openConnections += 1;
    connections += 1;
    const connection = { id: connections };
    databases.set(connection, { connection } as unknown as SyncDatabase);
    return connection;
  }
  function databaseOf(connection: FakeConnection): SyncDatabase {
    const database = databases.get(connection);
    if (database === undefined) throw new Error('fake device: an unknown connection');
    return database;
  }
  const close = (): void =>
    step('close', { changes: true }, () => {
      openConnections -= 1;
    });
  const asOpenedDatabase = (connection: FakeConnection): OpenedDatabase => ({
    database: databaseOf(connection),
    close,
  });

  function startDatabase(): StartedDatabase {
    const connection = asOpenedDatabase(step('open normally', { changes: true }, connect));
    return {
      status: {
        kind: 'ready',
        database: connection.database as never,
        deviceId: syncDeps.newId() as never,
        snapshotPath: null,
      },
      connection,
      dataFolder: 'ready',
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
      lstat: (path) => step(`lstat ${relative(path)}`, {}, () => files.fileStat.lstat(path)),
      realpath: (path) =>
        step(`realpath ${relative(path)}`, {}, () => files.fileStat.realpath(path)),
    },
    rename: (from, to) =>
      step(`rename ${relative(from)} ${relative(to)}`, { changes: true }, () => {
        if (openConnections > 0 && (from === DATA || to === DATA)) {
          violations.push('renamed data/ under an open connection');
        }
        files.rename(from, to);
      }),
    createEmptyFile: (path) =>
      step(`create ${relative(path)}`, { changes: true }, () => files.createEmptyFile(path)),
    removeFile: (path) =>
      step(`delete ${relative(path)}`, { changes: true }, () => files.removeFile(path)),
    removeDirectory: (path) =>
      step(`delete ${relative(path)}`, { changes: true }, () => files.removeDirectory(path)),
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

  const options = (): RunRestoreRecoveryOptions<FakeConnection> => ({
    lock,
    noticeDrawn: Promise.resolve(),
    guardFile,
    build: () => start.build ?? DEVICE_BUILD,
    loadLatch: () =>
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
      })),
    loadRepair: (setUp) =>
      step('load file stat', {}, () => ({
        files: swapFiles,
        database: {
          open: async () => {
            const connection = step('open', { changes: true, waits: true }, connect);
            step('set up', {}, () => setUp(databaseOf(connection)));
            return connection;
          },
          quickCheck: async () =>
            step('quick check', { waits: true }, () => start.checkPasses ?? true),
          writeNumber: () => {
            violations.push('a start wrote the number of a restore');
          },
          close,
        },
        readMarker: () => readRestoreMarker(markerFiles),
        now: () => DEVICE_NOW,
      })),
    asOpenedDatabase,
    databaseStart: { files: createFakeDatabaseFiles(), syncDeps, reportError: () => undefined },
    startDatabase,
    report: (entry) => reports.push(entry),
    scope,
  });

  return {
    scope,
    steps,
    violations,
    reports,
    changes,
    hasEnded,
    markerFiles,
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
