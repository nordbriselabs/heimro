/** Guard 2 of ADR-0060 §9. Every file here is synthetic bytes, never a real document. */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

import type { ReadableFile } from '../../../services/backup/backup-archive';
import { createNobleSha256 } from '../../../services/backup/sha256';
import {
  MAX_PDF_BYTES,
  verifyPickedPdf,
  type PdfCheckDeps,
  type PickedCopy,
} from '../../../services/documents/verified-pdf';
import { createFakeFileStat, type FakeFileStat } from '../../../test-support/fake-file-stat';

const CACHE = '/private/cache';
const FOLDER = `${CACHE}/DocumentPicker`;
const UUID = '0b9c2f1e-5a7d-4c3b-8e21-9f0a1b2c3d4e';
const COPY = `${FOLDER}/${UUID}.pdf`;
const VALID = '%PDF-1.7\nsynthetic\n%%EOF\n';

const ascii = (text: string): Uint8Array => Uint8Array.from(text, (char) => char.charCodeAt(0));

function sha256Of(bytes: Uint8Array): string {
  const hash = createNobleSha256();
  hash.update(bytes);
  return hash.digestHex();
}

/** What a test changes about the opened file; by default it holds the bytes the test gave. */
interface HandleOptions {
  /** The size at the n-th look, for a file that changes while it is read. */
  readonly sizeAt?: (look: number) => number | null;
  readonly read?: (offset: number, length: number) => Uint8Array;
  readonly close?: () => void;
}

interface Device {
  readonly fileStat: FakeFileStat;
  readonly deps: PdfCheckDeps;
  readonly opened: string[];
  readonly reads: { readonly offset: number; readonly length: number }[];
  closed: number;
}

function deviceWith(bytes: Uint8Array, options: HandleOptions = {}): Device {
  const fileStat = createFakeFileStat();
  fileStat.addDirectory(FOLDER);
  let looks = 0;
  const openForReading = (path: string): ReadableFile => {
    device.opened.push(path);
    const handle: ReadableFile = {
      offset: 0,
      get size() {
        looks += 1;
        return options.sizeAt === undefined ? bytes.length : options.sizeAt(looks);
      },
      readBytes: async (length) => {
        const offset = handle.offset ?? 0;
        device.reads.push({ offset, length });
        const chunk = options.read?.(offset, length) ?? bytes.slice(offset, offset + length);
        handle.offset = offset + chunk.length;
        return Uint8Array.from(chunk);
      },
      close: () => {
        device.closed += 1;
        options.close?.();
      },
    };
    return handle;
  };
  const device: Device = {
    fileStat,
    deps: { cacheDirectory: CACHE, fileStat, openForReading, createSha256: createNobleSha256 },
    opened: [],
    reads: [],
    closed: 0,
  };
  return device;
}

/** A device whose copy at `path` holds `text`. */
function deviceWithCopy(text: string, path = COPY, options: HandleOptions = {}): Device {
  const bytes = ascii(text);
  const device = deviceWith(bytes, options);
  device.fileStat.addFile(path, bytes.length);
  return device;
}

const failed = (kind: string) => ({ ok: false, failure: { kind } });

let logs: jest.Mock[];

beforeEach(() => {
  logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) => {
    const spy = jest.fn();
    jest.spyOn(console, method).mockImplementation(spy);
    return spy;
  });
});

afterEach(() => {
  const lines = logs.flatMap((spy) => spy.mock.calls);
  jest.restoreAllMocks();
  expect(lines).toEqual([]);
});

