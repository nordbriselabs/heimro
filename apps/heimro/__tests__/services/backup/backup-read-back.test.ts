import { describe, expect, it } from '@jest/globals';
import {
  crc32,
  readBackupManifest,
  readBackupManifestBytes,
  STORAGE_RESERVE_BYTES,
  ZIP_READ_CHUNK_BYTES,
  type BackupSnapshot,
} from '@nordbrise/home-core';

import {
  BackupArchiveError,
  writeBackupArchive,
  type BackupArchiveFiles,
  type ReadableFile,
  type WrittenBackupArchive,
} from '../../../services/backup/backup-archive';
import {
  readBackBackupArchive,
  ReadBackMismatchError,
  type ReadBackCheck,
} from '../../../services/backup/backup-read-back';
import { InvalidFileHandleError } from '../../../services/backup/file-digest';
import { createNobleSha256, type CreateSha256 } from '../../../services/backup/sha256';
import { createFakeFileStat, type FakeFileStat } from '../../../test-support/fake-file-stat';

const DOCUMENT = '/doc';
const BACKUP_WORK = `${DOCUMENT}/backup-work`;
const DATABASE_PATH = `${BACKUP_WORK}/database.sqlite`;
const STORED_FILES = `${DOCUMENT}/data/files`;
const BACKUP_FOLDER = `${DOCUMENT}/backups/manual/1798761600000`;
const PARTIAL_PATH = `${BACKUP_FOLDER}/wallory-backup.zip.partial`;

const INVOICE = 'document/0194f3a2-7c1e-7abc-8def-0123456789ac.pdf';
const PHOTO = 'photo/0194f3a2-7c1e-7abc-8def-0123456789ab.jpg';
const SCHEMA_VERSION = 3;
/** Higher than any schema version this app knows: a snapshot taken in safe mode. */
const NEWER_THAN_APP_SCHEMA_VERSION = 9_999;

const B8_FAILED = { code: 'archive-failed', step: 'B8', reason: 'error' };

/** Synthetic bytes of `length`, different for each `seed`. */
function bytes(length: number, seed: number): Uint8Array {
  return new Uint8Array(length).map((_, index) => (index * 31 + seed) % 256);
}

/** In-memory files: what a test wrote, what it reads back, and every open and close. */
interface Disk {
  readonly contents: Map<string, Uint8Array>;
  readonly fileStat: FakeFileStat;
  readonly calls: string[];
  /** If set, replaces the handle a read-back opens. */
  openOverride: ((path: string) => ReadableFile) | null;
  readonly files: BackupArchiveFiles;
}

function disk(): Disk {
  const fileStat = createFakeFileStat();
  fileStat.addDirectory(BACKUP_WORK);
  fileStat.addDirectory(BACKUP_FOLDER);
  fileStat.addDirectory(STORED_FILES);
  const state: Disk = {
    contents: new Map(),
    fileStat,
    calls: [],
    openOverride: null,
    files: {
      fileStat,
      availableDiskSpace: () => 10 * STORAGE_RESERVE_BYTES,
      openForReading: (path) => {
        state.calls.push(`open ${path}`);
        return state.openOverride?.(path) ?? handleOver(state, path);
      },
      createNew: (path) => {
        const chunks: Uint8Array[] = [];
        return {
          writeBytes: (chunk) => {
            chunks.push(Uint8Array.from(chunk));
            return Promise.resolve();
          },
          close: () => {
            state.contents.set(path, concat(chunks));
          },
        };
      },
    },
  };
  return state;
}

