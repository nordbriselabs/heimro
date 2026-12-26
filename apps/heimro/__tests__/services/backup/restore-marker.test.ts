import { describe, expect, it } from '@jest/globals';

import type { ReadableFile, WritableFile } from '../../../services/backup/backup-archive';
import {
  classifyRestoreMarker,
  encodeRestoreMarker,
  readRestoreMarker,
  RESTORE_MARKER_MAX_BYTES,
  RESTORE_MARKER_MAX_ITEMS,
  RestoreMarkerInvalidError,
  RestoreMarkerPathRefusedError,
  RestoreMarkerReadError,
  RestoreMarkerWriteError,
  writeRestoreMarker,
  type RestoreMarker,
  type RestoreMarkerFiles,
  type RestoreMarkerPathRefusal,
  type RestoreMarkerWriteStep,
} from '../../../services/backup/restore-marker';
import type { EntryStat, FileStat } from '../../../services/files/file-stat';

const DOCUMENT = '/doc';
/** Where the document directory really is: a link above it, like `/var` → `/private/var` on iOS. */
const REAL_DOCUMENT = '/private/doc';
const MARKER = `${DOCUMENT}/restore.json`;
const ROLLBACK = `${DOCUMENT}/restore-rollback.json`;
const PARTIAL = `${DOCUMENT}/restore.json.partial`;
const ELSEWHERE = '/elsewhere/target';
const PHOTO = 'photo/0194f3a2-7c1e-7abc-8def-0123456789ab.jpg';
const INVOICE = 'document/0194f3a2-7c1e-7abc-8def-0123456789ac.pdf';
const LOST_PHOTO = 'photo/0194f3a2-7c1e-7abc-8def-0123456789ad.jpg';
const CREATED_AT = 1_798_761_600_000;

const MARKER_CONTENT: RestoreMarker = {
  createdAt: CREATED_AT,
  safety: 'zip',
  files: [
    { path: PHOTO, size: 1_834_201 },
    { path: INVOICE, size: 0 },
  ],
  missingFiles: [LOST_PHOTO],
};

const ascii = (text: string): Uint8Array => Uint8Array.from(text, (char) => char.charCodeAt(0));
const text = (bytes: Uint8Array): string => String.fromCharCode(...bytes);
const json = (value: unknown): Uint8Array => ascii(JSON.stringify(value));

/** A version-1 marker as JSON, with `changes` applied (a key set to `undefined` is left out). */
const markerJson = (changes: Record<string, unknown> = {}): Record<string, unknown> => ({
  marker_version: 1,
  created_at: CREATED_AT,
  safety: 'folder',
  files: [{ path: PHOTO, size: 5 }],
  missing_files: [],
  ...changes,
});

type Entry =
  | { readonly type: 'directory' }
  | { readonly type: 'file'; bytes: Uint8Array }
  | { readonly type: 'symlink'; readonly target: string };

/** Which call of the fake fails, and how. */
type Failure =
  | 'createNew'
  /** The file is created, then opening it fails. */
  | 'openAfterCreate'
  | 'writeBytes'
  | 'close'
  | 'rename'
  | 'renameAfterLanding'
  | 'removeFile'
  | 'openForReading'
  | 'readBytes'
  | 'readClose';

/**
 * A fake document directory: entries by path, links at the last component only, and the
 * document directory reached through a link above it. Records every changing call in order.
 */
interface Disk {
  readonly tree: Map<string, Entry>;
  readonly calls: string[];
  readonly files: RestoreMarkerFiles;
  readonly failures: Set<Failure>;
  /** If set, `createNew` puts this entry at the path instead of an empty file (a race). */
  createAs: Entry | null;
  /** Runs right after `close` returned (a race before the rename). */
  afterClose: (() => void) | null;
  /** Paths whose `lstat` throws. */
  readonly lstatFails: Set<string>;
  /** Paths whose `realpath` answers this instead (a link on the way the fake cannot model). */
  readonly redirects: Map<string, string>;
  /** Overrides the `size` a read handle reports. */
  handleSize: number | null | undefined;
  readonly closedHandles: string[];
}

