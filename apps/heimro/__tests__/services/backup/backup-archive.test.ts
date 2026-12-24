import { describe, expect, it } from '@jest/globals';
import {
  copyBackupEntries,
  crc32,
  readBackupManifest,
  readBackupManifestBytes,
  STORAGE_RESERVE_BYTES,
  ZIP_READ_CHUNK_BYTES,
  type BackupManifestEntry,
  type BackupSnapshot,
  type ZipByteSource,
} from '@nordbrise/home-core';

import { BACKUP_APP } from '../../../services/backup/backup-app';
import {
  ArchiveLayoutMismatchError,
  BackupArchiveError,
  BackupPathUnsafeError,
  FileChangedError,
  writeBackupArchive,
  type BackupArchiveFailure,
  type BackupArchiveFiles,
  type ReadableFile,
  type WriteBackupArchiveOptions,
} from '../../../services/backup/backup-archive';
import { FileTruncatedError, InvalidFileHandleError } from '../../../services/backup/file-digest';
import { FreeStorageUnknownError } from '../../../services/backup/snapshot-files';
import { createNobleSha256, type CreateSha256 } from '../../../services/backup/sha256';
import { createFakeFileStat, type FakeFileStat } from '../../../test-support/fake-file-stat';

const DOCUMENT = '/doc';
const BACKUP_WORK = `${DOCUMENT}/backup-work`;
const DATABASE_PATH = `${BACKUP_WORK}/database.sqlite`;
const STORED_FILES = `${DOCUMENT}/data/files`;
const BACKUP_FOLDER = `${DOCUMENT}/backups/manual/1798761600000`;
const PARTIAL_PATH = `${BACKUP_FOLDER}/wallory-backup.zip.partial`;

const PHOTO = 'photo/0194f3a2-7c1e-7abc-8def-0123456789ab.jpg';
const DOCUMENT_FILE = 'document/0194f3a2-7c1e-7abc-8def-0123456789ac.pdf';
const MISSING = 'photo/0194f3a2-7c1e-7abc-8def-0123456789ad.jpg';
const PLENTY_OF_STORAGE = 10 * STORAGE_RESERVE_BYTES;

/** Synthetic bytes of `length`, different for each `seed`, with ZIP signatures inside. */
function bytes(length: number, seed: number): Uint8Array {
  const data = new Uint8Array(length).map((_, index) => (index * 31 + seed) % 256);
  // A local header signature inside the data must come back unchanged (#58).
  data.set([0x50, 0x4b, 0x03, 0x04].slice(0, length));
  return data;
}

/** What a test sets up and what the fake recorded. */
interface Scenario {
  /** The current content of each file, by plain path; a test changes it to model a change. */
  readonly contents: Map<string, Uint8Array>;
  readonly fileStat: FakeFileStat;
  freeStorage: number | null;
  /** Called on each `openForReading`, with how often that path was opened before. */
  onOpen: (path: string, earlierOpens: number) => void;
  /** Makes a read return this instead of the data (once set, for every read of the path). */
  readOverride: Map<string, () => Uint8Array>;
  createError: Error | null;
  writeError: Error | null;
  readCloseError: Error | null;
  targetCloseError: Error | null;
  /** Every call, as `open <path>`, `close <path>`, `create <path>`, `closeTarget`. */
  readonly calls: string[];
  /** The bytes written to the partial file, in order. */
  readonly written: Uint8Array[];
  readonly files: BackupArchiveFiles;
}

function scenario(): Scenario {
  const fileStat = createFakeFileStat();
  fileStat.addDirectory(BACKUP_WORK);
  fileStat.addDirectory(BACKUP_FOLDER);
  fileStat.addDirectory(STORED_FILES);
  const opens = new Map<string, number>();
  const state: Scenario = {
    contents: new Map(),
    fileStat,
    freeStorage: PLENTY_OF_STORAGE,
    onOpen: () => undefined,
    readOverride: new Map(),
    createError: null,
    writeError: null,
    readCloseError: null,
    targetCloseError: null,
    calls: [],
    written: [],
    files: {
      fileStat,
      availableDiskSpace: () => state.freeStorage,
      openForReading: (path) => {
        const earlier = opens.get(path) ?? 0;
        opens.set(path, earlier + 1);
        state.onOpen(path, earlier);
        state.calls.push(`open ${path}`);
        return readable(state, path);
      },
      createNew: (path) => {
        state.calls.push(`create ${path}`);
        if (state.createError !== null) throw state.createError;
        return {
          writeBytes: (chunk) => {
            if (state.writeError !== null) return Promise.reject(state.writeError);
            state.written.push(Uint8Array.from(chunk));
            return Promise.resolve();
          },
          close: () => {
            state.calls.push('closeTarget');
            if (state.targetCloseError !== null) throw state.targetCloseError;
          },
        };
      },
    },
  };
  return state;
}

