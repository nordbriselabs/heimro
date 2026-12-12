import { describe, expect, it } from 'vitest';
import {
  buildBackupArchive,
  memorySource,
  recordedData,
  recordingSink,
  type MemorySourceOptions,
  type TestBackupArchive,
} from '../../testing/backup-archive';
import { buildStoredZip, textBytes, type TestZipFile } from '../../testing/stored-zip';
import { MANIFEST_MAX_BYTES } from '../format';
import { readBackupManifest, readManifest } from '../manifest';
import { BackupZipOrderError } from './backup-order';
import {
  copyBackupEntries,
  copyBackupEntriesWithin,
  readBackupManifestBytes,
  type BackupEntrySink,
} from './backup-reader';
import { ZIP_READ_CHUNK_BYTES, type ZipByteSource } from './byte-source';
import { ZIP_FIELD_LIMITS, type ZipFieldLimits } from './plan';

const PHOTO = 'files/photo/0194f3a2-7c1e-7abc-8def-0123456789ab.jpg';
const DOCUMENT = 'files/document/0194f3a2-7c1e-7abc-8def-0123456789ac.pdf';

/** Data that holds the ZIP signatures a scanning reader would stop at. */
const SIGNATURES = new Uint8Array([
  ...[0x50, 0x4b, 0x03, 0x04],
  ...textBytes('between'),
  ...[0x50, 0x4b, 0x07, 0x08],
  ...[0x50, 0x4b, 0x01, 0x02],
  ...[0x50, 0x4b, 0x05, 0x06],
]);

/** Larger than the manifest, so ZIP64 limits between the two sizes reach only the database. */
const DATABASE = new Uint8Array(1500).map((_, index) => index % 251);

const FILES: readonly TestZipFile[] = [
  { name: 'database.sqlite', data: DATABASE },
  { name: PHOTO, data: SIGNATURES },
  { name: DOCUMENT, data: new Uint8Array() },
];

/** Offsets in a local file header (APPNOTE 4.3.7). */
const FLAGS = 6;
const METHOD = 8;
const DOS_TIME = 10;
const CRC32 = 14;
const COMPRESSED_SIZE = 18;
const UNCOMPRESSED_SIZE = 22;
const NAME = 30;

/** Offsets in a central directory header (APPNOTE 4.3.12). */
const CENTRAL_CRC32 = 16;
const CENTRAL_EXTERNAL_ATTRIBUTES = 38;
const CENTRAL_NAME = 46;

const DEFAULT = buildBackupArchive(FILES);

/**
 * ZIP64 on every field the manifest leaves alone: its sizes never reach ZIP64 (16 MiB cap), and
 * the first step rejects a ZIP64 size as over the cap. The database's sizes, every later offset,
 * the central directory and the count go to ZIP64.
 */
const ALL_ZIP64: ZipFieldLimits = { field32: DEFAULT.manifestBytes.length + 1, field16: 0 };
/** The database's sizes and the later offsets go to ZIP64; its own offset and the count not. */
const SOME_ZIP64: ZipFieldLimits = { field32: DATABASE.length, field16: 0xffff };

function setUint16(bytes: Uint8Array, offset: number, value: number): Uint8Array {
  const copy = bytes.slice();
  new DataView(copy.buffer).setUint16(offset, value, true);
  return copy;
}

function setUint32(bytes: Uint8Array, offset: number, value: number): Uint8Array {
  const copy = bytes.slice();
  new DataView(copy.buffer).setUint32(offset, value, true);
  return copy;
}

function setAscii(bytes: Uint8Array, offset: number, text: string): Uint8Array {
  const copy = bytes.slice();
  copy.set(textBytes(text), offset);
  return copy;
}

/** Offset of the local header of archive entry `index` (0 is the manifest). */
function localHeaderAt(archive: TestBackupArchive, index: number): number {
  const entry = archive.plan.entries[index];
  if (entry === undefined) throw new Error(`no entry ${index}`);
  return entry.localHeaderOffset;
}

/** Offset of the central header of archive entry `index`. */
function centralHeaderAt(archive: TestBackupArchive, index: number): number {
  let offset = archive.plan.centralDirectoryOffset;
  for (const entry of archive.plan.entries.slice(0, index)) {
    offset += CENTRAL_NAME + entry.name.length + (entry.sizesNeedZip64 ? 20 : 0);
  }
  return offset;
}