function disk(): Disk {
  const tree = new Map<string, Entry>([[DOCUMENT, { type: 'directory' }]]);
  const failures = new Set<Failure>();
  const lstatFails = new Set<string>();
  const redirects = new Map<string, string>();
  const fail = (failure: Failure): void => {
    if (failures.has(failure)) throw new Error(`fake: ${failure} failed at ${DOCUMENT}`);
  };
  const fileStat: FileStat = {
    lstat: (path): EntryStat | null => {
      if (lstatFails.has(path)) throw new Error(`fake: lstat failed at ${path}`);
      const entry = tree.get(path);
      if (entry === undefined) return null;
      if (entry.type === 'file') return { type: 'file', size: entry.bytes.length };
      return { type: entry.type };
    },
    realpath: (path) => {
      const redirected = redirects.get(path);
      if (redirected !== undefined) return redirected;
      const entry = tree.get(path);
      if (entry === undefined) throw new Error('fake: ENOENT');
      if (entry.type === 'symlink') return entry.target;
      return REAL_DOCUMENT + path.slice(DOCUMENT.length);
    },
  };
  const state: Disk = {
    tree,
    calls: [],
    failures,
    createAs: null,
    afterClose: null,
    lstatFails,
    redirects,
    handleSize: undefined,
    closedHandles: [],
    files: {
      documentDirectory: DOCUMENT,
      fileStat,
      createNew: (path): WritableFile => {
        state.calls.push(`create ${path}`);
        if (tree.has(path)) throw new Error('fake: exists');
        fail('createNew');
        const entry: Entry = state.createAs ?? { type: 'file', bytes: new Uint8Array(0) };
        tree.set(path, entry);
        fail('openAfterCreate');
        return {
          writeBytes: (chunk) => {
            state.calls.push(`write ${path} ${chunk.length}`);
            fail('writeBytes');
            if (entry.type === 'file') {
              const joined = new Uint8Array(entry.bytes.length + chunk.length);
              joined.set(entry.bytes);
              joined.set(chunk, entry.bytes.length);
              entry.bytes = joined;
            }
            return Promise.resolve();
          },
          close: () => {
            state.calls.push(`close ${path}`);
            fail('close');
            state.afterClose?.();
          },
        };
      },
      openForReading: (path): ReadableFile => {
        state.calls.push(`open ${path}`);
        fail('openForReading');
        const entry = tree.get(path);
        if (entry?.type !== 'file') throw new Error('fake: no file');
        const content = entry.bytes;
        const handle = {
          offset: 0 as number | null,
          size: state.handleSize === undefined ? content.length : state.handleSize,
          readBytes: (length: number): Uint8Array => {
            fail('readBytes');
            const start = handle.offset ?? 0;
            const chunk = content.slice(start, start + length);
            handle.offset = start + chunk.length;
            return chunk;
          },
          close: (): void => {
            state.closedHandles.push(path);
            fail('readClose');
          },
        };
        return handle as unknown as ReadableFile;
      },
      rename: (from, to) => {
        state.calls.push(`rename ${from} ${to}`);
        fail('rename');
        const entry = tree.get(from);
        if (entry === undefined || tree.has(to)) throw new Error('fake: cannot rename');
        tree.delete(from);
        tree.set(to, entry);
        fail('renameAfterLanding');
      },
      removeFile: (path) => {
        state.calls.push(`remove ${path}`);
        fail('removeFile');
        tree.delete(path);
      },
    },
  };
  return state;
}

/** The bytes of the file at `path`, or undefined. */
function bytesAt(state: Disk, path: string): Uint8Array | undefined {
  const entry = state.tree.get(path);
  return entry?.type === 'file' ? entry.bytes : undefined;
}

/** The error `call` throws. */
function thrownBy(call: () => unknown): unknown {
  try {
    call();
  } catch (error) {
    return error;
  }
  throw new Error('expected a throw');
}

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error('expected a rejection');
    },
    (error: unknown) => error,
  );
}

/** Asserts the write failed in `step` with what it left, and that the error names no path. */
async function expectWriteFailure(
  promise: Promise<void>,
  expected: { step: RestoreMarkerWriteStep; partialLeft: boolean; markerMayExist?: boolean },
): Promise<RestoreMarkerWriteError> {
  const error = await rejectionOf(promise);
  expect(error).toBeInstanceOf(RestoreMarkerWriteError);
  const failure = error as RestoreMarkerWriteError;
  expect(failure).toMatchObject({
    code: 'restoreMarkerWriteFailed',
    step: expected.step,
    partialLeft: expected.partialLeft,
    markerMayExist: expected.markerMayExist ?? false,
  });
  expect(failure.message).not.toContain('/');
  // The cause is hidden from serialisation, so no path of the cause leaves through a log.
  expect(JSON.stringify(failure)).not.toContain('/');
  expect(Object.keys(failure)).not.toContain('cause');
  return failure;
}

function expectRefusal(error: RestoreMarkerWriteError, reason: RestoreMarkerPathRefusal): void {
  expect(error.cause).toBeInstanceOf(RestoreMarkerPathRefusedError);
  expect(error.cause).toMatchObject({ code: 'restoreMarkerPathRefused', reason });
  expect((error.cause as Error).message).not.toContain('/');
}

