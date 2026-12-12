import { describe, expect, it } from 'vitest';
import { buildStoredZip, textBytes } from '../../testing/stored-zip';
import { planStoredZip, planZip, type PlannedZipEntry } from './plan';
import {
  centralHeaderLength,
  InvalidZipRecordError,
  localHeaderLength,
  RecordWriter,
  storedZipCentralHeader,
  storedZipEndRecords,
  storedZipLocalHeader,
} from './records';

const CRC = 0xcbf43926;

/** Reads little-endian fields of a record at their APPNOTE offsets. */
function fields(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    u16: (offset: number) => view.getUint16(offset, true),
    u32: (offset: number) => view.getUint32(offset, true),
    u64: (offset: number) => Number(view.getBigUint64(offset, true)),
    ascii: (offset: number, length: number) =>
      String.fromCharCode(...bytes.subarray(offset, offset + length)),
  };
}

function planned(overrides: Partial<PlannedZipEntry> = {}): PlannedZipEntry {
  return {
    name: 'files/photo/a.jpg',
    size: 1234,
    crc32: CRC,
    localHeaderOffset: 5678,
    sizesNeedZip64: false,
    offsetNeedsZip64: false,
    ...overrides,
  };
}

describe('storedZipLocalHeader', () => {
  it('writes a stored entry with fixed fields, its size and CRC-32 and no extra field', () => {
    const entry = planned();
    const header = storedZipLocalHeader(entry);
    const read = fields(header);

    expect(header.length).toBe(30 + entry.name.length);
    expect(header.length).toBe(localHeaderLength(entry));
    expect(read.u32(0)).toBe(0x04034b50);
    expect(read.u16(4)).toBe(10); // version needed
    expect(read.u16(6)).toBe(0); // flags: no data descriptor, no UTF-8 flag
    expect(read.u16(8)).toBe(0); // method: stored
    expect(read.u16(10)).toBe(0); // DOS time
    expect(read.u16(12)).toBe(0x0021); // DOS date 1980-01-01
    expect(read.u32(14)).toBe(CRC);
    expect(read.u32(18)).toBe(1234); // compressed size
    expect(read.u32(22)).toBe(1234); // uncompressed size
    expect(read.u16(26)).toBe(entry.name.length);
    expect(read.u16(28)).toBe(0); // extra field length
    expect(read.ascii(30, entry.name.length)).toBe(entry.name);
  });

  it('writes both sizes into a ZIP64 extra field when they need it', () => {
    const size = 5_000_000_000;
    const entry = planned({ size, sizesNeedZip64: true });
    const header = storedZipLocalHeader(entry);
    const read = fields(header);
    const extra = 30 + entry.name.length;

    expect(header.length).toBe(extra + 20);
    expect(read.u16(4)).toBe(45);
    expect(read.u32(18)).toBe(0xffffffff);
    expect(read.u32(22)).toBe(0xffffffff);
    expect(read.u16(28)).toBe(20);
    expect(read.u16(extra)).toBe(0x0001);
    expect(read.u16(extra + 2)).toBe(16);
    expect(read.u64(extra + 4)).toBe(size); // uncompressed
    expect(read.u64(extra + 12)).toBe(size); // compressed
  });

  it('marks an entry whose offset alone needs ZIP64 with version 45, without an extra field', () => {
    const header = storedZipLocalHeader(planned({ offsetNeedsZip64: true }));
    const read = fields(header);

    expect(read.u16(4)).toBe(45);
    expect(read.u16(28)).toBe(0);
    expect(read.u32(18)).toBe(1234);
  });
});