interface ReadOptions {
  readonly archive?: TestBackupArchive;
  readonly limits?: ZipFieldLimits;
  readonly source?: MemorySourceOptions;
  readonly sink?: BackupEntrySink;
}

/** Both steps of the reader over `bytes`, as the app runs them. */
async function readArchive(bytes: Uint8Array, options: ReadOptions = {}) {
  const archive = options.archive ?? DEFAULT;
  const source = memorySource(bytes, options.source);
  const sink = recordingSink();
  const manifest = await readBackupManifestBytes(source);
  if (!manifest.ok) return { result: manifest, sink };
  const result = await copyBackupEntriesWithin(
    {
      source,
      manifestBytes: manifest.value,
      entries: archive.entries,
      sink: options.sink ?? sink,
    },
    options.limits ?? ZIP_FIELD_LIMITS,
  );
  return { result, sink };
}

describe('readBackupManifestBytes', () => {
  it('returns the bytes of the manifest', async () => {
    const result = await readBackupManifestBytes(memorySource(DEFAULT.bytes));

    expect(result).toEqual({ ok: true, value: DEFAULT.manifestBytes });
  });

  it('reads across short reads of the source', async () => {
    const result = await readBackupManifestBytes(memorySource(DEFAULT.bytes, { maxRead: 3 }));

    expect(result).toEqual({ ok: true, value: DEFAULT.manifestBytes });
  });

  it.each([
    ['an empty file', new Uint8Array()],
    ['a file shorter than a local header', DEFAULT.bytes.slice(0, 29)],
    ['a file that ends inside the name', DEFAULT.bytes.slice(0, NAME + 5)],
    ['a PDF', textBytes('%PDF-1.7\n%synthetic document with some more text\n')],
    ['another signature', setUint32(DEFAULT.bytes, 0, 0x02014b50)],
    ['method 8 (deflate)', setUint16(DEFAULT.bytes, METHOD, 8)],
    ['a data descriptor', setUint16(DEFAULT.bytes, FLAGS, 0x0008)],
    ['encryption', setUint16(DEFAULT.bytes, FLAGS, 0x0001)],
    ['another name of the same length', setAscii(DEFAULT.bytes, NAME, 'manifest.jsoN')],
    ['a name of another length', setUint16(DEFAULT.bytes, 26, 14)],
  ])('does not recognize %s', async (_case, bytes) => {
    expect(await readBackupManifestBytes(memorySource(bytes))).toEqual({
      ok: false,
      error: { code: 'backup-not-recognized' },
    });
  });

  it('does not recognize a backup whose first entry is the database', async () => {
    const { bytes } = buildStoredZip([
      { name: 'database.sqlite', data: textBytes('db') },
      { name: 'manifest.json', data: DEFAULT.manifestBytes },
    ]);

    expect(await readBackupManifestBytes(memorySource(bytes))).toEqual({
      ok: false,
      error: { code: 'backup-not-recognized' },
    });
  });

  it.each([
    ['larger than the cap', MANIFEST_MAX_BYTES + 1],
    ['a ZIP64 size', 0xffffffff],
  ])('rejects a manifest %s before reading it', async (_case, size) => {
    let withSize = setUint32(DEFAULT.bytes, COMPRESSED_SIZE, size);
    withSize = setUint32(withSize, UNCOMPRESSED_SIZE, size);
    const reads: number[] = [];
    const source: ZipByteSource = {
      size: withSize.length,
      read(offset, length) {
        reads.push(offset);
        return memorySource(withSize).read(offset, length);
      },
    };

    expect(await readBackupManifestBytes(source)).toEqual({
      ok: false,
      error: { code: 'backup-corrupted', reason: 'manifest' },
    });
    expect(reads).toEqual([0]);
  });

  it.each([
    [
      'sizes that differ',
      setUint32(DEFAULT.bytes, COMPRESSED_SIZE, DEFAULT.manifestBytes.length - 1),
    ],
    ['a file that ends inside the manifest', DEFAULT.bytes.slice(0, NAME + 13 + 10)],
    [
      'a file that ends inside the extra field',
      setUint16(DEFAULT.bytes.slice(0, NAME + 13), 28, 4),
    ],
    ['a manifest of exactly the cap in a smaller file', capSized(DEFAULT.bytes)],
  ])('rejects with reason container %s', async (_case, bytes) => {
    expect(await readBackupManifestBytes(memorySource(bytes))).toEqual({
      ok: false,
      error: { code: 'backup-corrupted', reason: 'container' },
    });
  });

  it('rejects a manifest whose CRC-32 does not match with reason hash', async () => {
    const bytes = setUint32(DEFAULT.bytes, CRC32, 0x12345678);

    expect(await readBackupManifestBytes(memorySource(bytes))).toEqual({
      ok: false,
      error: { code: 'backup-corrupted', reason: 'hash' },
    });
  });

  it('skips an extra field and other flags, which only the v1 check rejects', async () => {
    const withUtf8Flag = setUint16(DEFAULT.bytes, FLAGS, 0x0800);

    expect(await readBackupManifestBytes(memorySource(withUtf8Flag))).toEqual({
      ok: true,
      value: DEFAULT.manifestBytes,
    });
    expect((await readArchive(withUtf8Flag)).result).toEqual({
      ok: false,
      error: { code: 'backup-corrupted', reason: 'container' },
    });
  });

  it.each([-1, 1.5, Number.NaN])('throws for a source size of %s', async (size) => {
    await expect(readBackupManifestBytes(memorySource(DEFAULT.bytes, { size }))).rejects.toThrow(
      RangeError,
    );
  });

  it('passes a newer backup on to readBackupManifest, which answers backup-newer', async () => {
    // What a later format version may write (ADR-0012, section 2): other fields in the manifest,
    // an extra field and the UTF-8 flag (bit 11) on its header, an entry v1 does not know.
    const future = {
      format: 'nordbrise-home-backup',
      format_version: 2,
      schema_version: 9,
      app: { version: '3.0.0' },
      payload: 'encrypted.bin',
    };
    const { bytes } = buildStoredZip([
      { name: 'manifest.json', data: textBytes(JSON.stringify(future)) },
      { name: 'encrypted.bin', data: textBytes('opaque') },
    ]);
    const withExtra = withManifestExtraFieldData(bytes, new Uint8Array([1, 2, 3, 4, 5]));
    const source = memorySource(setUint16(withExtra, FLAGS, 0x0800));

    const manifestBytes = await readBackupManifestBytes(source);
    if (!manifestBytes.ok) throw new Error('the container check rejected a newer backup');

    expect(readBackupManifest(manifestBytes.value, { fileSize: source.size })).toEqual({
      ok: false,
      error: { code: 'backup-newer', formatVersion: 2, schemaVersion: 9, appVersion: '3.0.0' },
    });
  });
});

