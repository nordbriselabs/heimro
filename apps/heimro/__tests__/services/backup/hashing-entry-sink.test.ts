import { describe, expect, it } from '@jest/globals';
import {
  copyBackupEntries,
  crc32,
  encodeBackupManifest,
  planBackupZip,
  storedZipCentralHeader,
  storedZipEndRecords,
  storedZipLocalHeader,
  type BackupEntrySink,
  type BackupManifestEntry,
  type ZipByteSource,
} from '@nordbrise/home-core';

import { createHashingEntrySink } from '../../../services/backup/hashing-entry-sink';
import { createNobleSha256, type CreateSha256 } from '../../../services/backup/sha256';

const ascii = (text: string): Uint8Array => Uint8Array.from(text, (char) => char.charCodeAt(0));

const PHOTO = 'files/photo/0194f3a2-7c1e-7abc-8def-0123456789ab.jpg';
const ABC_SHA256 = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const OTHER_SHA256 = 'f'.repeat(64);

const ENTRIES: readonly BackupManifestEntry[] = [
  { path: 'database.sqlite', size: 3, sha256: ABC_SHA256 },
  { path: PHOTO, size: 0, sha256: EMPTY_SHA256 },
];

const CORRUPTED_HASH = (count: number) => ({
  ok: false,
  error: { code: 'backup-corrupted', reason: 'hash', count },
});

/** A sink that keeps what it was given per entry path, and can fail on demand. */
function memorySink(options: { failWrite?: boolean; failClose?: boolean } = {}) {
  const data = new Map<string, number[]>();
  const sink: BackupEntrySink = {
    openEntry: (entry) => {
      const bytes: number[] = [];
      data.set(entry.path, bytes);
      return Promise.resolve({
        write: (chunk) => {
          if (options.failWrite === true) return Promise.reject(new Error('disk full'));
          bytes.push(...chunk);
          return Promise.resolve();
        },
        close: () =>
          options.failClose === true ? Promise.reject(new Error('close')) : Promise.resolve(),
      });
    },
  };
  return { sink, data };
}

/** Writes `chunks` per entry through `sink`, as `copyBackupEntries` would. */
async function copyThrough(
  sink: BackupEntrySink,
  entries: readonly BackupManifestEntry[],
  chunks: readonly (readonly Uint8Array[])[],
): Promise<void> {
  for (const [index, entry] of entries.entries()) {
    const writer = await sink.openEntry(entry);
    for (const chunk of chunks[index] ?? []) await writer.write(chunk);
    await writer.close();
  }
}

describe('createHashingEntrySink', () => {
  it('passes every chunk to the inner sink and verifies matching digests', async () => {
    const inner = memorySink();
    const sink = createHashingEntrySink(inner.sink, createNobleSha256);

    await copyThrough(sink, ENTRIES, [[ascii('a'), ascii('bc')], []]);

    expect(inner.data.get('database.sqlite')).toEqual([...ascii('abc')]);
    expect(inner.data.get(PHOTO)).toEqual([]);
    expect(sink.verifyDigests(ENTRIES)).toEqual({ ok: true, value: undefined });
  });

  it('reports backup-corrupted with reason hash when a digest differs', async () => {
    const sink = createHashingEntrySink(memorySink().sink, createNobleSha256);
    await copyThrough(sink, ENTRIES, [[ascii('abd')], []]);
    expect(sink.verifyDigests(ENTRIES)).toEqual(CORRUPTED_HASH(1));
  });

  it('counts entries that were never written or never closed', async () => {
    const sink = createHashingEntrySink(memorySink().sink, createNobleSha256);
    expect(sink.verifyDigests(ENTRIES)).toEqual(CORRUPTED_HASH(2));

    const [database] = ENTRIES;
    if (database === undefined) throw new Error('test setup');
    const writer = await sink.openEntry(database);
    await writer.write(ascii('abc'));
    expect(sink.verifyDigests(ENTRIES)).toEqual(CORRUPTED_HASH(2));
    await writer.close();
    expect(sink.verifyDigests(ENTRIES)).toEqual(CORRUPTED_HASH(1));
  });

  it('fails entries written in another order or not listed in the manifest', async () => {
    const swapped = createHashingEntrySink(memorySink().sink, createNobleSha256);
    await copyThrough(swapped, [...ENTRIES].reverse(), [[], [ascii('abc')]]);
    expect(swapped.verifyDigests(ENTRIES)).toEqual(CORRUPTED_HASH(2));

    const extra = createHashingEntrySink(memorySink().sink, createNobleSha256);
    await copyThrough(extra, ENTRIES, [[ascii('abc')], []]);
    expect(extra.verifyDigests(ENTRIES.slice(0, 1))).toEqual(CORRUPTED_HASH(1));
  });

  it('never verifies an entry whose write failed, and hashes nothing it did not write', async () => {
    const chunks: Uint8Array[] = [];
    const recording: CreateSha256 = () => ({
      update: (chunk) => chunks.push(chunk),
      digestHex: () => ABC_SHA256,
    });
    const sink = createHashingEntrySink(memorySink({ failWrite: true }).sink, recording);
    const [database] = ENTRIES;
    if (database === undefined) throw new Error('test setup');

    const writer = await sink.openEntry(database);
    await expect(writer.write(ascii('abc'))).rejects.toThrow('disk full');
    await writer.close();

    expect(chunks).toEqual([]);
    expect(sink.verifyDigests(ENTRIES.slice(0, 1))).toEqual(CORRUPTED_HASH(1));
  });

  it('passes an error of the inner close on and records no digest', async () => {
    const sink = createHashingEntrySink(memorySink({ failClose: true }).sink, createNobleSha256);
    await expect(copyThrough(sink, ENTRIES.slice(0, 1), [[ascii('abc')]])).rejects.toThrow('close');
    expect(sink.verifyDigests(ENTRIES.slice(0, 1))).toEqual(CORRUPTED_HASH(1));
  });
});

