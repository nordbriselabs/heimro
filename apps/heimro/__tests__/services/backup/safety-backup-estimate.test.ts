import { describe, expect, it } from '@jest/globals';

import { EntryTypeRefusedError, PathRedirectedError } from '../../../services/backup/entry-errors';
import {
  estimateSafetyBackup,
  type SafetyBackupEstimate,
} from '../../../services/backup/safety-backup-estimate';
import { restoreBytesNeeded } from '../../../services/backup/restore-staging';
import type { GapTolerantFiles } from '../../../services/backup/support-data-gaps';
import { createFakeFileStat, type FakeFileStat } from '../../../test-support/fake-file-stat';

// Synthetic data only: sizes, no content. The walk itself (path rule, links, depth) is
// `findSourcesIn`, tested through `support-data.test.ts`; these tests cover what the estimate takes
// from it, how it adds up (ADR-0012 §7) and what it leaves out (ADR-0030, addendum).

const DOCUMENT = '/doc';
const DATA = `${DOCUMENT}/data`;
const PHOTO = `${DATA}/files/photo/0194f3a2-7c1e-7abc-8def-0123456789ab.jpg`;
const INVOICE = `${DATA}/files/invoice/0194f3a2-7c1e-7abc-8def-0123456789ac.pdf`;

/** The fake file facts plus the listings over the entries the test added. */
interface FakeDataFiles extends GapTolerantFiles {
  readonly fileStat: FakeFileStat;
  /** Folders the native `list` fails for, as it does for one with an entry it cannot type. */
  readonly unlistable: Set<string>;
  addFile(path: string, size: number): void;
  addDirectory(path: string): void;
  addSymlink(path: string, target: string): void;
}

const parentOf = (path: string): string => path.slice(0, path.lastIndexOf('/')) || '/';
const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

function fakeDataFiles(): FakeDataFiles {
  const fileStat = createFakeFileStat();
  const paths = new Set<string>();
  const unlistable = new Set<string>();
  const remember = (path: string): void => {
    for (let current = path; current !== '/'; current = parentOf(current)) paths.add(current);
  };
  const namesIn = (path: string): string[] =>
    [...paths].filter((entry) => parentOf(entry) === path).map(nameOf);
  return {
    fileStat,
    unlistable,
    list: (path) => {
      if (unlistable.has(path)) throw new Error('fake: EIO');
      return namesIn(path);
    },
    listPossiblyIncomplete: namesIn,
    addFile: (path, size) => {
      fileStat.addFile(path, size);
      remember(path);
    },
    addDirectory: (path) => {
      fileStat.addDirectory(path);
      remember(path);
    },
    addSymlink: (path, target) => {
      fileStat.addSymlink(path, target);
      remember(path);
    },
  };
}

/** `home.db` with 1,000 bytes, its WAL with 200, a photo with 10 and an invoice with 3. */
function filledData(): FakeDataFiles {
  const files = fakeDataFiles();
  files.addFile(`${DATA}/home.db`, 1_000);
  files.addFile(`${DATA}/home.db-wal`, 200);
  files.addFile(PHOTO, 10);
  files.addFile(INVOICE, 3);
  return files;
}

const complete = (bytes: number): SafetyBackupEstimate => ({ bytes, isLowerBound: false });
const lowerBound = (bytes: number): SafetyBackupEstimate => ({ bytes, isLowerBound: true });

