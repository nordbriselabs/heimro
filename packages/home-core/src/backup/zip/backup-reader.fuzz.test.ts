/**
 * Property tests of the strict reader with a seeded PRNG of their own (no fuzzing library, #154):
 * every archive the writer writes reads back exactly, and every change to one – a flipped byte,
 * an overwritten field, a cut, extra or missing bytes – is rejected with a typed result, never
 * an exception, and never hands out more than the manifest lists. A changed manifest runs through
 * the whole chain (`readBackupManifestBytes`, `readBackupManifest`, `copyBackupEntries` with the
 * entries it read) without an exception, and a change to the end records is never taken for an
 * intact end (#166). The seed is fixed, so a failure repeats on every run; the failing case's
 * description says which mutation it was.
 */

import { describe, expect, it } from 'vitest';
import {
  buildBackupArchive,
  memorySource,
  recordedData,
  recordingSink,
  type TestBackupArchive,
} from '../../testing/backup-archive';
import { buildStoredZip, textBytes, type TestZipFile } from '../../testing/stored-zip';
import { readBackupManifest } from '../manifest';
import type { BackupManifestEntry } from '../manifest-types';
import { copyBackupEntriesWithin, readBackupManifestBytes } from './backup-reader';
import { equalBytes } from './byte-source';
import { END_RECORDS_MAX_LENGTH, hasIntactEndRecord } from './end-record';
import { ZIP_FIELD_LIMITS, type ZipFieldLimits } from './plan';

const SEED = 0x5eed_0154;
const ARCHIVES = 200;
const MUTATIONS_PER_ARCHIVE = 50;
const RANDOM_FILES = 300;
const MANIFEST_MUTATIONS_PER_ARCHIVE = 25;

/** mulberry32: a small 32-bit PRNG, good enough to pick test cases, never for anything secret. */
function prng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 0x1_0000_0000;
  };
}

/** A random integer from 0 to `max - 1`. */
type RandomInt = (max: number) => number;

function randomIntFrom(random: () => number): RandomInt {
  return (max) => Math.floor(random() * max);
}

function randomBytes(int: RandomInt, length: number): Uint8Array {
  return Uint8Array.from({ length }, () => int(256));
}

const SEGMENT_CHARACTERS = 'abcdefghijklmnopqrstuvwxyz0123456789';

/** A random stored file path of one to three segments, under `files/`. */
function randomPath(int: RandomInt, index: number): string {
  const segments = Array.from({ length: 1 + int(3) }, () =>
    Array.from({ length: 1 + int(8) }, () => SEGMENT_CHARACTERS[int(36)]).join(''),
  );
  // The index keeps names unique and keeps a file from also being a folder of another.
  return `files/${segments.join('/')}-${index}.bin`;
}

/** A random valid backup, the files it holds and the limits it was written with. */
interface RandomArchive {
  readonly archive: TestBackupArchive;
  readonly files: readonly TestZipFile[];
  readonly limits: ZipFieldLimits;
}

/** A random valid backup: the database and zero to five files, some empty, some with ZIP64. */
function randomArchive(int: RandomInt): RandomArchive {
  const files: TestZipFile[] = [{ name: 'database.sqlite', data: randomBytes(int, 1 + int(600)) }];
  const fileCount = int(6);
  for (let index = 0; index < fileCount; index += 1) {
    files.push({
      name: randomPath(int, index),
      data: randomBytes(int, int(3) === 0 ? 0 : int(300)),
    });
  }
  const plain = buildBackupArchive(files);
  // ZIP64 limits above the manifest's size, which never reaches ZIP64.
  const limits =
    int(2) === 0
      ? ZIP_FIELD_LIMITS
      : { field32: plain.manifestBytes.length + 1 + int(400), field16: int(files.length + 2) };
  return { archive: buildBackupArchive(files, { limits }), files, limits };
}

/** One change to an archive, described for the failure message. */
interface Mutation {
  readonly description: string;
  readonly bytes: Uint8Array;
}

