import { beforeEach, describe, expect, it } from '@jest/globals';

import { EntryTypeRefusedError, PathRedirectedError } from '../../../services/backup/entry-errors';
import { HeaderCutShortError, readRestoreNumber } from '../../../services/backup/restore-number';
import { craftDatabase, HEADER_OFFSETS } from '../../../test-support/crafted-backup';
import { createFakeFileStat, type FakeFileStat } from '../../../test-support/fake-file-stat';

const DOCUMENT = '/doc';
const DATA = `${DOCUMENT}/data`;
const DATABASE = `${DATA}/home.db`;
const CREATED_AT = 1_798_761_600_000;

/** A database header with `number` split over its two fields (ADR-0055 §1). */
const headerWith = (number: number): Uint8Array =>
  craftDatabase(100, {
    [HEADER_OFFSETS.applicationId]: Math.floor(number / 2 ** 32),
    [HEADER_OFFSETS.userVersion]: number % 2 ** 32,
  });

let stat: FakeFileStat;
let readPaths: string[];

/** Reads `data/` of a device whose `home.db` starts with `header`; an error makes the read fail. */
const read = (header: Uint8Array | Error) =>
  readRestoreNumber(
    {
      documentDirectory: DOCUMENT,
      fileStat: stat,
      readHeader: async (path) => {
        readPaths.push(path);
        if (header instanceof Error) throw header;
        return header;
      },
    },
    DATA,
  );

beforeEach(() => {
  stat = createFakeFileStat();
  stat.addFile(DATABASE, 4096);
  readPaths = [];
});

describe('readRestoreNumber', () => {
  it('reads the number from the file it confirmed', async () => {
    expect(await read(headerWith(CREATED_AT))).toEqual({ status: 'number', number: CREATED_AT });
    expect(readPaths).toEqual([DATABASE]);
    expect(stat.calls).toContain(`realpath ${DATABASE}`);
  });

  it.each([
    ['both fields 0', craftDatabase(100)],
    ['a value above 8.64e15', headerWith(8.64e15 + 1)],
    ['another header', new Uint8Array(100)],
  ])('finds no number for %s', async (_label, header) => {
    expect(await read(header)).toEqual({ status: 'none' });
  });

  it('finds no number in a file that is shorter than a header', async () => {
    stat.addFile(DATABASE, 40);

    expect(await read(headerWith(CREATED_AT).slice(0, 40))).toEqual({ status: 'none' });
  });

  it('finds no number, and reads nothing, without a home.db', async () => {
    stat.remove(DATABASE);

    expect(await read(new Error('must not be read'))).toEqual({ status: 'none' });
    expect(readPaths).toEqual([]);
  });

  it('says that the read failed', async () => {
    const error = new Error('EIO');

    expect(await read(error)).toEqual({ status: 'failed', error });
  });

  it('counts fewer bytes than the file has as a failed read, not as no number', async () => {
    expect(await read(headerWith(CREATED_AT).slice(0, 60))).toEqual({
      status: 'failed',
      error: expect.any(HeaderCutShortError),
    });
  });

  it.each([
    ['a folder', () => stat.addDirectory(DATABASE), EntryTypeRefusedError],
    ['a link', () => stat.addSymlink(DATABASE, `${DOCUMENT}/other.db`), EntryTypeRefusedError],
    [
      'reached through a linked folder',
      () => {
        stat.remove(DATA);
        stat.addFile(`${DOCUMENT}/elsewhere/home.db`, 4096);
        stat.addSymlink(DATA, `${DOCUMENT}/elsewhere`);
      },
      PathRedirectedError,
    ],
  ])('reads nothing and fails when home.db is %s', async (_label, change, error) => {
    change();

    expect(await read(headerWith(CREATED_AT))).toEqual({
      status: 'failed',
      error: expect.any(error),
    });
    expect(readPaths).toEqual([]);
  });

  it('fails when the file facts cannot be read', async () => {
    const error = new Error('EACCES');
    stat.failOn('lstat', DATABASE, error);

    expect(await read(headerWith(CREATED_AT))).toEqual({ status: 'failed', error });
  });
});