/** A read handle over the content of `path` at the time it was opened. */
function readable(state: Scenario, path: string): ReadableFile {
  const data = state.contents.get(path);
  if (data === undefined) throw new Error('no such file in the scenario');
  const handle: ReadableFile = {
    offset: 0,
    size: data.length,
    readBytes: (length) => {
      const start = handle.offset ?? 0;
      const chunk = state.readOverride.get(path)?.() ?? data.slice(start, start + length);
      handle.offset = start + chunk.length;
      return Promise.resolve(Uint8Array.from(chunk));
    },
    close: () => {
      state.calls.push(`close ${path}`);
      if (state.readCloseError !== null) throw state.readCloseError;
    },
  };
  return handle;
}

/** Adds the working copy and the stored files to `state`, and returns their snapshot. */
function withSnapshot(
  state: Scenario,
  files: readonly (readonly [string, Uint8Array])[] = [
    [DOCUMENT_FILE, bytes(3, 1)],
    [PHOTO, bytes(ZIP_READ_CHUNK_BYTES + 7, 2)],
  ],
): BackupSnapshot {
  const database = bytes(4096, 3);
  state.contents.set(DATABASE_PATH, database);
  state.fileStat.addFile(DATABASE_PATH, database.length);
  for (const [storedPath, data] of files) {
    state.contents.set(`${STORED_FILES}/${storedPath}`, data);
  }
  return {
    databasePath: DATABASE_PATH,
    createdAt: 1_798_761_600_000,
    schemaVersion: 3,
    checks: 'full',
    files: files.map(([storedPath, data]) => ({ storedPath, size: data.length })),
    missingFiles: [MISSING],
    liveDataSynced: true,
  };
}

function optionsFor(
  state: Scenario,
  overrides: Partial<WriteBackupArchiveOptions> = {},
): WriteBackupArchiveOptions {
  return {
    documentDirectory: DOCUMENT,
    partialPath: PARTIAL_PATH,
    files: state.files,
    createSha256: createNobleSha256,
    ...overrides,
  };
}

function concat(chunks: readonly Uint8Array[]): Uint8Array {
  const all = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    all.set(chunk, offset);
    offset += chunk.length;
  }
  return all;
}

function sha256Of(data: Uint8Array): string {
  const hash = createNobleSha256();
  hash.update(data);
  return hash.digestHex();
}

function sourceOver(archive: Uint8Array): ZipByteSource {
  return {
    size: archive.length,
    read: (offset, length) => Promise.resolve(archive.slice(offset, offset + length)),
  };
}

/** Reads `archive` back as a restore would (R1–R3): the manifest and every entry's data. */
async function readBack(archive: Uint8Array) {
  const source = sourceOver(archive);
  const manifestBytes = await readBackupManifestBytes(source);
  if (!manifestBytes.ok) throw new Error(`not readable: ${manifestBytes.error.code}`);
  const verdict = readBackupManifest(manifestBytes.value, { fileSize: archive.length });
  if (!verdict.ok) throw new Error(`manifest refused: ${verdict.error.code}`);
  const { manifest } = verdict.value;
  const data = new Map<string, Uint8Array[]>();
  const copied = await copyBackupEntries({
    source,
    manifestBytes: manifestBytes.value,
    entries: manifest.entries,
    sink: {
      openEntry: (entry: BackupManifestEntry) => {
        const chunks: Uint8Array[] = [];
        data.set(entry.path, chunks);
        return Promise.resolve({
          write: (chunk: Uint8Array) => {
            chunks.push(Uint8Array.from(chunk));
            return Promise.resolve();
          },
          close: () => Promise.resolve(),
        });
      },
    },
  });
  if (!copied.ok) throw new Error(`entries refused: ${copied.error.code}`);
  return {
    manifestBytes: manifestBytes.value,
    manifest,
    data: new Map([...data].map(([path, chunks]) => [path, concat(chunks)])),
  };
}

/** The rejection of `writing`, which must be a `BackupArchiveError`. */
async function failureOf(writing: Promise<unknown>): Promise<BackupArchiveError> {
  const error: unknown = await writing.then(
    () => null,
    (rejection: unknown) => rejection,
  );
  if (!(error instanceof BackupArchiveError)) throw new Error('expected a BackupArchiveError');
  return error;
}