/** The archive with a manifest size field of exactly the cap; the file is far smaller. */
function capSized(bytes: Uint8Array): Uint8Array {
  const withSize = setUint32(bytes, COMPRESSED_SIZE, MANIFEST_MAX_BYTES);
  return setUint32(withSize, UNCOMPRESSED_SIZE, MANIFEST_MAX_BYTES);
}

describe('copyBackupEntries', () => {
  describe('an archive the writer wrote', () => {
    it.each([
      ['without ZIP64', ZIP_FIELD_LIMITS],
      ['with ZIP64 on every field', ALL_ZIP64],
      ['with ZIP64 on some fields', SOME_ZIP64],
    ])('copies every entry %s, in order and exactly', async (_case, limits) => {
      const archive = buildBackupArchive(FILES, { limits });
      expect(archive.manifestBytes.length).toBeLessThan(DATABASE.length);

      const { result, sink } = await readArchive(archive.bytes, { archive, limits });

      expect(result).toEqual({ ok: true, value: null });
      expect(sink.entries.map(({ path }) => path)).toEqual(FILES.map(({ name }) => name));
      sink.entries.forEach((entry, index) => {
        expect(recordedData(entry)).toEqual(FILES[index]?.data);
        expect(entry.closed).toBe(true);
      });
    });

    it('reads with the limits of the ZIP format through the public function', async () => {
      const sink = recordingSink();

      const result = await copyBackupEntries({
        source: memorySource(DEFAULT.bytes),
        manifestBytes: DEFAULT.manifestBytes,
        entries: DEFAULT.entries,
        sink,
      });

      expect(result).toEqual({ ok: true, value: null });
      expect(sink.entries.map(recordedData)).toEqual(FILES.map(({ data }) => data));
    });

    it('copies across short reads of the source', async () => {
      const { result, sink } = await readArchive(DEFAULT.bytes, { source: { maxRead: 7 } });

      expect(result.ok).toBe(true);
      expect(sink.entries.map(recordedData)).toEqual(FILES.map(({ data }) => data));
    });

    it('copies an entry larger than one read in chunks of at most ZIP_READ_CHUNK_BYTES', async () => {
      const large = new Uint8Array(2 * ZIP_READ_CHUNK_BYTES + 3).map((_, index) => index % 251);
      const files = [{ name: 'database.sqlite', data: large }];
      const archive = buildBackupArchive(files);

      const { result, sink } = await readArchive(archive.bytes, { archive });

      expect(result.ok).toBe(true);
      const chunks = sink.entries[0]?.chunks ?? [];
      expect(chunks.length).toBeGreaterThan(2);
      expect(chunks.every((chunk) => chunk.length <= ZIP_READ_CHUNK_BYTES)).toBe(true);
      expect(recordedData({ path: '', chunks, closed: true })).toEqual(large);
    });

    it('reads a backup whose manifest passed readManifest', async () => {
      const source = memorySource(DEFAULT.bytes);
      const manifestBytes = await readBackupManifestBytes(source);
      if (!manifestBytes.ok) throw new Error('manifest not read');
      const verdict = readManifest(manifestBytes.value, {
        fileSize: source.size,
        appSchemaVersion: 1,
      });
      if (!verdict.ok) throw new Error('manifest not valid');
      const sink = recordingSink();

      const result = await copyBackupEntriesWithin(
        {
          source,
          manifestBytes: manifestBytes.value,
          entries: verdict.value.manifest.entries,
          sink,
        },
        ZIP_FIELD_LIMITS,
      );

      expect(result.ok).toBe(true);
      expect(sink.entries).toHaveLength(FILES.length);
    });
  });

  describe('the negative corpus', () => {
    const database = localHeaderAt(DEFAULT, 1);
    const photo = localHeaderAt(DEFAULT, 2);
    const photoCentral = centralHeaderAt(DEFAULT, 2);

    /** A different photo name of the same length, which breaks out of `files/`. */
    const ESCAPING = '../../../../../../../../../../../../../../../../a.jpg';

    it.each([
      ['a data descriptor', setUint16(DEFAULT.bytes, database + FLAGS, 0x0008)],
      ['method 8 (deflate)', setUint16(DEFAULT.bytes, database + METHOD, 8)],
      ['other flags', setUint16(DEFAULT.bytes, database + FLAGS, 0x0800)],
      ['another DOS time', setUint16(DEFAULT.bytes, database + DOS_TIME, 1)],
      [
        'another name in the local header',
        setAscii(DEFAULT.bytes, photo + NAME, DOCUMENT.slice(0, PHOTO.length)),
      ],
      ['an escaping name in the local header', setAscii(DEFAULT.bytes, photo + NAME, ESCAPING)],
      [
        'an escaping name in both headers',
        setAscii(
          setAscii(DEFAULT.bytes, photo + NAME, ESCAPING),
          photoCentral + CENTRAL_NAME,
          ESCAPING,
        ),
      ],
      [
        'another name in the central directory',
        setAscii(DEFAULT.bytes, photoCentral + CENTRAL_NAME, ESCAPING),
      ],
      [
        'another CRC-32 in the central directory',
        setUint32(DEFAULT.bytes, photoCentral + CENTRAL_CRC32, 1),
      ],
      [
        'external attributes',
        setUint32(DEFAULT.bytes, photoCentral + CENTRAL_EXTERNAL_ATTRIBUTES, 0x10),
      ],
      ['bytes after the end record', new Uint8Array([...DEFAULT.bytes, 0])],
      ['a comment', withComment(DEFAULT.bytes)],
      ['a gap before an entry', withGapBefore(DEFAULT.bytes, photo)],
      ['a manifest with an extra field', withManifestExtraField(DEFAULT.bytes)],
    ])('rejects %s with reason container', async (_case, bytes) => {
      const { result } = await readArchive(bytes);

      expect(result).toEqual({
        ok: false,
        error: { code: 'backup-corrupted', reason: 'container' },
      });
    });

    it('never opens an entry whose local header names something else', async () => {
      const { sink } = await readArchive(setAscii(DEFAULT.bytes, photo + NAME, ESCAPING));

      expect(sink.entries.map(({ path }) => path)).toEqual(['database.sqlite']);
    });

    it.each([
      ['home.db-wal', textBytes('wal')],
      ['files/photo/', new Uint8Array()],
    ])(
      'rejects an entry %s that the manifest does not list, writing none of it',
      async (name, data) => {
        // `files/photo/` is a directory entry; the writer refuses such a name, so it is patched in.
        const planned = name.endsWith('/') ? name.slice(0, -1) + 'x' : name;
        const archive = buildBackupArchive(FILES, {
          archiveFiles: [FILES[0], { name: planned, data }, ...FILES.slice(1)].filter(
            (file) => file !== undefined,
          ),
        });
        const bytes = name === planned ? archive.bytes : patchAll(archive.bytes, planned, name);
        const listed = { ...archive, entries: DEFAULT.entries };

        const { result, sink } = await readArchive(bytes, { archive: listed });

        expect(result).toEqual({
          ok: false,
          error: { code: 'backup-corrupted', reason: 'container' },
        });
        // The archive is larger than the manifest's layout, so nothing is opened at all.
        expect(sink.entries).toEqual([]);
      },
    );

    it('rejects an entry after the last listed one before writing anything', async () => {
      const archive = buildBackupArchive(FILES, {
        archiveFiles: [...FILES, { name: 'home.db-wal', data: textBytes('wal') }],
      });

      const { result, sink } = await readArchive(archive.bytes, { archive });

      expect(result).toEqual({
        ok: false,
        error: { code: 'backup-corrupted', reason: 'container' },
      });
      expect(sink.entries).toEqual([]);
    });

    it('rejects a size in the local header that differs from the manifest', async () => {
      // Same total size, so only the headers tell: the database is one byte longer, the photo
      // one byte shorter than the manifest says.
      const archiveFiles = [
        { name: 'database.sqlite', data: new Uint8Array([...(FILES[0]?.data ?? []), 0]) },
        { name: PHOTO, data: SIGNATURES.slice(1) },
        { name: DOCUMENT, data: new Uint8Array() },
      ];
      const archive = buildBackupArchive(FILES, { archiveFiles });

      const { result, sink } = await readArchive(archive.bytes, {
        archive: { ...archive, entries: DEFAULT.entries },
      });

      expect(result).toEqual({
        ok: false,
        error: { code: 'backup-corrupted', reason: 'container' },
      });
      expect(sink.entries).toEqual([]);
    });

    it('rejects entries in another order than the manifest', async () => {
      const reordered = {
        ...DEFAULT,
        entries: [DEFAULT.entries[0], DEFAULT.entries[2], DEFAULT.entries[1]].filter(
          (entry) => entry !== undefined,
        ),
      };

      const { result } = await readArchive(DEFAULT.bytes, { archive: reordered });

      expect(result).toEqual({
        ok: false,
        error: { code: 'backup-corrupted', reason: 'container' },
      });
    });

    it('rejects manifest bytes other than the archive holds', async () => {
      const source = memorySource(DEFAULT.bytes);
      const other = DEFAULT.manifestBytes.slice();
      other[other.length - 1] = 0x20;

      const result = await copyBackupEntriesWithin(
        { source, manifestBytes: other, entries: DEFAULT.entries, sink: recordingSink() },
        ZIP_FIELD_LIMITS,
      );

      expect(result).toEqual({
        ok: false,
        error: { code: 'backup-corrupted', reason: 'container' },
      });
    });

    it('rejects a ZIP64 size beyond Number.MAX_SAFE_INTEGER', async () => {
      const archive = buildBackupArchive(FILES, { limits: ALL_ZIP64 });
      const databaseHeader = localHeaderAt(archive, 1);
      // The ZIP64 extra field follows the name; its first value is the size, low word first.
      const highWord = databaseHeader + NAME + 'database.sqlite'.length + 4 + 4;
      const bytes = setUint32(archive.bytes, highWord, 0x0020_0000);

      const { result, sink } = await readArchive(bytes, { archive, limits: ALL_ZIP64 });

      expect(result).toEqual({
        ok: false,
        error: { code: 'backup-corrupted', reason: 'container' },
      });
      expect(sink.entries).toEqual([]);
    });

    it.each([
      [
        'a flipped data byte',
        setByte(DEFAULT.bytes, localHeaderAt(DEFAULT, 2) + NAME + PHOTO.length, 0),
      ],
      ['another CRC-32 in the local header', setUint32(DEFAULT.bytes, database + CRC32, 1)],
    ])('rejects %s with reason hash, after copying the entry', async (_case, bytes) => {
      const { result, sink } = await readArchive(bytes);

      expect(result).toEqual({ ok: false, error: { code: 'backup-corrupted', reason: 'hash' } });
      expect(sink.entries.at(-1)?.closed).toBe(true);
    });

    it('rejects every cut of the file', async () => {
      for (let length = 0; length < DEFAULT.bytes.length; length += 1) {
        const { result } = await readArchive(DEFAULT.bytes.subarray(0, length));
        expect(result.ok).toBe(false);
      }
    });

    it('rejects a source that ends before its reported size', async () => {
      const cut = DEFAULT.bytes.slice(0, photo + 40);

      const { result } = await readArchive(cut, { source: { size: DEFAULT.bytes.length } });

      expect(result).toEqual({
        ok: false,
        error: { code: 'backup-corrupted', reason: 'container' },
      });
    });

    it('rejects a source that ends inside an entry before its reported size', async () => {
      const large = new Uint8Array(100);
      const files = [{ name: 'database.sqlite', data: large }];
      const archive = buildBackupArchive(files);
      const cut = archive.bytes.slice(0, localHeaderAt(archive, 1) + NAME + 15 + 50);

      const { result, sink } = await readArchive(cut, {
        archive,
        source: { size: archive.bytes.length },
      });

      expect(result).toEqual({
        ok: false,
        error: { code: 'backup-corrupted', reason: 'container' },
      });
      expect(sink.entries[0]?.closed).toBe(true);
    });

    it('rejects a source with more bytes than its reported size', async () => {
      const { result } = await readArchive(new Uint8Array([...DEFAULT.bytes, 1]), {
        source: { size: DEFAULT.bytes.length },
      });

      expect(result).toEqual({
        ok: false,
        error: { code: 'backup-corrupted', reason: 'container' },
      });
    });
  });

  describe('the ports', () => {
    it('closes the entry and passes on an error of write', async () => {
      const error = new Error('ENOSPC');
      let closed = false;
      const sink: BackupEntrySink = {
        openEntry: () =>
          Promise.resolve({
            write: () => Promise.reject(error),
            close: () => {
              closed = true;
              return Promise.resolve();
            },
          }),
      };

      await expect(readArchive(DEFAULT.bytes, { sink })).rejects.toBe(error);
      expect(closed).toBe(true);
    });

    it('passes on the error of write, not the one close throws after it', async () => {
      const writeError = new Error('ENOSPC');
      let closeCalls = 0;
      const sink: BackupEntrySink = {
        openEntry: () =>
          Promise.resolve({
            write: () => Promise.reject(writeError),
            close: () => {
              closeCalls += 1;
              return Promise.reject(new Error('EIO'));
            },
          }),
      };

      await expect(readArchive(DEFAULT.bytes, { sink })).rejects.toBe(writeError);
      expect(closeCalls).toBe(1);
      expect(writeError.cause).toBeUndefined();
    });

    it('passes on the error of write when close throws synchronously after it', async () => {
      const writeError = new Error('ENOSPC');
      const sink: BackupEntrySink = {
        openEntry: () =>
          Promise.resolve({
            write: () => Promise.reject(writeError),
            close: () => {
              throw new Error('EIO');
            },
          }),
      };

      await expect(readArchive(DEFAULT.bytes, { sink })).rejects.toBe(writeError);
    });

    it('passes on an error of the source, not the one close throws after it', async () => {
      const readError = new Error('EIO on read');
      const dataStart = localHeaderAt(DEFAULT, 1) + NAME + 'database.sqlite'.length;
      const source: ZipByteSource = {
        size: DEFAULT.bytes.length,
        read: (offset, length) =>
          offset >= dataStart
            ? Promise.reject(readError)
            : Promise.resolve(DEFAULT.bytes.slice(offset, Math.min(offset + length, dataStart))),
      };
      const sink: BackupEntrySink = {
        openEntry: () =>
          Promise.resolve({
            write: () => Promise.resolve(),
            close: () => Promise.reject(new Error('close failed')),
          }),
      };

      const result = copyBackupEntriesWithin(
        { source, manifestBytes: DEFAULT.manifestBytes, entries: DEFAULT.entries, sink },
        ZIP_FIELD_LIMITS,
      );

      await expect(result).rejects.toBe(readError);
    });

    it('passes on an error of close when write did not throw', async () => {
      const error = new Error('EIO');
      const sink: BackupEntrySink = {
        openEntry: () =>
          Promise.resolve({ write: () => Promise.resolve(), close: () => Promise.reject(error) }),
      };

      await expect(readArchive(DEFAULT.bytes, { sink })).rejects.toBe(error);
    });

    it('passes on an error of close for an entry whose data ends early', async () => {
      const error = new Error('EIO');
      const dataStart = localHeaderAt(DEFAULT, 1) + NAME + 'database.sqlite'.length;
      const sink: BackupEntrySink = {
        openEntry: () =>
          Promise.resolve({ write: () => Promise.resolve(), close: () => Promise.reject(error) }),
      };

      const result = copyBackupEntriesWithin(
        {
          source: memorySource(DEFAULT.bytes.slice(0, dataStart + 10), {
            size: DEFAULT.bytes.length,
          }),
          manifestBytes: DEFAULT.manifestBytes,
          entries: DEFAULT.entries,
          sink,
        },
        ZIP_FIELD_LIMITS,
      );

      await expect(result).rejects.toBe(error);
    });

    it('throws for entries that are not those of a checked manifest', async () => {
      const archive = { ...DEFAULT, entries: DEFAULT.entries.slice(1) };

      await expect(readArchive(DEFAULT.bytes, { archive })).rejects.toThrow(BackupZipOrderError);
    });

    it('throws for an invalid source size', async () => {
      const result = copyBackupEntriesWithin(
        {
          source: memorySource(DEFAULT.bytes, { size: -1 }),
          manifestBytes: DEFAULT.manifestBytes,
          entries: DEFAULT.entries,
          sink: recordingSink(),
        },
        ZIP_FIELD_LIMITS,
      );

      await expect(result).rejects.toThrow(RangeError);
    });
  });
});