/** A random change to `bytes` at or after `from` (default: anywhere). */
function mutate(int: RandomInt, bytes: Uint8Array, from = 0): Mutation {
  const at = from + int(bytes.length - from);
  switch (int(6)) {
    case 0: {
      const copy = bytes.slice();
      copy[at] = (copy[at] ?? 0) ^ (1 + int(255));
      return { description: `flip byte ${at}`, bytes: copy };
    }
    case 1: {
      const copy = bytes.slice();
      const value = randomBytes(int, 4);
      copy.set(value.subarray(0, Math.max(0, Math.min(4, copy.length - at))), at);
      return { description: `overwrite 4 bytes at ${at}`, bytes: copy };
    }
    case 2:
      return { description: `cut at ${at}`, bytes: bytes.slice(0, at) };
    case 3: {
      const extra = randomBytes(int, 1 + int(8));
      return { description: `append ${extra.length}`, bytes: new Uint8Array([...bytes, ...extra]) };
    }
    case 4: {
      const inserted = randomBytes(int, 1 + int(8));
      return {
        description: `insert ${inserted.length} at ${at}`,
        bytes: new Uint8Array([...bytes.subarray(0, at), ...inserted, ...bytes.subarray(at)]),
      };
    }
    default: {
      const length = 1 + int(8);
      return {
        description: `delete ${length} at ${at}`,
        bytes: new Uint8Array([...bytes.subarray(0, at), ...bytes.subarray(at + length)]),
      };
    }
  }
}

/** Both steps of the reader, as the app runs them. */
async function read(bytes: Uint8Array, archive: TestBackupArchive, limits: ZipFieldLimits) {
  const source = memorySource(bytes);
  const sink = recordingSink();
  const manifest = await readBackupManifestBytes(source);
  if (!manifest.ok) return { ok: false, sink };
  const result = await copyBackupEntriesWithin(
    { source, manifestBytes: manifest.value, entries: archive.entries, sink },
    limits,
  );
  return { ok: result.ok, sink };
}

function hasIntactEnd(bytes: Uint8Array): boolean {
  return hasIntactEndRecord(
    bytes.slice(Math.max(0, bytes.length - END_RECORDS_MAX_LENGTH)),
    bytes.length,
  );
}

/** The JSON of a v1 manifest, as far as `mutateManifestJson` changes it. */
interface ManifestJson {
  [field: string]: unknown;
  entries: Record<string, unknown>[];
}

const HEX_DIGITS = '0123456789abcdef';

function randomSha256(int: RandomInt): string {
  return Array.from({ length: 64 }, () => HEX_DIGITS[int(16)]).join('');
}

function pick<T>(int: RandomInt, items: readonly T[]): T | undefined {
  return items[int(items.length)];
}

/** A path the manifest rules or the archive may reject: for entry `at` of `entries`. */
function changedPath(int: RandomInt, entries: readonly Record<string, unknown>[], at: number) {
  const path = String(entries[at]?.path);
  return pick(int, [
    randomPath(int, 99),
    `${path.slice(0, -1)}x`,
    path.toUpperCase(),
    `${path}/inner.bin`,
    String(pick(int, entries)?.path),
    'manifest.json',
    'database.sqlite',
    'files/../home.db',
    'files/\u00e4.bin',
    `files/${'a'.repeat(250)}`,
    '',
    42,
  ]);
}

/**
 * One random change, in place, to the fields of a manifest the writer wrote, which keeps it valid
 * JSON: a size, a path or a digest of an entry, an entry removed, repeated, moved or added, or a
 * field of the header. Its description.
 */