describe('estimateSafetyBackup', () => {
  it('counts home.db and its WAL twice and every stored file once', () => {
    expect(estimateSafetyBackup(DOCUMENT, filledData())).toEqual(
      complete(2 * (1_000 + 200) + 10 + 3),
    );
  });

  it('counts the database alone when there is no WAL and no stored file', () => {
    const files = fakeDataFiles();
    files.addFile(`${DATA}/home.db`, 8_192);

    expect(estimateSafetyBackup(DOCUMENT, files)).toEqual(complete(2 * 8_192));
  });

  it('is 0 and complete when data/ is missing', () => {
    const files = fakeDataFiles();
    files.addDirectory(DOCUMENT);

    expect(estimateSafetyBackup(DOCUMENT, files)).toEqual(complete(0));
  });

  it('counts only data/: other data folders, -shm and names outside the path rule stay out', () => {
    const files = fakeDataFiles();
    files.addFile(`${DATA}/home.db`, 1_000);
    files.addFile(`${DATA}/home.db-shm`, 32_768);
    files.addFile(`${DATA}/notes.txt`, 5);
    files.addFile(`${DATA}/files/photo/a.jpg`, 300);
    files.addFile(`${DOCUMENT}/restore-staging/home.db`, 50_000);
    files.addFile(`${DOCUMENT}/data.previous/home.db`, 60_000);
    files.addFile(`${DOCUMENT}/backups/safety/safety.zip`, 70_000);
    expect(estimateSafetyBackup(DOCUMENT, files)).toEqual(complete(2 * 1_000 + 300));

    files.addFile(`${DATA}/files/Photo/UPPER.jpg`, 7);
    files.addSymlink(`${DATA}/files/photo/b.jpg`, `${DOCUMENT}/outside.jpg`);
    files.addFile(`${DOCUMENT}/outside.jpg`, 9_999);
    expect(estimateSafetyBackup(DOCUMENT, files)).toEqual(lowerBound(2 * 1_000 + 300));
  });

  it('only reads file facts and lists, never anything outside data/', () => {
    const files = filledData();
    files.addFile(`${DOCUMENT}/restore-staging/home.db`, 50_000);

    estimateSafetyBackup(DOCUMENT, files);

    // Besides `data/` only where the document directory really is, to find a link at `data/`.
    const outside = files.fileStat.calls.filter((call) => !call.includes(` ${DATA}`));
    expect([...new Set(outside)]).toEqual([`realpath ${DOCUMENT}`]);
  });

  it('caps the estimate at Number.MAX_SAFE_INTEGER, so it stays a valid input of R1', () => {
    const files = fakeDataFiles();
    files.addFile(`${DATA}/home.db`, Number.MAX_SAFE_INTEGER);
    files.addFile(PHOTO, 1);

    const estimate = estimateSafetyBackup(DOCUMENT, files);

    expect(estimate).toEqual(complete(Number.MAX_SAFE_INTEGER));
    const manifest = { entries: [{ path: 'database.sqlite', size: 1, sha256: '0'.repeat(64) }] };
    expect(restoreBytesNeeded(manifest, estimate.bytes)).toBe(Number.MAX_SAFE_INTEGER);
  });

  describe('leaves out what it cannot measure and says that it is a lower bound', () => {
    it.each([
      ['home.db', `${DATA}/home.db`, 2 * 200 + 13],
      ['the WAL', `${DATA}/home.db-wal`, 2 * 1_000 + 13],
      ['a stored file', PHOTO, 2 * 1_200 + 3],
      ['a folder of stored files', `${DATA}/files/photo`, 2 * 1_200 + 3],
      ['data/files/', `${DATA}/files`, 2 * 1_200],
    ])('%s whose facts cannot be read', (_, path, bytes) => {
      const files = filledData();
      files.fileStat.failOn('lstat', path, new Error('fake: EIO'));
      // As on the device: the native listing fails for a folder with an entry it cannot type.
      files.unlistable.add(parentOf(path));

      expect(estimateSafetyBackup(DOCUMENT, files)).toEqual(lowerBound(bytes));
    });

    it('a file whose real path cannot be read', () => {
      const files = filledData();
      files.fileStat.failOn('realpath', PHOTO, new Error('fake: EIO'));

      expect(estimateSafetyBackup(DOCUMENT, files)).toEqual(lowerBound(2 * 1_200 + 3));
    });

    it('a folder that cannot be listed at all', () => {
      const files = filledData();
      const failing: GapTolerantFiles = {
        ...files,
        list: () => {
          throw new Error('fake: EIO');
        },
        listPossiblyIncomplete: () => {
          throw new Error('fake: EIO');
        },
      };

      expect(estimateSafetyBackup(DOCUMENT, failing)).toEqual(lowerBound(2 * 1_200));
    });

    it.each([
      ['home.db', `${DATA}/home.db`, 2 * 200 + 13],
      ['a stored file', PHOTO, 2 * 1_200 + 3],
    ])('%s that leads outside data/', (_, escaping, bytes) => {
      const files = filledData();
      const { fileStat } = files;
      const moved: GapTolerantFiles = {
        ...files,
        fileStat: {
          lstat: (path) => fileStat.lstat(path),
          realpath: (path) =>
            path === escaping ? `${DOCUMENT}/data-elsewhere` : fileStat.realpath(path),
        },
      };

      expect(estimateSafetyBackup(DOCUMENT, moved)).toEqual(lowerBound(bytes));
    });

    it.each([-1, Number.NaN, 0.5, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1])(
      'a file with the size %s',
      (size) => {
        const files = filledData();
        files.addFile(PHOTO, size);
        expect(estimateSafetyBackup(DOCUMENT, files)).toEqual(lowerBound(2 * 1_200 + 3));

        files.addFile(`${DATA}/home.db`, size);
        expect(estimateSafetyBackup(DOCUMENT, files)).toEqual(lowerBound(2 * 200 + 3));
      },
    );
  });

  describe('ends with an error when data/ itself', () => {
    it.each(['lstat', 'realpath'] as const)('cannot be examined (%s)', (operation) => {
      const files = filledData();
      files.fileStat.failOn(operation, DATA, new Error('fake: EIO'));

      expect(() => estimateSafetyBackup(DOCUMENT, files)).toThrow('fake: EIO');
    });

    it('is a link, even to a folder', () => {
      const files = fakeDataFiles();
      files.addFile(`${DOCUMENT}/elsewhere/home.db`, 8_192);
      files.addSymlink(DATA, `${DOCUMENT}/elsewhere`);

      expect(() => estimateSafetyBackup(DOCUMENT, files)).toThrow(EntryTypeRefusedError);
    });

    it('is a file', () => {
      const files = fakeDataFiles();
      files.addFile(DATA, 8_192);

      expect(() => estimateSafetyBackup(DOCUMENT, files)).toThrow(EntryTypeRefusedError);
    });

    it('does not lead where it names', () => {
      const files = filledData();
      const { fileStat } = files;
      const redirected: GapTolerantFiles = {
        ...files,
        fileStat: {
          lstat: (path) => fileStat.lstat(path),
          realpath: (path) => (path === DATA ? `${DOCUMENT}/elsewhere` : fileStat.realpath(path)),
        },
      };

      expect(() => estimateSafetyBackup(DOCUMENT, redirected)).toThrow(PathRedirectedError);
    });
  });
});