function setByte(bytes: Uint8Array, offset: number, value: number): Uint8Array {
  const copy = bytes.slice();
  copy[offset] = value;
  return copy;
}

/** `bytes` with every occurrence of the ASCII text `from` replaced by `to` of the same length. */
function patchAll(bytes: Uint8Array, from: string, to: string): Uint8Array {
  const copy = Buffer.from(bytes);
  const fromBytes = Buffer.from(from, 'ascii');
  for (let at = copy.indexOf(fromBytes); at !== -1; at = copy.indexOf(fromBytes, at + 1)) {
    copy.write(to, at, 'ascii');
  }
  return new Uint8Array(copy);
}

/** `bytes` with a one-byte comment on the end record. */
function withComment(bytes: Uint8Array): Uint8Array {
  const commented = new Uint8Array([...bytes, 0x61]);
  return setUint16(commented, commented.length - 3, 1);
}

/** `bytes` with one byte inserted before `offset` and the last byte dropped, so the size stays. */
function withGapBefore(bytes: Uint8Array, offset: number): Uint8Array {
  return new Uint8Array([...bytes.subarray(0, offset), 0, ...bytes.subarray(offset, -1)]);
}

/** `bytes` with an empty extra field (ID `0xCAFE`) in the manifest's local header. */
function withManifestExtraField(bytes: Uint8Array): Uint8Array {
  const nameEnd = NAME + 'manifest.json'.length;
  const extended = new Uint8Array([
    ...bytes.subarray(0, nameEnd),
    0xfe,
    0xca,
    0,
    0,
    ...bytes.subarray(nameEnd, bytes.length - 4),
  ]);
  return setUint16(extended, 28, 4);
}

/**
 * `bytes` with an extra field (ID `0xCAFE`) holding `data` in the manifest's local header; the
 * rest of the file moves back, as a writer that adds one would lay it out.
 */
function withManifestExtraFieldData(bytes: Uint8Array, data: Uint8Array): Uint8Array {
  const nameEnd = NAME + 'manifest.json'.length;
  const field = new Uint8Array(4 + data.length);
  const view = new DataView(field.buffer);
  view.setUint16(0, 0xcafe, true);
  view.setUint16(2, data.length, true);
  field.set(data, 4);
  const extended = new Uint8Array([
    ...bytes.subarray(0, nameEnd),
    ...field,
    ...bytes.subarray(nameEnd),
  ]);
  return setUint16(extended, 28, field.length);
}