describe('storedZipCentralHeader', () => {
  it('writes the entry with fixed fields, attributes 0 and no extra field or comment', () => {
    const entry = planned();
    const header = storedZipCentralHeader(entry);
    const read = fields(header);

    expect(header.length).toBe(46 + entry.name.length);
    expect(header.length).toBe(centralHeaderLength(entry));
    expect(read.u32(0)).toBe(0x02014b50);
    expect(read.u16(4)).toBe(0); // version made by
    expect(read.u16(6)).toBe(10); // version needed
    expect(read.u16(8)).toBe(0); // flags
    expect(read.u16(10)).toBe(0); // method
    expect(read.u16(12)).toBe(0); // DOS time
    expect(read.u16(14)).toBe(0x0021); // DOS date
    expect(read.u32(16)).toBe(CRC);
    expect(read.u32(20)).toBe(1234);
    expect(read.u32(24)).toBe(1234);
    expect(read.u16(28)).toBe(entry.name.length);
    expect(read.u16(30)).toBe(0); // extra field length
    expect(read.u16(32)).toBe(0); // comment length
    expect(read.u16(34)).toBe(0); // disk number start
    expect(read.u16(36)).toBe(0); // internal attributes
    expect(read.u32(38)).toBe(0); // external attributes
    expect(read.u32(42)).toBe(5678); // local header offset
    expect(read.ascii(46, entry.name.length)).toBe(entry.name);
  });

  it.each([
    { sizesNeedZip64: true, offsetNeedsZip64: false, values: ['size', 'size'] },
    { sizesNeedZip64: false, offsetNeedsZip64: true, values: ['offset'] },
    { sizesNeedZip64: true, offsetNeedsZip64: true, values: ['size', 'size', 'offset'] },
  ])(
    'writes only the values that need ZIP64 into the extra field: $values',
    ({ sizesNeedZip64, offsetNeedsZip64, values }) => {
      // A value beyond 32 bits only where its field goes to ZIP64; else it fits its field.
      const size = sizesNeedZip64 ? 6_000_000_000 : 1234;
      const localHeaderOffset = offsetNeedsZip64 ? 7_000_000_000 : 5678;
      const entry = planned({ size, localHeaderOffset, sizesNeedZip64, offsetNeedsZip64 });
      const header = storedZipCentralHeader(entry);
      const read = fields(header);
      const extra = 46 + entry.name.length;

      expect(header.length).toBe(extra + 4 + 8 * values.length);
      expect(header.length).toBe(centralHeaderLength(entry));
      expect(read.u16(6)).toBe(45);
      expect(read.u32(20)).toBe(sizesNeedZip64 ? 0xffffffff : size);
      expect(read.u32(42)).toBe(offsetNeedsZip64 ? 0xffffffff : localHeaderOffset);
      expect(read.u16(30)).toBe(4 + 8 * values.length);
      expect(read.u16(extra)).toBe(0x0001);
      expect(read.u16(extra + 2)).toBe(8 * values.length);
      values.forEach((value, index) => {
        expect(read.u64(extra + 4 + 8 * index)).toBe(value === 'size' ? size : localHeaderOffset);
      });
    },
  );
});