const failed = (
  step: 'B5' | 'B6' | 'B7',
  reason: 'file-changed' | 'error',
): BackupArchiveFailure => ({ code: 'archive-failed', step, reason });

describe('writeBackupArchive', () => {
  describe('the archive (B7)', () => {
    it('writes manifest, database and files in snapshot order, readable by the strict reader', async () => {
      const state = scenario();
      const snapshot = withSnapshot(state);

      const written = await writeBackupArchive(snapshot, optionsFor(state));

      const archive = concat(state.written);
      expect(written.archiveSize).toBe(archive.length);
      expect(written.partialPath).toBe(PARTIAL_PATH);
      const back = await readBack(archive);
      expect(back.manifest.entries.map(({ path }) => path)).toEqual([
        'database.sqlite',
        `files/${DOCUMENT_FILE}`,
        `files/${PHOTO}`,
      ]);
      expect(back.manifest.entries).toEqual(
        written.entries.map(({ path, size, sha256 }) => ({ path, size, sha256 })),
      );
      for (const entry of back.manifest.entries) {
        const source =
          entry.path === 'database.sqlite'
            ? DATABASE_PATH
            : `${STORED_FILES}/${entry.path.slice('files/'.length)}`;
        const expected = state.contents.get(source);
        expect(back.data.get(entry.path)).toEqual(expected);
        expect(entry.sha256).toBe(sha256Of(expected ?? new Uint8Array()));
        const writtenEntry = written.entries.find(({ path }) => path === entry.path);
        expect(writtenEntry?.crc32).toBe(crc32(expected ?? new Uint8Array()));
      }
    });

    it('records the snapshot, the build constants and the missing files in the manifest', async () => {
      const state = scenario();
      await writeBackupArchive(withSnapshot(state), optionsFor(state));

      const { manifest, manifestBytes } = await readBack(concat(state.written));
      expect(manifest.schemaVersion).toBe(3);
      expect(manifest.createdAt).toBe(1_798_761_600_000);
      expect(manifest.app).toEqual(BACKUP_APP);
      expect(manifest.missingFiles).toEqual([MISSING]);
      // The manifest's bytes sit unchanged right after the first local header.
      const archive = concat(state.written);
      const start = 30 + 'manifest.json'.length;
      expect(archive.slice(start, start + manifestBytes.length)).toEqual(manifestBytes);
    });

    it('writes a backup without files', async () => {
      const state = scenario();
      await writeBackupArchive(withSnapshot(state, []), optionsFor(state));
      const { manifest } = await readBack(concat(state.written));
      expect(manifest.entries.map(({ path }) => path)).toEqual(['database.sqlite']);
    });

    it('closes every file it opened, and the partial file last', async () => {
      const state = scenario();
      await writeBackupArchive(withSnapshot(state), optionsFor(state));

      const opened = state.calls.filter((call) => call.startsWith('open ')).length;
      const closed = state.calls.filter((call) => call.startsWith('close ')).length;
      expect(opened).toBe(6); // three entries, hashed in B6 and read again in B7
      expect(closed).toBe(opened);
      expect(state.calls.at(-1)).toBe('closeTarget');
      expect(state.calls.filter((call) => call.startsWith('create '))).toEqual([
        `create ${PARTIAL_PATH}`,
      ]);
    });

    it('hashes every entry before it creates the partial file', async () => {
      const state = scenario();
      await writeBackupArchive(withSnapshot(state), optionsFor(state));
      const created = state.calls.indexOf(`create ${PARTIAL_PATH}`);
      expect(state.calls.slice(0, created).filter((call) => call.startsWith('open '))).toHaveLength(
        3,
      );
    });
  });

  describe('B5: caps and space, before anything is read or written', () => {
    it('refuses a backup over a cap of format v1 with backup-too-large', async () => {
      const state = scenario();
      const snapshot = {
        ...withSnapshot(state),
        missingFiles: Array.from({ length: 100_001 }, (_, index) => `photo/${index}.jpg`),
      };

      const error = await failureOf(writeBackupArchive(snapshot, optionsFor(state)));

      expect(error.detail).toEqual({
        code: 'backup-too-large',
        cap: 'missing-files',
        actual: 100_001,
        limit: 100_000,
      });
      expect(state.calls).toEqual([]);
    });

    it('needs the snapshot, the archive and the reserve free, exactly', async () => {
      const probe = scenario();
      const { archiveSize } = await writeBackupArchive(withSnapshot(probe), optionsFor(probe));
      const bytesNeeded = 4096 + archiveSize + STORAGE_RESERVE_BYTES;

      const enough = scenario();
      enough.freeStorage = bytesNeeded;
      await expect(
        writeBackupArchive(withSnapshot(enough), optionsFor(enough)),
      ).resolves.toMatchObject({ archiveSize });

      const short = scenario();
      short.freeStorage = bytesNeeded - 1;
      const error = await failureOf(writeBackupArchive(withSnapshot(short), optionsFor(short)));
      expect(error.detail).toEqual({
        code: 'insufficient-storage',
        bytesNeeded,
        bytesAvailable: bytesNeeded - 1,
      });
      expect(short.calls).toEqual([]);
    });

    it.each([null, Number.NaN, -1])('ends with error for the free storage %p', async (free) => {
      const state = scenario();
      state.freeStorage = free;
      const error = await failureOf(writeBackupArchive(withSnapshot(state), optionsFor(state)));
      expect(error.detail).toEqual(failed('B5', 'error'));
      expect(error.cause).toBeInstanceOf(FreeStorageUnknownError);
      expect(state.calls).toEqual([]);
    });

    it.each<[string, (state: Scenario) => Partial<WriteBackupArchiveOptions>, string]>([
      [
        'backup-work is a link',
        (state) => {
          state.fileStat.addDirectory('/elsewhere');
          state.fileStat.addSymlink(`${DOCUMENT}/linked/backup-work`, '/elsewhere');
          return { documentDirectory: `${DOCUMENT}/linked` };
        },
        'backup-work-not-a-folder',
      ],
      [
        'backup-work is missing',
        () => ({ documentDirectory: '/other' }),
        'backup-work-not-a-folder',
      ],
      [
        'the partial file exists',
        (state) => {
          state.fileStat.addFile(PARTIAL_PATH, 0);
          return {};
        },
        'partial-target',
      ],
      [
        'the partial path is no .zip.partial',
        () => ({ partialPath: `${BACKUP_FOLDER}/wallory-backup.zip` }),
        'partial-target',
      ],
      [
        'the partial folder is missing',
        () => ({ partialPath: `${DOCUMENT}/backups/manual/2/wallory-backup.zip.partial` }),
        'partial-target',
      ],
      [
        'the partial folder is a link',
        (state) => {
          state.fileStat.addSymlink(`${DOCUMENT}/backups/manual/3`, BACKUP_FOLDER);
          return { partialPath: `${DOCUMENT}/backups/manual/3/wallory-backup.zip.partial` };
        },
        'partial-target',
      ],
    ])('refuses when %s, before anything is read', async (_case, setUp, reason) => {
      const state = scenario();
      const snapshot = withSnapshot(state);
      const error = await failureOf(writeBackupArchive(snapshot, optionsFor(state, setUp(state))));

      expect(error.detail).toEqual(failed('B5', 'error'));
      expect(error.cause).toBeInstanceOf(BackupPathUnsafeError);
      expect(error.cause).toMatchObject({ reason });
      expect(state.calls).toEqual([]);
    });

    it.each<[string, (state: Scenario) => string]>([
      ['outside backup-work', () => `${DOCUMENT}/data/home.db`],
      [
        'a link',
        (state) => {
          state.fileStat.addSymlink(`${BACKUP_WORK}/linked.sqlite`, DATABASE_PATH);
          return `${BACKUP_WORK}/linked.sqlite`;
        },
      ],
      ['missing', () => `${BACKUP_WORK}/missing.sqlite`],
    ])('refuses a working copy %s', async (_case, pathOf) => {
      const state = scenario();
      const snapshot = { ...withSnapshot(state), databasePath: pathOf(state) };
      const error = await failureOf(writeBackupArchive(snapshot, optionsFor(state)));
      expect(error.cause).toMatchObject({ reason: 'database-misplaced' });
      expect(state.calls).toEqual([]);
    });
  });

  describe('B6: the hash pass', () => {
    it('ends with file-changed when a file is not the size B4 found', async () => {
      const state = scenario();
      const snapshot = withSnapshot(state);
      state.contents.set(`${STORED_FILES}/${PHOTO}`, bytes(10, 9));

      const error = await failureOf(writeBackupArchive(snapshot, optionsFor(state)));

      expect(error.detail).toEqual(failed('B6', 'file-changed'));
      expect(error.cause).toBeInstanceOf(FileChangedError);
      expect(state.calls.filter((call) => call.startsWith('create '))).toEqual([]);
    });

    it('ends with file-changed when a file gets shorter while it is read', async () => {
      const state = scenario();
      const snapshot = withSnapshot(state);
      state.readOverride.set(`${STORED_FILES}/${DOCUMENT_FILE}`, () => new Uint8Array(0));

      const error = await failureOf(writeBackupArchive(snapshot, optionsFor(state)));

      expect(error.detail).toEqual(failed('B6', 'file-changed'));
      expect(error.cause).toBeInstanceOf(FileTruncatedError);
      expect(state.calls).toContain(`close ${STORED_FILES}/${DOCUMENT_FILE}`);
    });

    it('ends with error for a broken handle (InvalidFileHandleError)', async () => {
      const state = scenario();
      const snapshot = withSnapshot(state);
      state.readOverride.set(DATABASE_PATH, () => new Uint8Array(ZIP_READ_CHUNK_BYTES + 1));

      const error = await failureOf(writeBackupArchive(snapshot, optionsFor(state)));

      expect(error.detail).toEqual(failed('B6', 'error'));
      expect(error.cause).toBeInstanceOf(InvalidFileHandleError);
    });

    it('ends with error when a file cannot be opened', async () => {
      const state = scenario();
      const snapshot = withSnapshot(state);
      const unreadable = new Error('EACCES');
      state.onOpen = (path) => {
        if (path.endsWith(PHOTO)) throw unreadable;
      };

      const error = await failureOf(writeBackupArchive(snapshot, optionsFor(state)));

      expect(error.detail).toEqual(failed('B6', 'error'));
      expect(error.cause).toBe(unreadable);
    });

    it('ends with error when a handle cannot be closed after a good read', async () => {
      const state = scenario();
      const snapshot = withSnapshot(state);
      state.readCloseError = new Error('EIO on close');

      const error = await failureOf(writeBackupArchive(snapshot, optionsFor(state)));

      expect(error.detail).toEqual(failed('B6', 'error'));
      expect(error.cause).toBe(state.readCloseError);
    });

    it('maps by the failure, not the close error, when both fail', async () => {
      const state = scenario();
      const snapshot = withSnapshot(state);
      state.readOverride.set(DATABASE_PATH, () => new Uint8Array(0));
      state.readCloseError = new Error('EIO on close');

      const error = await failureOf(writeBackupArchive(snapshot, optionsFor(state)));

      expect(error.detail).toEqual(failed('B6', 'file-changed'));
      expect(error.cause).toMatchObject({
        failure: expect.any(FileTruncatedError),
        closeError: state.readCloseError,
      });
    });
  });

  describe('B7: a file that changed after the hash pass', () => {
    it('ends with file-changed when the content differs at the same size', async () => {
      const state = scenario();
      const snapshot = withSnapshot(state);
      const photoPath = `${STORED_FILES}/${PHOTO}`;
      const original = state.contents.get(photoPath) ?? new Uint8Array();
      state.onOpen = (path, earlierOpens) => {
        if (path === photoPath && earlierOpens === 1) {
          const changed = Uint8Array.from(original);
          changed[changed.length - 1] = (changed.at(-1) ?? 0) ^ 0xff;
          state.contents.set(photoPath, changed);
        }
      };

      const error = await failureOf(writeBackupArchive(snapshot, optionsFor(state)));

      expect(error.detail).toEqual(failed('B7', 'file-changed'));
      expect(state.calls).toContain(`close ${photoPath}`);
      expect(state.calls.at(-1)).toBe('closeTarget');
    });

    it('ends with file-changed before writing a byte of a file that grew', async () => {
      const state = scenario();
      const snapshot = withSnapshot(state, [[DOCUMENT_FILE, bytes(3, 1)]]);
      const documentPath = `${STORED_FILES}/${DOCUMENT_FILE}`;
      state.onOpen = (path, earlierOpens) => {
        if (path === documentPath && earlierOpens === 1) state.contents.set(path, bytes(4, 1));
      };

      const error = await failureOf(writeBackupArchive(snapshot, optionsFor(state)));

      expect(error.detail).toEqual(failed('B7', 'file-changed'));
      // Manifest header and bytes, database header and data, then only the document's header.
      expect(state.written).toHaveLength(5);
    });

    it('ends with error, not file-changed, if only B7 cannot read the size of a file', async () => {
      const state = scenario();
      const snapshot = withSnapshot(state, [[DOCUMENT_FILE, bytes(3, 1)]]);
      const documentPath = `${STORED_FILES}/${DOCUMENT_FILE}`;
      let opens = 0;
      const files: BackupArchiveFiles = {
        ...state.files,
        openForReading: (path) => {
          const file = state.files.openForReading(path);
          if (path !== documentPath) return file;
          opens += 1;
          return opens === 2 ? { ...file, size: null } : file;
        },
      };

      const error = await failureOf(writeBackupArchive(snapshot, optionsFor(state, { files })));

      expect(error.detail).toEqual(failed('B7', 'error'));
      expect(error.cause).toBeInstanceOf(InvalidFileHandleError);
      expect(state.written).toHaveLength(5);
      expect(state.calls.slice(-2)).toEqual([`close ${documentPath}`, 'closeTarget']);
    });
  });

  it('maps by the first failure when the read handle and the partial file both fail to close', async () => {
    const state = scenario();
    const snapshot = withSnapshot(state, [[DOCUMENT_FILE, bytes(3, 1)]]);
    const documentPath = `${STORED_FILES}/${DOCUMENT_FILE}`;
    state.onOpen = (path, earlierOpens) => {
      if (path !== documentPath || earlierOpens !== 1) return;
      state.readOverride.set(path, () => new Uint8Array(0));
      state.readCloseError = new Error('EIO on close');
      state.targetCloseError = new Error('EIO on target close');
    };

    const error = await failureOf(writeBackupArchive(snapshot, optionsFor(state)));

    expect(error.detail).toEqual(failed('B7', 'file-changed'));
    expect(error.cause).toMatchObject({
      failure: { failure: expect.any(FileTruncatedError), closeError: state.readCloseError },
      closeError: state.targetCloseError,
    });
  });

  describe('B7: failures of the archive itself', () => {
    it('ends with error when a write fails, and closes the partial file', async () => {
      const state = scenario();
      const snapshot = withSnapshot(state);
      state.writeError = new Error('ENOSPC');

      const error = await failureOf(writeBackupArchive(snapshot, optionsFor(state)));

      expect(error.detail).toEqual(failed('B7', 'error'));
      expect(error.cause).toBe(state.writeError);
      expect(state.calls.at(-1)).toBe('closeTarget');
    });

    it('ends with error when the partial file cannot be created', async () => {
      const state = scenario();
      const snapshot = withSnapshot(state);
      state.createError = new Error('file exists');

      const error = await failureOf(writeBackupArchive(snapshot, optionsFor(state)));

      expect(error.detail).toEqual(failed('B7', 'error'));
      expect(error.cause).toBe(state.createError);
    });

    // A throw of encodeBackupManifest means "Backup fehlgeschlagen, nichts geschrieben".
    it('ends with error, before creating anything, when the manifest cannot be written', async () => {
      const state = scenario();
      const brokenSha256: CreateSha256 = () => ({
        update: () => undefined,
        digestHex: () => 'not a digest',
      });

      const error = await failureOf(
        writeBackupArchive(withSnapshot(state), optionsFor(state, { createSha256: brokenSha256 })),
      );

      expect(error.detail).toEqual(failed('B7', 'error'));
      expect(state.calls.filter((call) => call.startsWith('create '))).toEqual([]);
    });

    it('ends with error when the archive would differ from the one B5 checked the space for', async () => {
      const state = scenario();
      const snapshot = withSnapshot(state);
      // A real snapshot is deeply frozen; this one gains a digit after B5, so B7's manifest is
      // one byte longer than B5 measured.
      let schemaReads = 0;
      const shifting: BackupSnapshot = Object.defineProperty({ ...snapshot }, 'schemaVersion', {
        get: () => {
          schemaReads += 1;
          return schemaReads === 1 ? 3 : 30;
        },
      });

      const error = await failureOf(writeBackupArchive(shifting, optionsFor(state)));

      expect(error.detail).toEqual(failed('B7', 'error'));
      expect(error.cause).toBeInstanceOf(ArchiveLayoutMismatchError);
      expect(state.calls.filter((call) => call.startsWith('create '))).toEqual([]);
    });

    it('keeps the cause out of a serialised error', async () => {
      const state = scenario();
      const snapshot = withSnapshot(state);
      state.writeError = new Error(`cannot write ${PARTIAL_PATH}`);

      const error = await failureOf(writeBackupArchive(snapshot, optionsFor(state)));

      expect(JSON.stringify(error)).not.toContain(PARTIAL_PATH);
      expect(error.message).toBe('archive-failed');
    });
  });
});