function mutateManifestJson(int: RandomInt, manifest: ManifestJson, fileSize: number): string {
  const { entries } = manifest;
  const at = int(entries.length);
  const entry = entries[at] ?? {};
  switch (int(8)) {
    case 0: {
      const size = Number(entry.size);
      entry.size = pick(int, [size + 1, size - 1, 0, -1, 1.5, '1', 2 ** 53, fileSize + 1]);
      return `size of entry ${at} to ${String(entry.size)}`;
    }
    case 1:
      entry.path = changedPath(int, entries, at);
      return `path of entry ${at} to ${String(entry.path)}`;
    case 2:
      entry.sha256 = int(2) === 0 ? randomSha256(int) : 'not a digest';
      return `digest of entry ${at}`;
    case 3:
      entries.splice(at, 1);
      return `entry ${at} removed`;
    case 4:
      entries.splice(at, 0, { ...entry });
      return `entry ${at} repeated`;
    case 5: {
      const other = int(entries.length);
      entries[at] = entries[other] ?? entry;
      entries[other] = entry;
      return `entries ${at} and ${other} swapped`;
    }
    case 6:
      entries.push({ path: randomPath(int, 100), size: int(300), sha256: randomSha256(int) });
      return 'entry added';
    default: {
      const fields: Record<string, unknown> = manifest;
      const [field, value] = pick<readonly [string, unknown]>(int, [
        ['format_version', 2],
        ['format_version', '1'],
        ['schema_version', 0],
        ['schema_version', 99],
        ['created_at', 1.5],
        ['missing_files', [String(entries.at(-1)?.path).slice('files/'.length)]],
        ['unknown_field', { nested: true }],
        ['entries', []],
      ]) ?? ['format', null];
      fields[field] = value;
      return `${field} to ${JSON.stringify(value)}`;
    }
  }
}

/** A changed `manifest.json`: mostly a changed field, else a random change to its bytes. */
function changedManifest(int: RandomInt, manifestBytes: Uint8Array, fileSize: number): Mutation {
  if (int(4) === 0) return mutate(int, manifestBytes);
  const manifest = JSON.parse(Buffer.from(manifestBytes).toString('utf8')) as ManifestJson;
  const description = mutateManifestJson(int, manifest, fileSize);
  return { description, bytes: textBytes(JSON.stringify(manifest)) };
}

/** What the whole chain made of an archive: the entries it read and whether the copy passed. */
interface ChainOutcome {
  /** The checked manifest's entries, or null if `readBackupManifest` rejected it. */
  readonly entries: readonly BackupManifestEntry[] | null;
  /** Whether `copyBackupEntries` passed, or null if it did not run. */
  readonly copied: boolean | null;
  readonly sink: ReturnType<typeof recordingSink>;
}

/**
 * The chain as the app runs it on a picked file: `readBackupManifestBytes`, `readBackupManifest`
 * and then `copyBackupEntries` with the entries that read.
 */
async function readChain(bytes: Uint8Array, limits: ZipFieldLimits): Promise<ChainOutcome> {
  const source = memorySource(bytes);
  const sink = recordingSink();
  const manifestBytes = await readBackupManifestBytes(source);
  if (!manifestBytes.ok) return { entries: null, copied: null, sink };
  const verdict = readBackupManifest(manifestBytes.value, { fileSize: source.size });
  if (!verdict.ok) return { entries: null, copied: null, sink };
  const { entries } = verdict.value.manifest;
  const copied = await copyBackupEntriesWithin(
    { source, manifestBytes: manifestBytes.value, entries, sink },
    limits,
  );
  return { entries, copied: copied.ok, sink };
}

/** The entries' paths and sizes, which alone decide the archive's layout. */
function layoutOf(entries: readonly BackupManifestEntry[]): string[] {
  return entries.map(({ path, size }) => `${path}:${size}`);
}