describe('encodeRestoreMarker', () => {
  it('writes the fields of ADR-0012 as compact JSON in a fixed order', () => {
    expect(text(encodeRestoreMarker(MARKER_CONTENT))).toBe(
      '{"marker_version":1,"created_at":1798761600000,"safety":"zip",' +
        `"files":[{"path":"${PHOTO}","size":1834201},{"path":"${INVOICE}","size":0}],` +
        `"missing_files":["${LOST_PHOTO}"]}`,
    );
  });

  it('writes the folder fallback and empty lists', () => {
    const marker: RestoreMarker = { createdAt: 0, safety: 'folder', files: [], missingFiles: [] };
    expect(text(encodeRestoreMarker(marker))).toBe(
      '{"marker_version":1,"created_at":0,"safety":"folder","files":[],"missing_files":[]}',
    );
  });

  it('keeps nothing but path and size of a file', () => {
    const file = { path: PHOTO, size: 3, sha256: 'a'.repeat(64) };
    const marker = { ...MARKER_CONTENT, files: [file], missingFiles: [] };
    expect(text(encodeRestoreMarker(marker))).not.toContain('sha256');
  });

  it.each<[string, Partial<RestoreMarker>]>([
    ['a negative created_at', { createdAt: -1 }],
    ['a fractional created_at', { createdAt: 1.5 }],
    ['a created_at beyond the timestamp limit', { createdAt: 8.64e15 + 1 }],
    ['an unknown safety', { safety: 'cloud' as RestoreMarker['safety'] }],
    ['a path outside the path rule', { files: [{ path: 'photo/../home.db', size: 1 }] }],
    ['a negative size', { files: [{ path: PHOTO, size: -1 }] }],
    ['a size beyond a safe integer', { files: [{ path: PHOTO, size: 2 ** 53 }] }],
    [
      'a path listed twice',
      {
        files: [
          { path: PHOTO, size: 1 },
          { path: PHOTO, size: 1 },
        ],
      },
    ],
    ['a missing path outside the path rule', { missingFiles: ['Photo/A.JPG'] }],
    ['a missing path listed twice', { missingFiles: [LOST_PHOTO, LOST_PHOTO] }],
    ['a missing path that is staged as well', { missingFiles: [PHOTO] }],
  ])('refuses %s', (_case, change) => {
    const call = () => encodeRestoreMarker({ ...MARKER_CONTENT, ...change });
    expect(call).toThrow(RestoreMarkerInvalidError);
    expect(thrownBy(call)).toMatchObject({ code: 'restoreMarkerInvalid', reason: 'content' });
  });

  it('refuses more files or missing files than the cap', () => {
    const paths = Array.from({ length: RESTORE_MARKER_MAX_ITEMS + 1 }, (_, index) => `p/${index}`);
    const tooManyFiles = { ...MARKER_CONTENT, files: paths.map((path) => ({ path, size: 1 })) };
    const tooManyMissing = { ...MARKER_CONTENT, files: [], missingFiles: paths };
    expect(() => encodeRestoreMarker(tooManyFiles)).toThrow(RestoreMarkerInvalidError);
    expect(() => encodeRestoreMarker(tooManyMissing)).toThrow(RestoreMarkerInvalidError);
    // Exactly the cap is fine.
    const atCap = { ...MARKER_CONTENT, files: [], missingFiles: paths.slice(1) };
    expect(() => encodeRestoreMarker(atCap)).not.toThrow();
  });

  it('refuses a marker that would exceed the byte cap', () => {
    // 195 bytes each, within the path rule; 100,000 of them exceed 16 MiB.
    const paths = Array.from(
      { length: RESTORE_MARKER_MAX_ITEMS },
      (_, index) => `${'a'.repeat(95)}/${String(index).padStart(6, '0')}${'b'.repeat(93)}`,
    );
    const marker = { ...MARKER_CONTENT, files: [], missingFiles: paths };
    expect(thrownBy(() => encodeRestoreMarker(marker))).toMatchObject({ reason: 'too-large' });
  });
});