describe('storedZipEndRecords', () => {
  it('writes only the end record when nothing needs ZIP64', () => {
    const plan = planStoredZip([
      { name: 'a', size: 3, crc32: 0 },
      { name: 'b', size: 4, crc32: 0 },
    ]);
    const end = storedZipEndRecords(plan);
    const read = fields(end);

    expect(end.length).toBe(22);
    expect(read.u32(0)).toBe(0x06054b50);
    expect(read.u16(4)).toBe(0); // this disk
    expect(read.u16(6)).toBe(0); // disk with the central directory
    expect(read.u16(8)).toBe(2);
    expect(read.u16(10)).toBe(2);
    expect(read.u32(12)).toBe(plan.centralDirectorySize);
    expect(read.u32(16)).toBe(plan.centralDirectoryOffset);
    expect(read.u16(20)).toBe(0); // comment length
  });

  it('writes the ZIP64 end record and locator before the end record when ZIP64 is needed', () => {
    const plan = planZip(
      [
        { name: 'a', size: 3, crc32: 0 },
        { name: 'b', size: 4, crc32: 0 },
      ],
      { field32: 0, field16: 0 },
    );
    const end = storedZipEndRecords(plan);
    const read = fields(end);

    expect(end.length).toBe(56 + 20 + 22);
    expect(read.u32(0)).toBe(0x06064b50);
    expect(read.u64(4)).toBe(44); // size of the rest of the record
    expect(read.u16(12)).toBe(0); // version made by
    expect(read.u16(14)).toBe(45); // version needed
    expect(read.u32(16)).toBe(0);
    expect(read.u32(20)).toBe(0);
    expect(read.u64(24)).toBe(2);
    expect(read.u64(32)).toBe(2);
    expect(read.u64(40)).toBe(plan.centralDirectorySize);
    expect(read.u64(48)).toBe(plan.centralDirectoryOffset);

    expect(read.u32(56)).toBe(0x07064b50);
    expect(read.u32(60)).toBe(0); // disk with the ZIP64 end record
    expect(read.u64(64)).toBe(plan.centralDirectoryOffset + plan.centralDirectorySize);
    expect(read.u32(72)).toBe(1); // disks in total

    expect(read.u32(76)).toBe(0x06054b50);
    expect(read.u16(84)).toBe(0xffff);
    expect(read.u16(86)).toBe(0xffff);
    expect(read.u32(88)).toBe(0xffffffff);
    expect(read.u32(92)).toBe(0xffffffff);
    expect(end.length + plan.centralDirectoryOffset + plan.centralDirectorySize).toBe(
      plan.archiveSize,
    );
  });

  it('marks only the end record fields that are too small', () => {
    // The count needs ZIP64, the central directory's size and offset do not.
    const plan = planZip(
      [
        { name: 'a', size: 3, crc32: 0 },
        { name: 'b', size: 4, crc32: 0 },
      ],
      { field32: 0xffffffff, field16: 2 },
    );
    const read = fields(storedZipEndRecords(plan));

    expect(read.u32(0)).toBe(0x06064b50);
    expect(read.u16(84)).toBe(0xffff);
    expect(read.u32(88)).toBe(plan.centralDirectorySize);
    expect(read.u32(92)).toBe(plan.centralDirectoryOffset);
  });
});

describe('the record functions refuse values that do not fit', () => {
  const headers = [
    ['storedZipLocalHeader', storedZipLocalHeader],
    ['storedZipCentralHeader', storedZipCentralHeader],
  ] as const;

  /** "ĮĮį": the low bytes of its code units spell `../`, so a byte cast would write that. */
  const TRUNCATES_TO_PARENT = '\u012e\u012e\u012f';

  it.each(headers)('%s refuses a hand-built entry with a non-ASCII name', (_, header) => {
    const error = captureError(() => header(planned({ name: `${TRUNCATES_TO_PARENT}secret` })));

    expect(error).toBeInstanceOf(InvalidZipRecordError);
    expect(error).toMatchObject({ code: 'invalidZipRecord', reason: 'name' });
    expect(error?.message).not.toContain('secret');
  });

  it.each(headers)('%s refuses a name the planner refuses', (_, header) => {
    expect(() => header(planned({ name: 'a/../b' }))).toThrow(
      expect.objectContaining({ reason: 'name' }),
    );
  });

  it.each(headers)('%s refuses a size beyond 32 bits without ZIP64', (_, header) => {
    expect(() => header(planned({ size: 5e9, sizesNeedZip64: false }))).toThrow(
      expect.objectContaining({ code: 'invalidZipRecord', reason: 'uint32' }),
    );
  });

  it.each(headers)('%s refuses a CRC-32 out of range', (_, header) => {
    expect(() => header(planned({ crc32: 0x1_0000_0000 }))).toThrow(
      expect.objectContaining({ reason: 'uint32' }),
    );
    expect(() => header(planned({ crc32: -1 }))).toThrow(
      expect.objectContaining({ reason: 'uint32' }),
    );
  });

  it.each(headers)('%s refuses a ZIP64 size that is no safe integer', (_, header) => {
    expect(() => header(planned({ size: 2 ** 53, sizesNeedZip64: true }))).toThrow(
      expect.objectContaining({ reason: 'uint64' }),
    );
  });

  it('refuses a local header offset beyond 32 bits without ZIP64, and a negative one with it', () => {
    expect(() => storedZipCentralHeader(planned({ localHeaderOffset: 2 ** 32 }))).toThrow(
      expect.objectContaining({ reason: 'uint32' }),
    );
    expect(() =>
      storedZipCentralHeader(planned({ localHeaderOffset: -1, offsetNeedsZip64: true })),
    ).toThrow(expect.objectContaining({ reason: 'uint64' }));
  });

  it('refuses end records whose count does not fit 16 bits without ZIP64', () => {
    const plan = planStoredZip([{ name: 'a', size: 0, crc32: 0 }]);
    const entries = Array.from({ length: 0x10000 }, () => plan.entries[0]);

    expect(() =>
      storedZipEndRecords({ ...plan, entries: entries.filter((entry) => entry !== undefined) }),
    ).toThrow(expect.objectContaining({ reason: 'uint16' }));
  });
});

