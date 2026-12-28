/**
 * The fake document directory, database and state helpers of the restore swap's tests: the swap in
 * a running app (`restore-swap.test.ts`) and the start repair (`restore-recovery.test.ts`).
 * Outside `__tests__/`, because Jest runs every file there as a test file. Import it from tests
 * only.
 */
import { expect } from '@jest/globals';

import type { BackupReport } from '../services/backup/backup-service';
import { runLeftoverCleanup, type LeftoverFiles } from '../services/backup/leftover-cleanup';
import type { RestoreMarker, RestoreSafety } from '../services/backup/restore-marker';
import type { RestoreRecoveryFiles } from '../services/backup/restore-recovery';
import {
  swapRestoredData,
  type RestoredDatabase,
  type RestoreSource,
  type RestoreSwapFiles,
  type SwapRestoredDataOptions,
  type SwapRestoredDataOutcome,
} from '../services/backup/restore-swap';
import { craftDatabase, HEADER_OFFSETS } from './crafted-backup';
import { createFakeFileStat, type FakeFileStat } from './fake-file-stat';
import { cutShortZip, storedZip } from './stored-zip';

/** The document directory as the app names it, and where it really is (`/var` → `/private/var`). */
const DOCUMENT = '/var/doc';
const REAL_DOCUMENT = '/private/var/doc';

const PHOTO = 'photo/0194f3a2-7c1e-7abc-8def-0123456789ab.jpg';
const INVOICE = 'document/0194f3a2-7c1e-7abc-8def-0123456789ac.pdf';
const LOST_PHOTO = 'photo/0194f3a2-7c1e-7abc-8def-0123456789ad.jpg';
const OLD_PHOTO = 'photo/0194f3a2-7c1e-7abc-8def-0123456789ae.jpg';
const CREATED_AT = 1_798_761_600_000;

/** Sizes that tell the data sets and the safety backups apart. */
const OLD_DATABASE_SIZE = 1111;
const NEW_DATABASE_SIZE = 2222;
const PHOTO_SIZE = 1834;
const OLD_PHOTO_SIZE = 77;
const PENDING_ZIP_SIZE = 500;
const SAFETY_ZIP_SIZE = 400;

const doc = (name: string): string => `${DOCUMENT}/${name}`;
const real = (path: string): string => REAL_DOCUMENT + path.slice(DOCUMENT.length);

const DATA = doc('data');
const PREVIOUS = doc('data.previous');
const STAGING = doc('restore-staging');
const FAILED = doc('data.failed');
const DISCARD = doc('data.discard');
const DAMAGED = doc(`data.damaged-${CREATED_AT}`);
const MARKER = doc('restore.json');
const ROLLBACK = doc('restore-rollback.json');
const CHECK_STARTED = doc('restore-check.started');
const PENDING = doc('backups/safety/pending.zip');
const SAFETY = doc('backups/safety/safety.zip');

/** The entries `setUpRestore` tags, so a test finds them under any name (`FakeEntryTag.id`). */
const ENTRY_IDS = {
  old: 'old data',
  restored: 'restored data',
  pending: 'pending.zip',
  safety: 'earlier safety.zip',
  marker: 'marker',
} as const;

const markerFor = (safety: RestoreSafety, createdAt = CREATED_AT): RestoreMarker => ({
  createdAt,
  safety,
  files: [
    { path: PHOTO, size: PHOTO_SIZE },
    { path: INVOICE, size: 0 },
  ],
  missingFiles: [LOST_PHOTO],
});

/** A mutating call of the fake. */
type Mutation = 'rename' | 'createEmptyFile' | 'removeFile' | 'removeDirectory';

/** What a crash leaves: every mutation from then on throws and changes nothing. */
class SimulatedCrash extends Error {
  override readonly name = 'SimulatedCrash';
}

/** An injected failure of one call. */
class InjectedFailure extends Error {
  override readonly name = 'InjectedFailure';
}