/** A backup archive in format v1, built with home-core's writer for `entries` and `data`. */
function buildArchive(
  entries: readonly BackupManifestEntry[],
  data: readonly Uint8Array[],
): { archive: Uint8Array; manifestBytes: Uint8Array } {
  const manifest = encodeBackupManifest({
    schemaVersion: 1,
    createdAt: 1_700_000_000_000,
    app: { id: 'test.wallory', version: '1.0.0' },
    entries,
    missingFiles: [],
  });
  if (!manifest.ok) throw new Error('test setup: manifest');
  const contents = [manifest.value, ...data];
  const plan = planBackupZip(
    ['manifest.json', ...entries.map((entry) => entry.path)].map((name, index) => {
      const bytes = contents[index] ?? new Uint8Array(0);
      return { name, size: bytes.length, crc32: crc32(bytes) };
    }),
  );
  const parts = plan.entries.flatMap((entry, index) => [
    storedZipLocalHeader(entry),
    contents[index] ?? new Uint8Array(0),
  ]);
  parts.push(...plan.entries.map(storedZipCentralHeader), storedZipEndRecords(plan));
  const archive = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  parts.reduce((offset, part) => {
    archive.set(part, offset);
    return offset + part.length;
  }, 0);
  return { archive, manifestBytes: manifest.value };
}

function memorySource(bytes: Uint8Array): ZipByteSource {
  return {
    size: bytes.length,
    read: (offset, length) => Promise.resolve(bytes.slice(offset, offset + length)),
  };
}

describe('R3 with home-core copyBackupEntries', () => {
  it('verifies an archive whose data matches the manifest', async () => {
    const { archive, manifestBytes } = buildArchive(ENTRIES, [ascii('abc'), new Uint8Array(0)]);
    const sink = createHashingEntrySink(memorySink().sink, createNobleSha256);

    const copied = await copyBackupEntries({
      source: memorySource(archive),
      manifestBytes,
      entries: ENTRIES,
      sink,
    });

    expect(copied.ok).toBe(true);
    expect(sink.verifyDigests(ENTRIES)).toEqual({ ok: true, value: undefined });
  });

  it('catches a SHA-256 mismatch that the CRC-32 check lets through', async () => {
    const wrong: BackupManifestEntry[] = ENTRIES.map((entry, index) =>
      index === 0 ? { ...entry, sha256: OTHER_SHA256 } : entry,
    );
    const { archive, manifestBytes } = buildArchive(wrong, [ascii('abc'), new Uint8Array(0)]);
    const sink = createHashingEntrySink(memorySink().sink, createNobleSha256);

    const copied = await copyBackupEntries({
      source: memorySource(archive),
      manifestBytes,
      entries: wrong,
      sink,
    });

    expect(copied.ok).toBe(true);
    expect(sink.verifyDigests(wrong)).toEqual(CORRUPTED_HASH(1));
  });
});