describe('verifyPickedPdf: accepted', () => {
  it.each(['1.0', '1.4', '1.7', '2.0'])('takes a PDF of version %s', async (version) => {
    const text = `%PDF-${version}\nsynthetic\n%%EOF`;
    const device = deviceWithCopy(text);

    expect(await verifyPickedPdf(device.deps, { path: COPY })).toEqual({
      ok: true,
      pdf: { path: COPY, size: text.length, sha256: sha256Of(ascii(text)) },
    });
    expect(device.opened).toEqual([COPY]);
    expect(device.closed).toBe(1);
  });

  it.each([
    ['an upper-case UUID', `${UUID.toUpperCase()}.PDF`],
    ['no extension', UUID],
    ['another extension', `${UUID}.exe`],
    ['a space in the extension', `${UUID}.p df`],
    ['a second dot', `${UUID}.tar.gz`],
    ['a tilde', `${UUID}.pdf~`],
    ['characters a URI escapes', `${UUID}.%2F#?`],
    ['text right after the UUID', `${UUID}abc`],
  ])('takes a copy whose name has %s', async (_, name) => {
    const path = `${FOLDER}/${name}`;
    const { deps } = deviceWithCopy(VALID, path);
    expect(await verifyPickedPdf(deps, { path })).toMatchObject({ ok: true, pdf: { path } });
  });

  it('takes a copy named through a link in front of the cache folder', async () => {
    const { deps, fileStat } = deviceWithCopy(VALID);
    fileStat.addSymlink('/cache', CACHE);
    const path = `/cache/DocumentPicker/${UUID}.pdf`;
    const result = await verifyPickedPdf({ ...deps, cacheDirectory: '/cache' }, { path });
    expect(result).toMatchObject({ ok: true, pdf: { path } });
  });

  it('reads on after short reads', async () => {
    const bytes = ascii(VALID);
    const { deps } = deviceWithCopy(VALID, COPY, {
      read: (offset, length) => bytes.slice(offset, offset + Math.min(length, 3)),
    });
    expect(await verifyPickedPdf(deps, { path: COPY })).toMatchObject({
      ok: true,
      pdf: { size: bytes.length, sha256: sha256Of(bytes) },
    });
  });

  it('takes a file of exactly the limit and never reads more than a chunk at once', async () => {
    const head = ascii('%PDF-1.7');
    const end = ascii('%%EOF');
    const device = deviceWith(new Uint8Array(0), {
      sizeAt: () => MAX_PDF_BYTES,
      read: (offset, length) => {
        const chunk = new Uint8Array(length);
        if (offset === 0) chunk.set(head);
        if (offset + length === MAX_PDF_BYTES) chunk.set(end, length - end.length);
        return chunk;
      },
    });
    device.fileStat.addFile(COPY, MAX_PDF_BYTES);
    let hashed = 0;
    const createSha256 = () => ({
      update: (chunk: Uint8Array) => {
        hashed += chunk.length;
      },
      digestHex: () => 'digest',
    });

    expect(await verifyPickedPdf({ ...device.deps, createSha256 }, { path: COPY })).toEqual({
      ok: true,
      pdf: { path: COPY, size: 52_428_800, sha256: 'digest' },
    });
    expect(hashed).toBe(52_428_800);
    expect(Math.max(...device.reads.map(({ length }) => length))).toBeLessThanOrEqual(1024 * 1024);
  });
});

describe('verifyPickedPdf: refused by the bytes', () => {
  it.each([
    ['a byte before the header', ` ${VALID}`, 'not-a-pdf'],
    ['a wrong version', VALID.replace('1.7', '3.0'), 'not-a-pdf'],
    ['fewer bytes than a header', '%PDF-', 'not-a-pdf'],
    ['a single byte', '%', 'not-a-pdf'],
    ['no end marker', '%PDF-1.7\nsynthetic', 'incomplete'],
    ['only a header', '%PDF-1.7', 'incomplete'],
    ['an end marker before the last 1024 bytes', `${VALID}${'x'.repeat(1024)}`, 'incomplete'],
  ])('refuses %s', async (_, text, kind) => {
    const device = deviceWithCopy(text);
    expect(await verifyPickedPdf(device.deps, { path: COPY })).toEqual(failed(kind));
    expect(device.closed).toBe(1);
  });

  it('refuses 0 bytes without opening the file', async () => {
    const device = deviceWithCopy('');
    expect(await verifyPickedPdf(device.deps, { path: COPY })).toEqual(failed('empty'));
    expect(device.opened).toEqual([]);
  });

  it('refuses one byte over the limit without opening the file', async () => {
    const device = deviceWith(new Uint8Array(0));
    device.fileStat.addFile(COPY, MAX_PDF_BYTES + 1);
    expect(await verifyPickedPdf(device.deps, { path: COPY })).toEqual({
      ok: false,
      failure: { kind: 'too-large', maxBytes: 52_428_800 },
    });
    expect(device.opened).toEqual([]);
  });
});