/** A read handle over the content of `path` at the time it was opened. */
function handleOver(state: Disk, path: string): ReadableFile {
  const data = state.contents.get(path);
  if (data === undefined) throw new Error('no such file on the fake disk');
  const handle: ReadableFile = {
    offset: 0,
    size: data.length,
    readBytes: (length) => {
      const start = handle.offset ?? 0;
      const chunk = data.slice(start, start + length);
      handle.offset = start + chunk.length;
      return Promise.resolve(chunk);
    },
    close: () => {
      state.calls.push(`close ${path}`);
    },
  };
  return handle;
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

/** Index of the first occurrence of `part` in `data`, or -1. */
function indexOfBytes(data: Uint8Array, part: Uint8Array): number {
  for (let start = 0; start + part.length <= data.length; start += 1) {
    if (part.every((byte, index) => data[start + index] === byte)) return start;
  }
  return -1;
}

/** What a test writes: a snapshot of a database, an invoice and a photo of more than a chunk. */
interface Written {
  readonly state: Disk;
  readonly snapshot: BackupSnapshot;
  readonly archive: WrittenBackupArchive;
  readonly invoice: Uint8Array;
}

/** B5–B7 for real, into the fake disk, so B8 reads back exactly what `writeBackupArchive` wrote. */
async function written(schemaVersion = SCHEMA_VERSION): Promise<Written> {
  const state = disk();
  const database = bytes(4096, 3);
  const invoice = bytes(64, 1);
  const photo = bytes(ZIP_READ_CHUNK_BYTES + 7, 2);
  state.contents.set(DATABASE_PATH, database);
  state.fileStat.addFile(DATABASE_PATH, database.length);
  state.contents.set(`${STORED_FILES}/${INVOICE}`, invoice);
  state.contents.set(`${STORED_FILES}/${PHOTO}`, photo);
  const snapshot: BackupSnapshot = {
    databasePath: DATABASE_PATH,
    createdAt: 1_798_761_600_000,
    schemaVersion,
    checks: schemaVersion === SCHEMA_VERSION ? 'full' : 'reduced',
    files: [
      { storedPath: INVOICE, size: invoice.length },
      { storedPath: PHOTO, size: photo.length },
    ],
    missingFiles: [],
    liveDataSynced: true,
  };
  const archive = await writeBackupArchive(snapshot, {
    documentDirectory: DOCUMENT,
    partialPath: PARTIAL_PATH,
    files: state.files,
    createSha256: createNobleSha256,
  });
  state.calls.length = 0;
  return { state, snapshot, archive, invoice };
}

function partialOf(state: Disk): Uint8Array {
  const partial = state.contents.get(PARTIAL_PATH);
  if (partial === undefined) throw new Error('nothing was written');
  return partial;
}

/** Replaces the partial file by `change` applied to a copy of it. */
function changePartial(state: Disk, change: (partial: Uint8Array) => Uint8Array | void): void {
  const copy = Uint8Array.from(partialOf(state));
  state.contents.set(PARTIAL_PATH, change(copy) ?? copy);
}

function readBack(
  { state, snapshot, archive }: Pick<Written, 'state' | 'snapshot' | 'archive'>,
  createSha256: CreateSha256 = createNobleSha256,
): Promise<void> {
  return readBackBackupArchive(snapshot, archive, { files: state.files, createSha256 });
}

/** The rejection of `reading`, which must be a `BackupArchiveError`. */
async function failureOf(reading: Promise<unknown>): Promise<BackupArchiveError> {
  const error: unknown = await reading.then(
    () => null,
    (rejection: unknown) => rejection,
  );
  if (!(error instanceof BackupArchiveError)) throw new Error('expected a BackupArchiveError');
  return error;
}

/** Expects `archive-failed` `B8` `error` with a mismatch of `check` as its cause. */
async function expectMismatch(
  reading: Promise<unknown>,
  check: ReadBackCheck,
): Promise<ReadBackMismatchError> {
  const error = await failureOf(reading);
  expect(error.detail).toEqual(B8_FAILED);
  expect(error.cause).toBeInstanceOf(ReadBackMismatchError);
  const mismatch = error.cause as ReadBackMismatchError;
  expect(mismatch.check).toBe(check);
  return mismatch;
}

/**
 * `data` with one bit at `flipAt` flipped and the four bytes at `patchAt` changed so that its
 * CRC-32 stays the same: a change only the SHA-256 finds. CRC-32 is affine over GF(2), so the
 * patch is the solution of a 32 × 32 linear system, here by Gaussian elimination on bit masks.
 */
function withSameCrc32(data: Uint8Array, flipAt: number, patchAt: number): Uint8Array {
  const crcOfZeros = crc32(new Uint8Array(data.length));
  const effectOf = (index: number, mask: number): number => {
    const delta = new Uint8Array(data.length);
    delta[index] = mask;
    return (crc32(delta) ^ crcOfZeros) >>> 0;
  };
  // Each basis row: a CRC-32 effect with its highest bit as pivot, and which patch bits make it.
  const basis: { effect: number; bits: number }[] = [];
  const reduce = (row: { effect: number; bits: number }) => {
    for (const pivot of basis) {
      if ((row.effect ^ pivot.effect) >>> 0 < row.effect) {
        row.effect = (row.effect ^ pivot.effect) >>> 0;
        row.bits = (row.bits ^ pivot.bits) >>> 0;
      }
    }
    return row;
  };
  for (let bit = 0; bit < 32; bit += 1) {
    const row = reduce({ effect: effectOf(patchAt + (bit >> 3), 1 << (bit & 7)), bits: 2 ** bit });
    if (row.effect !== 0) {
      basis.push(row);
      basis.sort((a, b) => b.effect - a.effect);
    }
  }
  const solution = reduce({ effect: effectOf(flipAt, 0x01), bits: 0 });
  if (solution.effect !== 0) throw new Error('no CRC-32 patch at this offset');
  const changed = Uint8Array.from(data);
  changed[flipAt] = (changed[flipAt] ?? 0) ^ 0x01;
  for (let bit = 0; bit < 32; bit += 1) {
    if ((solution.bits >>> bit) & 1) {
      const index = patchAt + (bit >> 3);
      changed[index] = (changed[index] ?? 0) ^ (1 << (bit & 7));
    }
  }
  return changed;
}

describe('readBackBackupArchive (B8)', () => {
  describe('an intact archive', () => {
    it('passes, reading the partial file once, read-only, and closing it', async () => {
      const backup = await written();

      await expect(readBack(backup)).resolves.toBeUndefined();

      // The read-back port has no way to write, rename or delete; only the partial file is read.
      expect(backup.state.calls).toEqual([`open ${PARTIAL_PATH}`, `close ${PARTIAL_PATH}`]);
    });

    it('passes in safe mode, judged by the snapshot schema version, not the app one', async () => {
      const backup = await written(NEWER_THAN_APP_SCHEMA_VERSION);
      // The app's reader would refuse this manifest as newer and return no entries to compare.
      const partial = partialOf(backup.state);
      const manifestBytes = await readBackupManifestBytes({
        size: partial.length,
        read: (offset, length) => Promise.resolve(partial.slice(offset, offset + length)),
      });
      if (!manifestBytes.ok) throw new Error('manifest not readable');
      expect(readBackupManifest(manifestBytes.value, { fileSize: partial.length })).toMatchObject({
        ok: false,
        error: { code: 'backup-newer' },
      });

      await expect(readBack(backup)).resolves.toBeUndefined();
    });

    it('fails when the snapshot schema version is not the one written', async () => {
      const backup = await written();
      const mismatch = await expectMismatch(
        readBack({
          ...backup,
          snapshot: { ...backup.snapshot, schemaVersion: SCHEMA_VERSION + 1 },
        }),
        'manifest',
      );
      expect(mismatch.detail).toEqual({ code: 'backup-corrupted', reason: 'manifest' });
    });
  });

  describe('a broken archive is never passed', () => {
    it('finds a flipped byte in an entry (by its CRC-32)', async () => {
      const backup = await written();
      changePartial(backup.state, (partial) => {
        const at = indexOfBytes(partial, backup.invoice) + 10;
        partial[at] = (partial[at] ?? 0) ^ 0x01;
      });

      const mismatch = await expectMismatch(readBack(backup), 'entry-data');

      expect(mismatch.detail).toEqual({ code: 'backup-corrupted', reason: 'hash' });
      expect(backup.state.calls.at(-1)).toBe(`close ${PARTIAL_PATH}`);
    });

    it('finds a changed entry whose CRC-32 still matches (by its SHA-256)', async () => {
      const backup = await written();
      const forged = withSameCrc32(backup.invoice, 10, 20);
      expect(forged).not.toEqual(backup.invoice);
      expect(crc32(forged)).toBe(crc32(backup.invoice));
      changePartial(backup.state, (partial) => {
        partial.set(forged, indexOfBytes(partial, backup.invoice));
      });

      const mismatch = await expectMismatch(readBack(backup), 'sha256');

      expect(mismatch.detail).toEqual({ code: 'backup-corrupted', reason: 'hash', count: 1 });
    });

    it('finds a flipped byte in the manifest', async () => {
      const backup = await written();
      changePartial(backup.state, (partial) => {
        const at = 30 + 'manifest.json'.length + 5;
        partial[at] = (partial[at] ?? 0) ^ 0x01;
      });

      const mismatch = await expectMismatch(readBack(backup), 'manifest-bytes');
      expect(mismatch.detail).toEqual({ code: 'backup-corrupted', reason: 'hash' });
    });

    it('finds a flipped byte in the central directory', async () => {
      const backup = await written();
      changePartial(backup.state, (partial) => {
        const at = partial.length - 30;
        partial[at] = (partial[at] ?? 0) ^ 0x01;
      });

      const mismatch = await expectMismatch(readBack(backup), 'entry-data');
      expect(mismatch.detail).toEqual({ code: 'backup-corrupted', reason: 'container' });
    });

    it('finds a file that does not start with the manifest', async () => {
      const backup = await written();
      changePartial(backup.state, (partial) => {
        partial[0] = 0;
      });

      const mismatch = await expectMismatch(readBack(backup), 'manifest-bytes');
      expect(mismatch.detail).toEqual({ code: 'backup-not-recognized' });
    });

    it('finds a file of another size before reading anything of it', async () => {
      const backup = await written();
      changePartial(backup.state, (partial) => partial.subarray(0, partial.length - 1));

      await expectMismatch(readBack(backup), 'archive-size');
    });

    it('finds bytes after the end records, even when the size was expected', async () => {
      const backup = await written();
      changePartial(backup.state, (partial) => concat([partial, Uint8Array.of(0)]));
      const archive = { ...backup.archive, archiveSize: backup.archive.archiveSize + 1 };

      const mismatch = await expectMismatch(readBack({ ...backup, archive }), 'entry-data');
      expect(mismatch.detail).toEqual({ code: 'backup-corrupted', reason: 'container' });
    });
  });

  describe('the entries read back are compared with the written ones', () => {
    it.each<[string, (archive: WrittenBackupArchive) => WrittenBackupArchive['entries']]>([
      ['one entry fewer', ({ entries }) => entries.slice(0, -1)],
      ['the order', ({ entries }) => [...entries].reverse()],
      [
        'a name',
        ({ entries }) =>
          entries.map((entry, index) => (index === 1 ? { ...entry, path: 'x' } : entry)),
      ],
      [
        'a size',
        ({ entries }) =>
          entries.map((entry, index) => (index === 1 ? { ...entry, size: entry.size + 1 } : entry)),
      ],
      [
        'a SHA-256',
        ({ entries }) =>
          entries.map((entry, index) =>
            index === 1 ? { ...entry, sha256: 'f'.repeat(64) } : entry,
          ),
      ],
    ])('fails when the manifest differs in %s', async (_case, entriesOf) => {
      const backup = await written();
      const archive = { ...backup.archive, entries: entriesOf(backup.archive) };

      await expectMismatch(readBack({ ...backup, archive }), 'entries');
    });

    it('fails when a CRC-32 differs from the written one', async () => {
      const backup = await written();
      const entries = backup.archive.entries.map((entry, index) =>
        index === 2 ? { ...entry, crc32: (entry.crc32 ^ 1) >>> 0 } : entry,
      );

      await expectMismatch(
        readBack({ ...backup, archive: { ...backup.archive, entries } }),
        'crc32',
      );
    });

    it('fails when the SHA-256 port gives another digest than at writing', async () => {
      const backup = await written();
      const otherDigest: CreateSha256 = () => ({
        update: () => undefined,
        digestHex: () => '0'.repeat(64),
      });

      const mismatch = await expectMismatch(readBack(backup, otherDigest), 'sha256');
      expect(mismatch.detail).toEqual({ code: 'backup-corrupted', reason: 'hash', count: 3 });
    });
  });

  describe('thrown errors', () => {
    it('ends with archive-failed B8 when the partial file cannot be opened', async () => {
      const backup = await written();
      const unreadable = new Error(`EACCES ${PARTIAL_PATH}`);
      backup.state.openOverride = () => {
        throw unreadable;
      };

      const error = await failureOf(readBack(backup));

      expect(error.detail).toEqual(B8_FAILED);
      expect(error.cause).toBe(unreadable);
    });

    it('ends with archive-failed B8 on a read error, and closes the file', async () => {
      const backup = await written();
      const readError = new Error('EIO');
      const calls: string[] = [];
      backup.state.openOverride = () => ({
        offset: 0,
        size: backup.archive.archiveSize,
        readBytes: () => Promise.reject(readError),
        close: () => {
          calls.push('close');
        },
      });

      const error = await failureOf(readBack(backup));

      expect(error.detail).toEqual(B8_FAILED);
      expect(error.cause).toBe(readError);
      expect(calls).toEqual(['close']);
    });

    it('ends with archive-failed B8 for a closed handle', async () => {
      const backup = await written();
      backup.state.openOverride = () => ({
        offset: null,
        size: null,
        readBytes: () => Promise.resolve(new Uint8Array(0)),
        close: () => undefined,
      });

      const error = await failureOf(readBack(backup));

      expect(error.detail).toEqual(B8_FAILED);
      expect(error.cause).toBeInstanceOf(InvalidFileHandleError);
    });

    it('ends with archive-failed B8 when the file cannot be closed after a passed read-back', async () => {
      const backup = await written();
      const closeError = new Error('EIO on close');
      backup.state.openOverride = (path) => {
        const handle = handleOver(backup.state, path);
        handle.close = () => {
          throw closeError;
        };
        return handle;
      };

      const error = await failureOf(readBack(backup));

      expect(error.detail).toEqual(B8_FAILED);
      expect(error.cause).toBe(closeError);
    });

    it('maps by being thrown, never by a resultCode: a full disk is no storage code', async () => {
      const backup = await written();
      const full = Object.assign(new Error('disk full'), { code: 'ERR_DISK', resultCode: 13 });
      backup.state.openOverride = () => {
        throw full;
      };

      const error = await failureOf(readBack(backup));

      expect(error.detail).toEqual(B8_FAILED);
      expect(error.cause).toBe(full);
    });

    it('ends with archive-failed B8 when the SHA-256 port throws', async () => {
      const backup = await written();
      const broken = new Error('hash broken');
      const throwing: CreateSha256 = () => {
        throw broken;
      };

      const error = await failureOf(readBack(backup, throwing));

      expect(error.detail).toEqual(B8_FAILED);
      expect(error.cause).toBe(broken);
    });
  });

  it('keeps the path and the cause out of a serialised error and its message', async () => {
    const backup = await written();
    backup.state.openOverride = () => {
      throw new Error(`cannot open ${PARTIAL_PATH}`);
    };

    const error = await failureOf(readBack(backup));

    expect(JSON.stringify(error)).not.toContain(PARTIAL_PATH);
    expect(JSON.stringify(error)).not.toContain('cannot open');
    expect(error.message).toBe('archive-failed');
  });
});