describe('RecordWriter', () => {
  it.each([
    ['uint16', -1],
    ['uint16', 0x10000],
    ['uint16', 1.5],
    ['uint32', -1],
    ['uint32', 0x1_0000_0000],
    ['uint32', Number.NaN],
    ['uint64', -1],
    ['uint64', 0.5],
    ['uint64', Number.MAX_SAFE_INTEGER + 1],
  ] as const)('%s refuses %s', (field, value) => {
    const writer = new RecordWriter(8);

    expect(() => writer[field](value)).toThrow(
      expect.objectContaining({ code: 'invalidZipRecord', reason: field }),
    );
  });

  it('writes the largest value of each field', () => {
    const writer = new RecordWriter(14);
    writer.uint16(0xffff);
    writer.uint32(0xffffffff);
    writer.uint64(Number.MAX_SAFE_INTEGER);
    const read = fields(writer.done());

    expect(read.u16(0)).toBe(0xffff);
    expect(read.u32(2)).toBe(0xffffffff);
    expect(read.u64(6)).toBe(Number.MAX_SAFE_INTEGER);
  });

  it.each([
    ['a non-ASCII character', '\u012e'],
    ['a control character', 'a\u0000'],
    ['DEL', '\u007f'],
  ])('ascii refuses %s', (_, text) => {
    expect(() => new RecordWriter(4).ascii(text)).toThrow(
      expect.objectContaining({ code: 'invalidZipRecord', reason: 'ascii' }),
    );
  });

  it('ascii writes printable ASCII one byte per character', () => {
    const writer = new RecordWriter(3);
    writer.ascii(' a~');

    expect([...writer.done()]).toEqual([0x20, 0x61, 0x7e]);
  });
});

describe('a whole archive', () => {
  const files = [
    { name: 'manifest.json', data: textBytes('{"format":"x"}') },
    { name: 'database.sqlite', data: textBytes('SQLite format 3\u0000') },
    { name: 'files/photo/a.jpg', data: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]) },
  ];

  it('has exactly the planned size', () => {
    const { plan, bytes } = buildStoredZip(files);

    expect(bytes.length).toBe(plan.archiveSize);
  });

  it('is identical byte for byte for equal input', () => {
    const first = buildStoredZip(files).bytes;
    const second = buildStoredZip(files.map(({ name, data }) => ({ name, data: data.slice() })));

    expect(Buffer.from(second.bytes).equals(Buffer.from(first))).toBe(true);
  });

  it('holds each entry data right after its local header', () => {
    const { plan, bytes } = buildStoredZip(files);

    plan.entries.forEach((entry, index) => {
      const start = entry.localHeaderOffset + localHeaderLength(entry);
      expect(bytes.subarray(start, start + entry.size)).toEqual(files[index]?.data);
    });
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