describe('the strict reader under random input', () => {
  it('reads back every random archive the writer wrote, exactly', async () => {
    const int = randomIntFrom(prng(SEED));
    for (let run = 0; run < RANDOM_FILES; run += 1) {
      const { archive, limits } = randomArchive(int);

      const { ok, sink } = await read(archive.bytes, archive, limits);

      expect(ok, `archive ${run}`).toBe(true);
      expect(hasIntactEnd(archive.bytes), `archive ${run}`).toBe(true);
      expect(sink.entries.map(({ path }) => path)).toEqual(archive.entries.map(({ path }) => path));
      sink.entries.forEach((entry, index) => {
        expect(recordedData(entry).length).toBe(archive.entries[index]?.size);
      });
    }
  });

  it('rejects every changed archive with a result, never more than the manifest lists', async () => {
    const int = randomIntFrom(prng(SEED + 1));
    for (let run = 0; run < ARCHIVES; run += 1) {
      const { archive, limits } = randomArchive(int);
      for (let step = 0; step < MUTATIONS_PER_ARCHIVE; step += 1) {
        const mutation = mutate(int, archive.bytes);
        const label = `archive ${run}, ${mutation.description}`;

        const { ok, sink } = await read(mutation.bytes, archive, limits);

        expect(ok, label).toBe(equalBytes(mutation.bytes, archive.bytes));
        const opened = sink.entries.map(({ path }) => path);
        expect(opened, label).toEqual(
          archive.entries.slice(0, opened.length).map(({ path }) => path),
        );
        sink.entries.forEach((entry, index) => {
          expect(entry.closed, label).toBe(true);
          expect(recordedData(entry).length, label).toBeLessThanOrEqual(
            archive.entries[index]?.size ?? 0,
          );
        });
        expect(() => hasIntactEnd(mutation.bytes), label).not.toThrow();
      }
    }
  });

  it('runs every changed manifest through the whole chain without an exception', async () => {
    const int = randomIntFrom(prng(SEED + 3));
    let copies = 0;
    let passedCopies = 0;
    for (let run = 0; run < ARCHIVES; run += 1) {
      const { archive, files, limits } = randomArchive(int);
      for (let step = 0; step < MANIFEST_MUTATIONS_PER_ARCHIVE; step += 1) {
        const mutation = changedManifest(int, archive.manifestBytes, archive.bytes.length);
        const label = `archive ${run}, ${mutation.description}`;
        // Written with the changed manifest, so its own record and CRC-32 match.
        const { bytes } = buildStoredZip(
          [{ name: 'manifest.json', data: mutation.bytes }, ...files],
          limits,
        );

        const { entries, copied, sink } = await readChain(bytes, limits).catch((error: unknown) => {
          throw new Error(`${label} threw`, { cause: error });
        });

        if (entries === null) continue;
        copies += 1;
        if (copied === true) passedCopies += 1;
        // The archive holds the files the writer wrote: only a manifest with their layout passes.
        expect(copied, label).toBe(
          layoutOf(entries).join('\n') === layoutOf(archive.entries).join('\n'),
        );
        const opened = sink.entries.map(({ path }) => path);
        expect(opened, label).toEqual(entries.slice(0, opened.length).map(({ path }) => path));
        expect(
          sink.entries.every(({ closed }) => closed),
          label,
        ).toBe(true);
      }
    }
    // Both outcomes of the copy were reached, so the property says something.
    expect(passedCopies).toBeGreaterThan(0);
    expect(copies - passedCopies).toBeGreaterThan(0);
  });

  it('finds no intact end record after a change to the end records', () => {
    const int = randomIntFrom(prng(SEED + 4));
    for (let run = 0; run < ARCHIVES; run += 1) {
      const { archive } = randomArchive(int);
      const { plan } = archive;
      const endRecordsStart = plan.centralDirectoryOffset + plan.centralDirectorySize;
      for (let step = 0; step < MUTATIONS_PER_ARCHIVE; step += 1) {
        const mutation = mutate(int, archive.bytes, endRecordsStart);
        const label = `archive ${run}, ${mutation.description}`;

        expect(hasIntactEnd(mutation.bytes), label).toBe(equalBytes(mutation.bytes, archive.bytes));
      }
    }
  });

  it('answers random bytes with a result', async () => {
    const int = randomIntFrom(prng(SEED + 2));
    for (let run = 0; run < RANDOM_FILES; run += 1) {
      const bytes = randomBytes(int, int(200));
      // Half of them start like a local header, to get past the first check.
      if (int(2) === 0 && bytes.length >= 4) bytes.set([0x50, 0x4b, 0x03, 0x04]);

      const result = await readBackupManifestBytes(memorySource(bytes));

      expect(result.ok, `run ${run}`).toBe(false);
      expect(hasIntactEnd(bytes), `run ${run}`).toBe(false);
    }
  });
});
