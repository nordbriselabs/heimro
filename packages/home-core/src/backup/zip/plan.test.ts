import { describe, expect, it } from 'vitest';
import {
  InvalidZipEntryError,
  planStoredZip,
  planZip,
  ZIP_FIELD_LIMITS,
  ZipArchiveTooLargeError,
  type StoredZipEntry,
} from './plan';
import { isZipEntryName } from './entry-name';

const CRC = 0x12345678;

/** Local header: 30 bytes plus the name; central header: 46 bytes plus the name. */
const LOCAL_FIXED = 30;
const CENTRAL_FIXED = 46;
const END = 22;
const ZIP64_END = 76;
const LOCAL_ZIP64_EXTRA = 20;

function entry(name: string, size: number, crc32 = CRC): StoredZipEntry {
  return { name, size, crc32 };
}

describe('planStoredZip', () => {
  it('lays the entries out back to back, followed by the central directory', () => {
    const plan = planStoredZip([entry('a.txt', 5), entry('dir/b', 0)]);

    expect(plan.entries.map((planned) => planned.localHeaderOffset)).toEqual([
      0,
      LOCAL_FIXED + 5 + 5,
    ]);
    expect(plan.centralDirectoryOffset).toBe(LOCAL_FIXED + 5 + 5 + LOCAL_FIXED + 5 + 0);
    expect(plan.centralDirectorySize).toBe(CENTRAL_FIXED + 5 + CENTRAL_FIXED + 5);
    expect(plan.archiveSize).toBe(plan.centralDirectoryOffset + plan.centralDirectorySize + END);
  });

  it('keeps every entry as given and needs no ZIP64 for a small archive', () => {
    const plan = planStoredZip([entry('a', 1, 0), entry('b', 2, 0xffffffff)]);

    expect(plan.entries).toEqual([
      {
        name: 'a',
        size: 1,
        crc32: 0,
        localHeaderOffset: 0,
        sizesNeedZip64: false,
        offsetNeedsZip64: false,
      },
      {
        name: 'b',
        size: 2,
        crc32: 0xffffffff,
        localHeaderOffset: LOCAL_FIXED + 1 + 1,
        sizesNeedZip64: false,
        offsetNeedsZip64: false,
      },
    ]);
    expect(plan.countNeedsZip64).toBe(false);
    expect(plan.centralDirectorySizeNeedsZip64).toBe(false);
    expect(plan.centralDirectoryOffsetNeedsZip64).toBe(false);
  });

  it('plans an empty archive as the end record alone', () => {
    const plan = planStoredZip([]);

    expect(plan.entries).toEqual([]);
    expect(plan.centralDirectoryOffset).toBe(0);
    expect(plan.centralDirectorySize).toBe(0);
    expect(plan.archiveSize).toBe(END);
  });

  it('gives an equal plan for equal entries', () => {
    const entries = [entry('manifest.json', 10), entry('database.sqlite', 4096)];

    expect(planStoredZip(entries)).toEqual(planStoredZip(entries.map((given) => ({ ...given }))));
  });

  it('uses the limits of the ZIP format: ZIP64 from a size of 0xFFFFFFFF on', () => {
    expect(ZIP_FIELD_LIMITS).toEqual({ field32: 0xffffffff, field16: 0xffff });

    const plan = planStoredZip([entry('fits', 0xfffffffe), entry('big', 0xffffffff)]);
    const [fits, big] = plan.entries;

    expect(fits?.sizesNeedZip64).toBe(false);
    expect(big?.sizesNeedZip64).toBe(true);
    // The second header starts beyond 0xFFFFFFFF, and so does the central directory.
    expect(big?.offsetNeedsZip64).toBe(true);
    expect(plan.centralDirectoryOffsetNeedsZip64).toBe(true);
    expect(plan.countNeedsZip64).toBe(false);
    expect(plan.archiveSize).toBe(
      plan.centralDirectoryOffset + plan.centralDirectorySize + ZIP64_END + END,
    );
  });
});