/** The fake document directory with the files of a restore over it, a call log and failures. */
interface FakeSwapFiles extends RestoreSwapFiles, RestoreRecoveryFiles {
  readonly fileStat: FakeFileStat;
  /** Every mutation and database call, in order, with paths relative to the document directory. */
  readonly log: string[];
  /** Makes `mutation` on `path` throw from now on, without changing anything. */
  failOn(mutation: Mutation, path: string): void;
  /** After `count` more mutations landed, every further one throws and changes nothing. */
  crashAfter(count: number): void;
  /**
   * What `readHeader` returns, or the error it rejects with. By default null: a header with the
   * number in the tag of the file (`FakeEntryTag.restoreNumber`), if it has one.
   */
  databaseHeader: Uint8Array | Error | null;
}

/** The first 100 bytes of a database with the number of the restore `number`, or without one. */
function headerWith(number: number | undefined): Uint8Array {
  if (number === undefined) return craftDatabase(100);
  return craftDatabase(100, {
    [HEADER_OFFSETS.applicationId]: Math.floor(number / 2 ** 32),
    [HEADER_OFFSETS.userVersion]: number % 2 ** 32,
  });
}

/** Puts `number` into the header of the `home.db` in `folder`; null takes it out. */
function setNumber(stat: FakeFileStat, folder: string, number: number | null): void {
  stat.setTag(real(`${folder}/home.db`), number === null ? {} : { restoreNumber: number });
}

function createFakeSwapFiles(): FakeSwapFiles {
  const fileStat = createFakeFileStat();
  fileStat.addSymlink('/var', '/private/var');
  fileStat.addDirectory(REAL_DOCUMENT);
  const log: string[] = [];
  const failures = new Set<string>();
  let mutationsLeft = Number.POSITIVE_INFINITY;

  const relative = (path: string): string => path.slice(DOCUMENT.length + 1);
  const mutate = (mutation: Mutation, paths: readonly string[], action: () => void): void => {
    log.push(`${mutation} ${paths.map(relative).join(' ')}`);
    if (mutationsLeft <= 0) throw new SimulatedCrash();
    if (failures.has(`${mutation} ${paths[0] ?? ''}`)) throw new InjectedFailure();
    action();
    mutationsLeft -= 1;
  };
  const requireType = (path: string, type: 'file' | 'directory'): void => {
    if (fileStat.lstat(path)?.type !== type) throw new Error(`fake: no ${type}`);
  };
  const requireNothing = (path: string): void => {
    if (fileStat.lstat(path) !== null) throw new Error('fake: entry exists');
  };

  const files: FakeSwapFiles = {
    documentDirectory: DOCUMENT,
    fileStat,
    log,
    databaseHeader: null,
    list: (path) => namesIn(fileStat, path),
    readHeader: async (path) => {
      log.push(`read-header ${relative(path)}`);
      if (files.databaseHeader instanceof Error) throw files.databaseHeader;
      return files.databaseHeader ?? headerWith(fileStat.tagAt(real(path)).restoreNumber);
    },
    rename: (from, to) =>
      mutate('rename', [from, to], () => {
        requireNothing(to);
        fileStat.move(real(from), real(to));
      }),
    createEmptyFile: (path) =>
      mutate('createEmptyFile', [path], () => {
        requireNothing(path);
        fileStat.addFile(real(path), 0);
      }),
    removeFile: (path) =>
      mutate('removeFile', [path], () => {
        requireType(path, 'file');
        fileStat.remove(real(path));
      }),
    removeDirectory: (path) =>
      mutate('removeDirectory', [path], () => {
        requireType(path, 'directory');
        fileStat.remove(real(path));
      }),
    failOn: (mutation, path) => {
      failures.add(`${mutation} ${path}`);
    },
    crashAfter: (count) => {
      mutationsLeft = count;
    },
  };
  return files;
}

/** The connection the fake database hands out. */
interface FakeConnection {
  readonly id: number;
}

/** How the fake database behaves. */
interface FakeDatabaseBehaviour {
  openError?: Error;
  /** The quick check's answer, or the error it throws. */
  quickCheck?: boolean | Error;
  /** What writing the number throws; `databaseHeader` says what the file holds then. */
  numberError?: Error;
  closeError?: Error;
}