describe('classifyRestoreMarker', () => {
  it('reads back what it wrote', () => {
    expect(classifyRestoreMarker(encodeRestoreMarker(MARKER_CONTENT))).toEqual({
      status: 'valid',
      marker: MARKER_CONTENT,
    });
  });

  it.each([0, 8.64e15])('reads created_at %d, within the timestamp limit (ADR-0029 §8)', (ms) => {
    expect(classifyRestoreMarker(json(markerJson({ created_at: ms })))).toMatchObject({
      status: 'valid',
      marker: { createdAt: ms },
    });
  });

  it('reads a version-1 marker as an earlier app wrote it', () => {
    // A marker of version 1 as it sits on devices. Never change this literal: a reader that no
    // longer accepts it would break the start-up recovery of a restore in progress (ADR-0012 §5).
    const storedMarker =
      '{"marker_version":1,"created_at":1798761600000,"safety":"zip",' +
      '"files":[{"path":"photo/0194f3a2-7c1e-7abc-8def-0123456789ab.jpg","size":1834201},' +
      '{"path":"document/0194f3a2-7c1e-7abc-8def-0123456789ac.pdf","size":0}],' +
      '"missing_files":["photo/0194f3a2-7c1e-7abc-8def-0123456789ad.jpg"]}';
    expect(classifyRestoreMarker(ascii(storedMarker))).toEqual({
      status: 'valid',
      marker: {
        createdAt: 1_798_761_600_000,
        safety: 'zip',
        files: [
          { path: 'photo/0194f3a2-7c1e-7abc-8def-0123456789ab.jpg', size: 1_834_201 },
          { path: 'document/0194f3a2-7c1e-7abc-8def-0123456789ac.pdf', size: 0 },
        ],
        missingFiles: ['photo/0194f3a2-7c1e-7abc-8def-0123456789ad.jpg'],
      },
    });
  });

  it('ignores unknown fields of version 1, as an older reader of a newer marker would', () => {
    const marker = markerJson({
      later_field: { anything: true },
      files: [{ path: PHOTO, size: 5, later: 'x' }],
    });
    expect(classifyRestoreMarker(json(marker))).toEqual({
      status: 'valid',
      marker: {
        createdAt: CREATED_AT,
        safety: 'folder',
        files: [{ path: PHOTO, size: 5 }],
        missingFiles: [],
      },
    });
  });

  it('accepts whitespace and escapes in valid JSON', () => {
    const pretty = JSON.stringify(markerJson(), null, 2).replace('"folder"', '"\\u0066older"');
    expect(classifyRestoreMarker(ascii(pretty))).toMatchObject({ status: 'valid' });
  });

  it('finds an empty marker unreadable', () => {
    expect(classifyRestoreMarker(new Uint8Array(0))).toEqual({
      status: 'unreadable',
      reason: 'empty',
    });
  });

  it('finds a marker above the byte cap unreadable without parsing it', () => {
    const bytes = new Uint8Array(RESTORE_MARKER_MAX_BYTES + 1).fill(0x20);
    expect(classifyRestoreMarker(bytes)).toEqual({ status: 'unreadable', reason: 'too-large' });
  });

  it('finds every truncation of a valid marker unreadable, never valid or of another version', () => {
    const whole = encodeRestoreMarker(MARKER_CONTENT);
    for (let length = 1; length < whole.length; length += 1) {
      const result = classifyRestoreMarker(whole.subarray(0, length));
      expect(result.status).toBe('unreadable');
    }
  });

  it.each<[string, string]>([
    ['no JSON', 'restore'],
    ['a cut-off object', '{"marker_version":1,'],
    ['an array', '[1]'],
    ['null', 'null'],
    ['a number', '1'],
    ['a string', '"marker"'],
    ['a byte order mark before the object', 'ï»¿{"marker_version":1}'],
    ['NUL bytes, as a power loss can leave', '\u0000\u0000\u0000'],
  ])('finds %s unreadable as syntax', (_case, content) => {
    expect(classifyRestoreMarker(ascii(content))).toEqual({
      status: 'unreadable',
      reason: 'syntax',
    });
  });

  it.each<[string, Record<string, unknown>]>([
    ['no marker_version', markerJson({ marker_version: undefined })],
    ['marker_version as text', markerJson({ marker_version: '1' })],
    ['marker_version 0', markerJson({ marker_version: 0 })],
    ['a negative marker_version', markerJson({ marker_version: -2 })],
    ['a fractional marker_version', markerJson({ marker_version: 1.5 })],
    ['a marker_version beyond a safe integer', markerJson({ marker_version: 2 ** 53 })],
    ['no created_at', markerJson({ created_at: undefined })],
    ['created_at as text', markerJson({ created_at: String(CREATED_AT) })],
    ['a negative created_at', markerJson({ created_at: -1 })],
    // ADR-0029 §1, §8: P2 (b) names data.damaged-<created_at>/ by it, so only a bounded integer.
    ['a fractional created_at', markerJson({ created_at: CREATED_AT + 0.5 })],
    ['created_at one above the timestamp limit', markerJson({ created_at: 8.64e15 + 1 })],
    ['created_at at a safe integer', markerJson({ created_at: Number.MAX_SAFE_INTEGER })],
    ['created_at beyond a safe integer', markerJson({ created_at: 2 ** 53 })],
    ['created_at far beyond a safe integer', markerJson({ created_at: 1e300 })],
    ['no safety', markerJson({ safety: undefined })],
    ['an unknown safety', markerJson({ safety: 'cloud' })],
    ['no files', markerJson({ files: undefined })],
    ['files as an object', markerJson({ files: { path: PHOTO, size: 1 } })],
    ['a file that is no object', markerJson({ files: [PHOTO] })],
    ['a file that is an array', markerJson({ files: [[PHOTO, 1]] })],
    ['a file without a size', markerJson({ files: [{ path: PHOTO }] })],
    ['a file size as text', markerJson({ files: [{ path: PHOTO, size: '1' }] })],
    ['a fractional file size', markerJson({ files: [{ path: PHOTO, size: 0.5 }] })],
    ['a file without a path', markerJson({ files: [{ size: 1 }] })],
    ['a path that climbs out', markerJson({ files: [{ path: '../data/home.db', size: 1 }] })],
    ['an absolute path', markerJson({ files: [{ path: '/doc/data/home.db', size: 1 }] })],
    [
      'a path listed twice',
      markerJson({
        files: [
          { path: PHOTO, size: 1 },
          { path: PHOTO, size: 2 },
        ],
      }),
    ],
    ['no missing_files', markerJson({ missing_files: undefined })],
    ['a missing path that is no text', markerJson({ missing_files: [1] })],
    ['a missing path outside the path rule', markerJson({ missing_files: ['a\\b'] })],
    ['a missing path listed twice', markerJson({ missing_files: [LOST_PHOTO, LOST_PHOTO] })],
    ['a missing path that is staged', markerJson({ missing_files: [PHOTO] })],
  ])('finds a version-1 marker with %s unreadable as content', (_case, marker) => {
    expect(classifyRestoreMarker(json(marker))).toEqual({
      status: 'unreadable',
      reason: 'content',
    });
  });

  it('finds more items than the cap unreadable before looking at them', () => {
    const items = Array.from({ length: RESTORE_MARKER_MAX_ITEMS + 1 }, () => 0);
    expect(classifyRestoreMarker(json(markerJson({ files: items })))).toMatchObject({
      reason: 'content',
    });
    expect(classifyRestoreMarker(json(markerJson({ missing_files: items })))).toMatchObject({
      reason: 'content',
    });
  });

  it('finds a non-ASCII byte in a version-1 path unreadable as content', () => {
    const bytes = encodeRestoreMarker(MARKER_CONTENT);
    const index = text(bytes).indexOf('photo');
    const damaged = Uint8Array.from(bytes);
    damaged[index] = 0xe9;
    expect(classifyRestoreMarker(damaged)).toEqual({ status: 'unreadable', reason: 'content' });
  });

  it.each([2, 7, Number.MAX_SAFE_INTEGER])('reports marker_version %d as unknown', (version) => {
    expect(classifyRestoreMarker(json({ marker_version: version }))).toEqual({
      status: 'unknown-version',
      markerVersion: version,
    });
  });

  it('reports an unknown version whatever its other fields hold, UTF-8 included', () => {
    // "Wohnzimmer ä" in UTF-8: `ä` is the two bytes C3 A4.
    const utf8 = new Uint8Array([
      ...ascii('{"marker_version":2,"files":"anders","note":"Wohnzimmer '),
      0xc3,
      0xa4,
      ...ascii('"}'),
    ]);
    expect(classifyRestoreMarker(utf8)).toEqual({ status: 'unknown-version', markerVersion: 2 });
  });
});