describe('planZip with lowered limits', () => {
  const limits = { field32: 100, field16: 3 };

  it('moves a size to ZIP64 from the limit on, not below it', () => {
    const plan = planZip([entry('a', 99), entry('b', 100)], { field32: 100, field16: 0xffff });
    const [below, at] = plan.entries;

    expect(below?.sizesNeedZip64).toBe(false);
    expect(at?.sizesNeedZip64).toBe(true);
    expect(plan.centralDirectoryOffset).toBe(
      LOCAL_FIXED + 1 + 99 + LOCAL_FIXED + 1 + LOCAL_ZIP64_EXTRA + 100,
    );
    // Central header of `b`: both sizes in the extra field (4 + 16 bytes); its offset 130 is
    // beyond the limit too (4 + 24 bytes in all).
    expect(plan.centralDirectorySize).toBe(CENTRAL_FIXED + 1 + CENTRAL_FIXED + 1 + 4 + 24);
  });

  it('moves an offset to ZIP64 from the limit on, not below it', () => {
    // `a` takes 30 + 1 + 69 = 100 bytes, so `b` starts exactly at the limit.
    const atLimit = planZip([entry('a', 69), entry('b', 0)], limits);
    const belowLimit = planZip([entry('a', 68), entry('b', 0)], limits);

    expect(atLimit.entries[1]?.offsetNeedsZip64).toBe(true);
    expect(belowLimit.entries[1]?.offsetNeedsZip64).toBe(false);
    expect(atLimit.entries[0]?.offsetNeedsZip64).toBe(false);
  });

  it('moves the entry count to ZIP64 from the limit on, not below it', () => {
    const wide = { field32: 0xffffffff, field16: 3 };

    expect(planZip([entry('a', 0), entry('b', 0)], wide).countNeedsZip64).toBe(false);
    const atLimit = planZip([entry('a', 0), entry('b', 0), entry('c', 0)], wide);
    expect(atLimit.countNeedsZip64).toBe(true);
    expect(atLimit.archiveSize).toBe(
      atLimit.centralDirectoryOffset + atLimit.centralDirectorySize + ZIP64_END + END,
    );
  });

  it('moves the central directory size and offset to ZIP64 on their own', () => {
    // Four entries of 31 bytes each: offset 124, central directory 4 × 47 = 188 bytes.
    const files = ['a', 'b', 'c', 'd'].map((name) => entry(name, 0));

    const bySize = planZip(files, { field32: 150, field16: 0xffff });
    expect(bySize.centralDirectorySizeNeedsZip64).toBe(true);
    expect(bySize.centralDirectoryOffsetNeedsZip64).toBe(false);

    const byOffset = planZip(files, { field32: 124, field16: 0xffff });
    expect(byOffset.centralDirectoryOffsetNeedsZip64).toBe(true);
  });

  it('moves everything to ZIP64 with limits of 0', () => {
    const plan = planZip([entry('a', 0)], { field32: 0, field16: 0 });

    expect(plan.entries[0]).toMatchObject({ sizesNeedZip64: true, offsetNeedsZip64: true });
    expect(plan.countNeedsZip64).toBe(true);
    expect(plan.centralDirectorySizeNeedsZip64).toBe(true);
    expect(plan.centralDirectoryOffsetNeedsZip64).toBe(true);
  });
});