function createFakeDatabase(
  { log, fileStat }: Pick<FakeSwapFiles, 'log' | 'fileStat'>,
  behaviour: FakeDatabaseBehaviour,
): RestoredDatabase<FakeConnection> {
  let opened = 0;
  return {
    open: async () => {
      log.push('open');
      if (behaviour.openError !== undefined) throw behaviour.openError;
      opened += 1;
      return { id: opened };
    },
    quickCheck: async (connection) => {
      log.push(`quick-check ${connection.id}`);
      const answer = behaviour.quickCheck ?? true;
      if (answer instanceof Error) throw answer;
      return answer;
    },
    writeNumber: (connection, number) => {
      log.push(`write-number ${connection.id} ${number}`);
      if (behaviour.numberError !== undefined) throw behaviour.numberError;
      setNumber(fileStat, DATA, number);
    },
    close: (connection) => {
      log.push(`close ${connection.id}`);
      if (behaviour.closeError !== undefined) throw behaviour.closeError;
    },
  };
}

/** The state before R11: old data, staged data, the marker, and the safety backups asked for. */
interface Setup {
  safety?: RestoreSafety;
  /** Whether `pending.zip` exists; default: whether `safety` is `zip`. */
  pending?: boolean;
  /** Whether a `safety.zip` of an earlier restore exists; default true. */
  earlierSafety?: boolean;
  /** `R11-second` for a restore interrupted between R11's renames; default `R11`. */
  row?: 'R11' | 'R11-second';
  /** What the user picked; default `other`. */
  source?: RestoreSource;
  /** Empties `document-out/`; by default it does nothing. */
  removeDocumentCopies?: SwapRestoredDataOptions<unknown>['removeDocumentCopies'];
}

function setUpRestore(files: FakeSwapFiles, setup: Setup = {}): RestoreMarker {
  const safety = setup.safety ?? 'zip';
  const stat = files.fileStat;
  stat.addFile(real(`${DATA}/home.db`), OLD_DATABASE_SIZE);
  stat.addFile(real(`${DATA}/files/${OLD_PHOTO}`), OLD_PHOTO_SIZE);
  stat.addFile(real(`${STAGING}/home.db`), NEW_DATABASE_SIZE);
  stat.addFile(real(`${STAGING}/files/${PHOTO}`), PHOTO_SIZE);
  stat.addFile(real(`${STAGING}/files/${INVOICE}`), 0);
  stat.addFile(real(MARKER), 200);
  stat.addDirectory(real(doc('backups/safety')));
  if (setup.pending ?? safety === 'zip') stat.addFile(real(PENDING), PENDING_ZIP_SIZE);
  if (setup.earlierSafety ?? true) stat.addFile(real(SAFETY), SAFETY_ZIP_SIZE);
  const tagged = [
    [DATA, ENTRY_IDS.old],
    [STAGING, ENTRY_IDS.restored],
    [MARKER, ENTRY_IDS.marker],
    [PENDING, ENTRY_IDS.pending],
    [SAFETY, ENTRY_IDS.safety],
  ] as const;
  for (const [path, id] of tagged) {
    if (stat.lstat(path) !== null) stat.setTag(real(path), { id });
  }
  stat.setTag(real(DATA), { id: ENTRY_IDS.old, used: true });
  if (setup.row === 'R11-second') stat.move(real(DATA), real(PREVIOUS));
  return markerFor(safety);
}

interface Fixture {
  readonly files: FakeSwapFiles;
  readonly database: ReturnType<typeof createFakeDatabase>;
  readonly reports: BackupReport[];
  readonly marker: RestoreMarker;
  run(): Promise<SwapRestoredDataOutcome<FakeConnection>>;
}