describe('writeRestoreMarker', () => {
  it('creates the partial file new, writes, closes and only then renames it', async () => {
    const state = disk();
    await writeRestoreMarker(state.files, MARKER_CONTENT);
    const bytes = encodeRestoreMarker(MARKER_CONTENT);
    expect(state.calls).toEqual([
      `create ${PARTIAL}`,
      `write ${PARTIAL} ${bytes.length}`,
      `close ${PARTIAL}`,
      `rename ${PARTIAL} ${MARKER}`,
    ]);
    expect(bytesAt(state, MARKER)).toEqual(bytes);
    expect(state.tree.has(PARTIAL)).toBe(false);
  });

  it('round-trips through the file', async () => {
    const state = disk();
    await writeRestoreMarker(state.files, MARKER_CONTENT);
    await expect(readRestoreMarker(state.files)).resolves.toEqual({
      status: 'valid',
      marker: MARKER_CONTENT,
    });
    expect(state.closedHandles).toEqual([MARKER]);
  });

  it('touches nothing for an invalid marker', async () => {
    const state = disk();
    const invalid = { ...MARKER_CONTENT, missingFiles: [PHOTO] };
    await expect(writeRestoreMarker(state.files, invalid)).rejects.toBeInstanceOf(
      RestoreMarkerInvalidError,
    );
    expect(state.calls).toEqual([]);
  });

  it.each([
    ['restore.json', MARKER],
    ['restore-rollback.json', ROLLBACK],
  ])('writes nothing while %s exists', async (_name, path) => {
    const state = disk();
    state.tree.set(path, { type: 'file', bytes: ascii('{}') });
    const error = await expectWriteFailure(writeRestoreMarker(state.files, MARKER_CONTENT), {
      step: 'check',
      partialLeft: false,
    });
    expectRefusal(error, 'marker-exists');
    expect(state.calls).toEqual([]);
    expect(bytesAt(state, path)).toEqual(ascii('{}'));
  });

  it('never writes through a link at the marker name', async () => {
    const state = disk();
    state.tree.set(MARKER, { type: 'symlink', target: ELSEWHERE });
    const error = await expectWriteFailure(writeRestoreMarker(state.files, MARKER_CONTENT), {
      step: 'check',
      partialLeft: false,
    });
    expectRefusal(error, 'marker-exists');
    expect(state.calls).toEqual([]);
    expect(state.tree.get(MARKER)).toEqual({ type: 'symlink', target: ELSEWHERE });
  });

  // A regular file is the leftover cleanup's to remove; a link it never removes (its step fails).
  it.each<[string, Entry]>([
    ['a partial file', { type: 'file', bytes: ascii('{"mark') }],
    ['a link', { type: 'symlink', target: ELSEWHERE }],
  ])('writes nothing and leaves %s at the partial name untouched', async (_case, entry) => {
    const state = disk();
    state.tree.set(PARTIAL, entry);
    const error = await expectWriteFailure(writeRestoreMarker(state.files, MARKER_CONTENT), {
      step: 'check',
      partialLeft: true,
    });
    expectRefusal(error, 'partial-exists');
    expect(state.calls).toEqual([]);
    expect(state.tree.get(PARTIAL)).toBe(entry);
  });

  it('fails in check when lstat fails, and writes nothing', async () => {
    const state = disk();
    state.lstatFails.add(MARKER);
    await expectWriteFailure(writeRestoreMarker(state.files, MARKER_CONTENT), {
      step: 'check',
      partialLeft: false,
    });
    expect(state.calls).toEqual([]);
  });

  it('removes nothing when creating the partial file fails', async () => {
    const state = disk();
    state.failures.add('createNew');
    await expectWriteFailure(writeRestoreMarker(state.files, MARKER_CONTENT), {
      step: 'create',
      partialLeft: false,
    });
    expect(state.calls).toEqual([`create ${PARTIAL}`]);
  });

  it('leaves a partial file created before opening it failed, and removes nothing', async () => {
    const state = disk();
    state.failures.add('openAfterCreate');
    await expectWriteFailure(writeRestoreMarker(state.files, MARKER_CONTENT), {
      step: 'create',
      partialLeft: true,
    });
    // Not confirmed as this run's, so it stays for the leftover cleanup.
    expect(state.calls).toEqual([`create ${PARTIAL}`]);
    expect(bytesAt(state, PARTIAL)).toEqual(new Uint8Array(0));
    expect(state.tree.has(MARKER)).toBe(false);
  });

  it('reports a partial file it cannot see after a failed create as left', async () => {
    const state = disk();
    state.failures.add('createNew');
    state.lstatFails.add(PARTIAL);
    // The first lstat of the partial name belongs to the check; let it pass once.
    const { lstat } = state.files.fileStat;
    let checked = false;
    const files: RestoreMarkerFiles = {
      ...state.files,
      fileStat: {
        ...state.files.fileStat,
        lstat: (path) => {
          if (path === PARTIAL && !checked) {
            checked = true;
            return null;
          }
          return lstat(path);
        },
      },
    };
    await expectWriteFailure(writeRestoreMarker(files, MARKER_CONTENT), {
      step: 'create',
      partialLeft: true,
    });
  });

  it.each<[string, Entry, RestoreMarkerPathRefusal]>([
    ['a link', { type: 'symlink', target: ELSEWHERE }, 'not-a-file'],
    ['a folder', { type: 'directory' }, 'not-a-file'],
  ])(
    'never writes into %s that took the partial name, and leaves it',
    async (_case, entry, reason) => {
      const state = disk();
      state.createAs = entry;
      const error = await expectWriteFailure(writeRestoreMarker(state.files, MARKER_CONTENT), {
        step: 'create',
        partialLeft: true,
      });
      expectRefusal(error, reason);
      expect(state.calls).toEqual([`create ${PARTIAL}`, `close ${PARTIAL}`]);
      expect(state.tree.get(PARTIAL)).toBe(entry);
    },
  );

  it('never writes into a partial file that resolves elsewhere', async () => {
    const state = disk();
    state.redirects.set(PARTIAL, ELSEWHERE);
    const error = await expectWriteFailure(writeRestoreMarker(state.files, MARKER_CONTENT), {
      step: 'create',
      partialLeft: true,
    });
    expectRefusal(error, 'redirected');
    expect(state.calls).toEqual([`create ${PARTIAL}`, `close ${PARTIAL}`]);
  });

  it('removes its partial file when writing fails', async () => {
    const state = disk();
    state.failures.add('writeBytes');
    await expectWriteFailure(writeRestoreMarker(state.files, MARKER_CONTENT), {
      step: 'write',
      partialLeft: false,
    });
    expect(state.calls.slice(-2)).toEqual([`close ${PARTIAL}`, `remove ${PARTIAL}`]);
    expect([...state.tree.keys()]).toEqual([DOCUMENT]);
  });

  it('keeps the write failure when closing after it fails too', async () => {
    const state = disk();
    state.failures.add('writeBytes');
    state.failures.add('close');
    const error = await expectWriteFailure(writeRestoreMarker(state.files, MARKER_CONTENT), {
      step: 'write',
      partialLeft: false,
    });
    expect((error.cause as Error).message).toContain('writeBytes');
    expect(state.tree.has(PARTIAL)).toBe(false);
  });

  it('leaves the partial file to the leftover cleanup when removing it fails', async () => {
    const state = disk();
    state.failures.add('writeBytes');
    state.failures.add('removeFile');
    await expectWriteFailure(writeRestoreMarker(state.files, MARKER_CONTENT), {
      step: 'write',
      partialLeft: true,
    });
    expect(state.tree.has(PARTIAL)).toBe(true);
    expect(state.tree.has(MARKER)).toBe(false);
  });

  it('removes its partial file when closing fails, and closes only once', async () => {
    const state = disk();
    state.failures.add('close');
    await expectWriteFailure(writeRestoreMarker(state.files, MARKER_CONTENT), {
      step: 'close',
      partialLeft: false,
    });
    expect(state.calls.filter((call) => call.startsWith('close'))).toHaveLength(1);
    expect([...state.tree.keys()]).toEqual([DOCUMENT]);
  });

  it('never renames a partial file swapped for a link after it was closed', async () => {
    const state = disk();
    const link: Entry = { type: 'symlink', target: ELSEWHERE };
    state.afterClose = () => state.tree.set(PARTIAL, link);
    const error = await expectWriteFailure(writeRestoreMarker(state.files, MARKER_CONTENT), {
      step: 'rename',
      partialLeft: true,
    });
    expectRefusal(error, 'not-a-file');
    expect(state.calls.some((call) => call.startsWith('rename'))).toBe(false);
    expect(state.calls.some((call) => call.startsWith('remove'))).toBe(false);
    expect(state.tree.get(PARTIAL)).toBe(link);
    expect(state.tree.has(MARKER)).toBe(false);
  });

  it('removes its partial file when the rename fails, and no marker exists', async () => {
    const state = disk();
    state.failures.add('rename');
    await expectWriteFailure(writeRestoreMarker(state.files, MARKER_CONTENT), {
      step: 'rename',
      partialLeft: false,
      markerMayExist: false,
    });
    expect(state.calls.slice(-1)).toEqual([`remove ${PARTIAL}`]);
    expect([...state.tree.keys()]).toEqual([DOCUMENT]);
  });

  it('reports a marker that landed although the rename failed', async () => {
    const state = disk();
    state.failures.add('renameAfterLanding');
    await expectWriteFailure(writeRestoreMarker(state.files, MARKER_CONTENT), {
      step: 'rename',
      partialLeft: false,
      markerMayExist: true,
    });
    expect(state.calls.some((call) => call.startsWith('remove'))).toBe(false);
    expect(bytesAt(state, MARKER)).toEqual(encodeRestoreMarker(MARKER_CONTENT));
  });

  it('reports the marker as possible when it cannot tell after a failed rename', async () => {
    const state = disk();
    state.failures.add('rename');
    state.afterClose = () => state.lstatFails.add(MARKER);
    await expectWriteFailure(writeRestoreMarker(state.files, MARKER_CONTENT), {
      step: 'rename',
      partialLeft: false,
      markerMayExist: true,
    });
  });
});