describe('verifyPickedPdf: refused by where the file is', () => {
  it.each([
    ['a file in a subfolder', `${FOLDER}/sub/${UUID}.pdf`],
    ['a file in a subfolder named by a UUID', `${FOLDER}/${UUID}/${UUID}.pdf`],
    ['a file next to the folder', `${CACHE}/${UUID}.pdf`],
    ['a folder whose name only starts the same', `${FOLDER}2/${UUID}.pdf`],
    ['a stored file', `/private/documents/data/files/document/${UUID}.pdf`],
    ['a name without a UUID', `${FOLDER}/contract.pdf`],
    ['a UUID that is not in front', `${FOLDER}/x${UUID}.pdf`],
    ['a UUID without hyphens', `${FOLDER}/${UUID.split('-').join('')}.pdf`],
  ])('refuses %s', async (_, path) => {
    const device = deviceWithCopy(VALID, path);
    expect(await verifyPickedPdf(device.deps, { path })).toEqual(failed('not-a-pdf'));
    expect(device.opened).toEqual([]);
  });

  it('refuses a link, also to a valid copy', async () => {
    const device = deviceWithCopy(VALID);
    const path = `${FOLDER}/${UUID.replace('0', '1')}.pdf`;
    device.fileStat.addSymlink(path, COPY);
    expect(await verifyPickedPdf(device.deps, { path })).toEqual(failed('not-a-pdf'));
    expect(device.opened).toEqual([]);
  });

  it('refuses a file behind a picker folder that is a link', async () => {
    const device = deviceWithCopy(VALID, `/elsewhere/${UUID}.pdf`);
    device.fileStat.remove(FOLDER);
    device.fileStat.addSymlink(FOLDER, '/elsewhere');
    expect(await verifyPickedPdf(device.deps, { path: COPY })).toEqual(failed('not-a-pdf'));
    expect(device.opened).toEqual([]);
  });

  it.each(['addDirectory', 'addOther'] as const)('refuses an entry of %s', async (add) => {
    const device = deviceWith(ascii(VALID));
    device.fileStat[add](COPY);
    expect(await verifyPickedPdf(device.deps, { path: COPY })).toEqual(failed('not-a-pdf'));
    expect(device.opened).toEqual([]);
  });
});

describe('verifyPickedPdf: read-failed', () => {
  const secret = new Error(`cannot read ${COPY}`);
  const fail = (): never => {
    throw secret;
  };

  it('answers for a copy that is gone', async () => {
    const { deps } = deviceWith(ascii(VALID));
    expect(await verifyPickedPdf(deps, { path: COPY })).toEqual(failed('read-failed'));
  });

  it.each([
    ['lstat', COPY],
    ['realpath', COPY],
    ['realpath', CACHE],
  ] as const)('answers for a failed %s of %s', async (operation, path) => {
    const { deps, fileStat } = deviceWithCopy(VALID);
    fileStat.failOn(operation, path, secret);
    expect(await verifyPickedPdf(deps, { path: COPY })).toEqual(failed('read-failed'));
  });

  it('answers for a file that cannot be opened', async () => {
    const { deps } = deviceWithCopy(VALID);
    const result = await verifyPickedPdf({ ...deps, openForReading: fail }, { path: COPY });
    expect(result).toEqual(failed('read-failed'));
  });

  const size = VALID.length;
  it.each<[string, HandleOptions]>([
    ['a failed read', { read: fail }],
    ['a failed close', { close: fail }],
    ['a failed read and close', { read: fail, close: fail }],
    ['a read that returns too much', { read: (_, length) => new Uint8Array(length + 1) }],
    ['a file that ends early', { read: () => new Uint8Array(0) }],
    ['a size that cannot be read', { sizeAt: () => null }],
    ['a size other than lstat reported', { sizeAt: () => size - 1 }],
    [
      'a size that changes after its end was checked',
      { sizeAt: (n) => (n === 1 ? size : size - 1) },
    ],
  ])('answers for %s and closes the file', async (_, options) => {
    const device = deviceWithCopy(VALID, COPY, options);
    expect(await verifyPickedPdf(device.deps, { path: COPY })).toEqual(failed('read-failed'));
    expect(device.closed).toBe(1);
  });
});

describe('verifyPickedPdf: untrusted fields of the file dialog', () => {
  it.each([
    ['a valid PDF', VALID, `${UUID}.secret-exe`, true],
    ['a text', 'synthetic text', `${UUID}.secret-pdf`, false],
    ['a cut-off PDF', '%PDF-1.7', `${UUID}.secret-pdf`, false],
  ])('never reads them for %s', async (_, text, name, ok) => {
    const path = `${FOLDER}/${name}`;
    const { deps } = deviceWithCopy(text, path);
    const read: string[] = [];
    const field = <T>(key: string, value: T) => ({
      enumerable: true,
      get: () => {
        read.push(key);
        return value;
      },
    });
    const picked: PickedCopy = Object.defineProperties(
      { path },
      {
        name: field('name', 'secret-name.pdf'),
        mimeType: field('mimeType', 'secret/type'),
        size: field('size', 987_654_321),
        lastModified: field('lastModified', 987_654_322),
      },
    );

    const result = await verifyPickedPdf(deps, picked);

    expect(read).toEqual([]);
    expect(result).toEqual(await verifyPickedPdf(deps, { path }));
    expect(result.ok).toBe(ok);
    if (!result.ok) expect(JSON.stringify(result)).not.toMatch(/secret|98765432/);
  });
});