function fixture(setup: Setup = {}, behaviour: FakeDatabaseBehaviour = {}): Fixture {
  const files = createFakeSwapFiles();
  const marker = setUpRestore(files, setup);
  const database = createFakeDatabase(files, behaviour);
  const reports: BackupReport[] = [];
  const source = setup.source ?? 'other';
  return {
    files,
    database,
    reports,
    marker,
    run: () =>
      swapRestoredData({
        files,
        database,
        marker,
        source,
        removeDocumentCopies: setup.removeDocumentCopies ?? (() => undefined),
        report: (entry) => reports.push(entry),
      }),
  };
}

/** Which data set a folder holds, judged by the sizes. */
type DataSet = 'old' | 'restored' | 'missing' | 'other';

function dataSetAt(stat: FakeFileStat, folder: string): DataSet {
  const type = stat.lstat(folder)?.type;
  if (type === undefined) return 'missing';
  if (type !== 'directory') return 'other';
  const size = (path: string): number | null => {
    const entry = stat.lstat(`${folder}/${path}`);
    return entry?.type === 'file' ? entry.size : null;
  };
  if (size('home.db') === OLD_DATABASE_SIZE && size(`files/${OLD_PHOTO}`) === OLD_PHOTO_SIZE) {
    return 'old';
  }
  if (
    size('home.db') === NEW_DATABASE_SIZE &&
    size(`files/${PHOTO}`) === PHOTO_SIZE &&
    size(`files/${INVOICE}`) === 0
  ) {
    return 'restored';
  }
  return 'other';
}

/**
 * What a step of the running restore leaves, by the names in the document directory (the rows of
 * ADR-0012 §5). A start does not decide by them any more (ADR-0055 §3).
 */
type StartUpRow =
  | 'normal'
  | 'R11'
  | 'R11-second'
  | 'R12'
  | 'finish-pass'
  | 'rollback-first'
  | 'rollback-second'
  | 'rollback-finish'
  | 'anything-else';

function startUpRow(stat: FakeFileStat): StartUpRow {
  const has = (path: string): boolean => stat.lstat(path) !== null;
  const marker = has(MARKER);
  const rollback = has(ROLLBACK);
  const data = has(DATA);
  const previous = has(PREVIOUS);
  const staging = has(STAGING);
  if (marker && rollback) return 'anything-else';
  if (marker) {
    if (data && !previous && staging) return 'R11';
    if (!data && previous && staging) return 'R11-second';
    if (data && previous && !staging) return 'R12';
    if (data && !previous && !staging) return 'finish-pass';
    return 'anything-else';
  }
  if (rollback) {
    if (staging) return 'anything-else';
    if (data && previous) return 'rollback-first';
    if (!data && previous) return 'rollback-second';
    if (data && !previous) return 'rollback-finish';
    return 'anything-else';
  }
  return data && !previous && !has(FAILED) ? 'normal' : 'anything-else';
}

/** Where the complete old and restored data sit in each row; what the start relies on. */
function expectCompleteData(stat: FakeFileStat, row: StartUpRow, passed: boolean): void {
  switch (row) {
    case 'R11':
      expect([dataSetAt(stat, DATA), dataSetAt(stat, STAGING)]).toEqual(['old', 'restored']);
      return;
    case 'R11-second':
      expect([dataSetAt(stat, PREVIOUS), dataSetAt(stat, STAGING)]).toEqual(['old', 'restored']);
      return;
    case 'R12':
    case 'rollback-first':
      expect([dataSetAt(stat, DATA), dataSetAt(stat, PREVIOUS)]).toEqual(['restored', 'old']);
      return;
    case 'finish-pass':
      expect(dataSetAt(stat, DATA)).toBe('restored');
      return;
    case 'rollback-second':
      expect(dataSetAt(stat, PREVIOUS)).toBe('old');
      return;
    case 'rollback-finish':
      expect(dataSetAt(stat, DATA)).toBe('old');
      return;
    case 'normal':
      expect(dataSetAt(stat, DATA)).toBe(passed ? 'restored' : 'old');
      return;
    case 'anything-else':
      throw new Error('a state the start-up table does not know');
  }
}