describe('readRestoreMarker', () => {
  it('reports a missing marker', async () => {
    const state = disk();
    await expect(readRestoreMarker(state.files)).resolves.toEqual({ status: 'missing' });
    expect(state.calls).toEqual([]);
  });

  it('classifies what the file holds', async () => {
    const state = disk();
    state.tree.set(MARKER, { type: 'file', bytes: json({ marker_version: 3 }) });
    await expect(readRestoreMarker(state.files)).resolves.toEqual({
      status: 'unknown-version',
      markerVersion: 3,
    });
    state.tree.set(MARKER, { type: 'file', bytes: ascii('{"marker_version":1,"crea') });
    await expect(readRestoreMarker(state.files)).resolves.toEqual({
      status: 'unreadable',
      reason: 'syntax',
    });
    state.tree.set(MARKER, { type: 'file', bytes: new Uint8Array(0) });
    await expect(readRestoreMarker(state.files)).resolves.toEqual({
      status: 'unreadable',
      reason: 'empty',
    });
  });

  it('reads the marker of a rollback by its name, and only that one', async () => {
    const state = disk();
    state.tree.set(ROLLBACK, { type: 'file', bytes: json({ marker_version: 3 }) });

    await expect(readRestoreMarker(state.files)).resolves.toEqual({ status: 'missing' });
    await expect(readRestoreMarker(state.files, 'restore-rollback.json')).resolves.toEqual({
      status: 'unknown-version',
      markerVersion: 3,
    });
  });

  it('finds a file above the byte cap unreadable without opening it', async () => {
    const state = disk();
    state.tree.set(MARKER, { type: 'file', bytes: new Uint8Array(RESTORE_MARKER_MAX_BYTES + 1) });
    await expect(readRestoreMarker(state.files)).resolves.toEqual({
      status: 'unreadable',
      reason: 'too-large',
    });
    expect(state.calls).toEqual([]);
  });

  it('finds a file that grew above the byte cap unreadable without reading it', async () => {
    const state = disk();
    state.tree.set(MARKER, { type: 'file', bytes: encodeRestoreMarker(MARKER_CONTENT) });
    state.handleSize = RESTORE_MARKER_MAX_BYTES + 1;
    state.failures.add('readBytes');
    await expect(readRestoreMarker(state.files)).resolves.toEqual({
      status: 'unreadable',
      reason: 'too-large',
    });
    expect(state.closedHandles).toEqual([MARKER]);
  });

  it.each<[string, Entry]>([
    ['a link', { type: 'symlink', target: ELSEWHERE }],
    ['a folder', { type: 'directory' }],
  ])('never follows or opens %s at the marker name', async (_case, entry) => {
    const state = disk();
    state.tree.set(MARKER, entry);
    const error = await rejectionOf(readRestoreMarker(state.files));
    expect(error).toBeInstanceOf(RestoreMarkerReadError);
    expect(error).toMatchObject({ code: 'restoreMarkerReadFailed', step: 'check' });
    expect((error as Error).cause).toMatchObject({ reason: 'not-a-file' });
    expect(state.calls).toEqual([]);
  });

  it('never opens a marker that resolves elsewhere', async () => {
    const state = disk();
    state.tree.set(MARKER, { type: 'file', bytes: json(markerJson()) });
    state.redirects.set(MARKER, ELSEWHERE);
    const error = await rejectionOf(readRestoreMarker(state.files));
    expect(error).toMatchObject({ step: 'check' });
    expect((error as Error).cause).toMatchObject({ reason: 'redirected' });
    expect(state.calls).toEqual([]);
  });

  it('fails in check when lstat fails', async () => {
    const state = disk();
    state.lstatFails.add(MARKER);
    await expect(readRestoreMarker(state.files)).rejects.toMatchObject({ step: 'check' });
  });

  it.each<[string, Failure[]]>([
    ['opening', ['openForReading']],
    ['reading', ['readBytes']],
    ['reading and then closing', ['readBytes', 'readClose']],
    ['closing after the read', ['readClose']],
  ])('fails in read when %s fails, and names no path', async (_case, failures) => {
    const state = disk();
    state.tree.set(MARKER, { type: 'file', bytes: json(markerJson()) });
    for (const failure of failures) state.failures.add(failure);
    const error = await rejectionOf(readRestoreMarker(state.files));
    expect(error).toBeInstanceOf(RestoreMarkerReadError);
    expect(error).toMatchObject({ step: 'read' });
    expect((error as Error).message).not.toContain('/');
    expect(JSON.stringify(error)).not.toContain('/');
    expect((error as Error).cause).toBeInstanceOf(Error);
    expect(((error as Error).cause as Error).message).toContain(failures[0]);
  });

  it('closes the handle after a failed read', async () => {
    const state = disk();
    state.tree.set(MARKER, { type: 'file', bytes: json(markerJson()) });
    state.failures.add('readBytes');
    await expect(readRestoreMarker(state.files)).rejects.toBeInstanceOf(RestoreMarkerReadError);
    expect(state.closedHandles).toEqual([MARKER]);
  });

  it('fails in read when the file is shorter than its size', async () => {
    const state = disk();
    state.tree.set(MARKER, { type: 'file', bytes: json(markerJson()) });
    state.handleSize = 10_000;
    await expect(readRestoreMarker(state.files)).rejects.toMatchObject({ step: 'read' });
  });

  it('fails in read when the handle has no size', async () => {
    const state = disk();
    state.tree.set(MARKER, { type: 'file', bytes: json(markerJson()) });
    state.handleSize = null;
    await expect(readRestoreMarker(state.files)).rejects.toMatchObject({ step: 'read' });
  });
});