describe('planStoredZip refuses invalid entries', () => {
  it.each([
    ['', 'empty'],
    ['/abs', 'absolute'],
    ['dir/', 'a directory entry'],
    ['a//b', 'an empty segment'],
    ['./a', 'a `.` segment'],
    ['a/../b', 'a `..` segment'],
    ['a\\b', 'a backslash'],
    ['a b', 'a space'],
    ['ä.txt', 'non-ASCII'],
    ['a\u0000', 'a control character'],
    ['x'.repeat(0x10000), 'too long'],
    ['...', 'a segment of dots'],
    ['.hidden', 'a segment starting with a dot'],
    ['a/-b', 'a segment starting with a hyphen'],
    ['_a', 'a segment starting with an underscore'],
    ['a:b', 'a colon'],
    ['a*b', 'an asterisk'],
    ['a~1', 'a tilde'],
    ['\u012e\u012e\u012f', 'non-ASCII whose low bytes spell `../`'],
  ])('refuses the name %j (%s)', (name) => {
    expect(() => planStoredZip([entry('ok', 0), entry(name, 0)])).toThrow(
      expect.objectContaining({ code: 'invalidZipEntry', reason: 'name', index: 1 }),
    );
  });

  it.each([-1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1])('refuses the size %s', (size) => {
    expect(() => planStoredZip([entry('a', size)])).toThrow(
      expect.objectContaining({ reason: 'size', index: 0 }),
    );
  });

  it.each([-1, 0.5, 0x1_0000_0000])('refuses the CRC-32 %s', (crc32) => {
    expect(() => planStoredZip([entry('a', 0, crc32)])).toThrow(
      expect.objectContaining({ reason: 'crc32', index: 0 }),
    );
  });

  it('refuses a name listed twice, at its second place', () => {
    const error = captureError(() =>
      planStoredZip([entry('secret-name.txt', 0), entry('b', 0), entry('secret-name.txt', 1)]),
    );

    expect(error).toBeInstanceOf(InvalidZipEntryError);
    expect(error).toMatchObject({ reason: 'duplicateName', index: 2 });
    expect(error?.message).not.toContain('secret-name');
  });

  it.each([
    [['photo/A.jpg', 'photo/a.jpg']],
    [['Photo/a.jpg', 'photo/a.jpg']],
    [['data/home.db', 'DATA/HOME.DB']],
  ])('refuses names that differ only in ASCII case: %j', (names) => {
    const error = captureError(() =>
      planStoredZip([entry('other', 0), ...names.map((name) => entry(name, 0))]),
    );

    expect(error).toBeInstanceOf(InvalidZipEntryError);
    expect(error).toMatchObject({ code: 'invalidZipEntry', reason: 'caseClash', index: 2 });
    expect(error?.message).not.toContain(names[1]);
  });

  it.each([
    [['a', 'a/b'], 'the file first'],
    [['a/b', 'a'], 'the folder first'],
    [['a/b/c', 'a/b'], 'an inner folder'],
    [['a/b', 'a/b/c/d'], 'a file as an inner folder'],
    [['Data', 'data/home.db'], 'the file first, in another case'],
    [['data/home.db', 'DATA'], 'the folder first, in another case'],
  ])('refuses a file and a folder of the same name: %j (%s)', (names) => {
    const error = captureError(() =>
      planStoredZip([entry('other', 0), ...names.map((name) => entry(name, 0))]),
    );

    expect(error).toBeInstanceOf(InvalidZipEntryError);
    expect(error).toMatchObject({ reason: 'fileFolderClash', index: 2 });
  });

  it('accepts names that share a folder or a prefix without a separator', () => {
    const plan = planStoredZip(
      ['a/b', 'a/c', 'a/b.d/e', 'ab', 'a-b/c', 'x/a'].map((name) => entry(name, 0)),
    );

    expect(plan.entries).toHaveLength(6);
  });

  it('refuses an archive beyond Number.MAX_SAFE_INTEGER bytes', () => {
    expect(() => planStoredZip([entry('a', Number.MAX_SAFE_INTEGER)])).toThrow(
      ZipArchiveTooLargeError,
    );
    expect(() => planStoredZip([entry('a', Number.MAX_SAFE_INTEGER - 200), entry('b', 0)])).toThrow(
      expect.objectContaining({ code: 'zipArchiveTooLarge' }),
    );
  });
});

describe('isZipEntryName', () => {
  it.each([
    'manifest.json',
    'database.sqlite',
    'files/photo/0194f3a2-7c1e-7abc-8def-0123456789ab.jpg',
    'data/home.db-wal',
    'data.previous/files/document/x.pdf',
    'Data/Home.DB',
    'a/b_c/d.e-f',
    '0',
    'x'.repeat(0xffff),
  ])('accepts %j', (name) => {
    expect(isZipEntryName(name)).toBe(true);
  });
});

function captureError(run: () => unknown): Error | undefined {
  try {
    run();
  } catch (error) {
    if (error instanceof Error) return error;
    throw error;
  }
  return undefined;
}