/** The names of the entries stored directly in the folder `path`. */
function namesIn(stat: FakeFileStat, path: string): string[] {
  const folder = `${real(path)}/`;
  return stat
    .snapshot()
    .filter(([entry]) => entry.startsWith(folder))
    .map(([entry]) => entry.slice(folder.length))
    .filter((name) => !name.includes('/'));
}

/** The bytes of the file stored at `path` that was added with a text, one per character, or null. */
function bytesAt(stat: FakeFileStat, path: string): Uint8Array | null {
  const text = stat.textAt(real(path));
  return text === null ? null : Uint8Array.from(text, (character) => character.charCodeAt(0));
}

/**
 * The file operations of the real leftover cleanup over `files`. A ZIP with a text ends as its bytes do
 * (the manual backups of `fake-device-backup.ts`); one without ends intact if it has its full size.
 */
function leftoverFilesOf(files: FakeSwapFiles): LeftoverFiles {
  const stat = files.fileStat;
  return {
    documentDirectory: DOCUMENT,
    kind: (path) => {
      const type = stat.lstat(path)?.type ?? 'missing';
      if (type === 'symlink' || type === 'other') throw new Error('unexpected entry');
      return type;
    },
    list: (path) => namesIn(stat, path),
    size: (path) => {
      const size = sizeOf(stat, path);
      if (size === null) throw new Error('fake: no regular file');
      return size;
    },
    removeFile: (path) => files.removeFile(path),
    removeDirectory: (path) => files.removeDirectory(path),
    clearDirectory: () => ({ keptByName: 0, refused: [] }),
    rename: (from, to) => files.rename(from, to),
    readEnd: (path, maxLength) => {
      const isWhole = [PENDING_ZIP_SIZE, SAFETY_ZIP_SIZE].includes(sizeOf(stat, path) ?? 0);
      const bytes = bytesAt(stat, path) ?? (isWhole ? storedZip() : cutShortZip());
      return { size: bytes.length, tail: bytes.slice(Math.max(0, bytes.length - maxLength)) };
    },
    readStart: (path, maxLength) => ({
      size: sizeOf(stat, path) ?? 0,
      start: headerWith(stat.tagAt(real(path)).restoreNumber).slice(0, maxLength),
    }),
  };
}

/** The steps of the cleanup that only name what a start tolerates. */
const TOLERATED_STEPS: readonly string[] = ['data-previous', 'restore-marker'];

/** The real leftover cleanup of a normal start at `now`, next to what this start tolerates. */
function cleanUpAfterStart(
  files: FakeSwapFiles,
  now: number,
  toleratedMarkers: readonly string[] = [],
): void {
  const stat = files.fileStat;
  const isBlocked = toleratedMarkers.some((name) => stat.lstat(doc(name)) !== null);
  const result = runLeftoverCleanup({
    files: leftoverFilesOf(files),
    now: () => now,
    reportError: (error) => {
      if (!isBlocked || !TOLERATED_STEPS.includes(error.step)) throw error;
    },
    snapshotWritesSettled: () => false,
    toleratedMarkers,
  });
  expect(result).toBe(isBlocked ? 'restore-blocked' : 'done');
}

/** The size of the regular file at `path`, or null. */
function sizeOf(stat: FakeFileStat, path: string): number | null {
  const entry = stat.lstat(path);
  return entry?.type === 'file' ? entry.size : null;
}

export {
  bytesAt,
  CHECK_STARTED,
  cleanUpAfterStart,
  createFakeDatabase,
  createFakeSwapFiles,
  CREATED_AT,
  DAMAGED,
  DATA,
  dataSetAt,
  DISCARD,
  doc,
  DOCUMENT,
  ENTRY_IDS,
  expectCompleteData,
  FAILED,
  fixture,
  headerWith,
  InjectedFailure,
  INVOICE,
  leftoverFilesOf,
  LOST_PHOTO,
  MARKER,
  markerFor,
  PENDING,
  PENDING_ZIP_SIZE,
  PHOTO,
  PHOTO_SIZE,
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
};
export type {
  FakeConnection,
  FakeDatabaseBehaviour,
  FakeSwapFiles,
  Fixture,
  Mutation,
  Setup,
  StartUpRow,
};
