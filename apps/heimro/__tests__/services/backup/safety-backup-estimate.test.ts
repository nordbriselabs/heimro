import { describe, expect, it } from '@jest/globals';

import { estimateSafetyBackupBytes } from '../../../services/backup/safety-backup-estimate';
import { restoreBytesNeeded } from '../../../services/backup/restore-staging';
import {
  SupportDataSourceOutsideError,
  type SupportDataSourceFiles,
} from '../../../services/backup/support-data-sources';
import { createFakeFileStat, type FakeFileStat } from '../../../test-support/fake-file-stat';

// Synthetic data only: sizes, no content. The walk itself (path rule, links, depth) is
// `findDataFolderSources`, tested through `support-data.test.ts`; these tests cover what the
// estimate takes from it and how it adds up (ADR-0012 §7).

const DOCUMENT = '/doc';
const DATA = `${DOCUMENT}/data`;
const PHOTO = `${DATA}/files/photo/0194f3a2-7c1e-7abc-8def-0123456789ab.jpg`;
const INVOICE = `${DATA}/files/invoice/0194f3a2-7c1e-7abc-8def-0123456789ac.pdf`;

/** The fake file facts plus a `list` over the entries the test added. */
interface FakeDataFiles extends SupportDataSourceFiles {
  readonly fileStat: FakeFileStat;
  addFile(path: string, size: number): void;
  addDirectory(path: string): void;
  addSymlink(path: string, target: string): void;
}

const parentOf = (path: string): string => path.slice(0, path.lastIndexOf('/')) || '/';
const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

function fakeDataFiles(): FakeDataFiles {
  const fileStat = createFakeFileStat();
  const paths = new Set<string>();
  const remember = (path: string): void => {
    for (let current = path; current !== '/'; current = parentOf(current)) paths.add(current);
  };
  return {
    fileStat,
    list: (path) => [...paths].filter((entry) => parentOf(entry) === path).map(nameOf),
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

describe('estimateSafetyBackupBytes', () => {
  it('counts home.db and its WAL twice and every stored file once', () => {
    const files = fakeDataFiles();
    files.addFile(`${DATA}/home.db`, 4_096_000);
    files.addFile(`${DATA}/home.db-wal`, 41_200);
    files.addFile(PHOTO, 1_834_201);
    files.addFile(INVOICE, 220_000);

    expect(estimateSafetyBackupBytes(DOCUMENT, files)).toBe(
      2 * (4_096_000 + 41_200) + 1_834_201 + 220_000,
    );
  });

  it('counts the database alone when there is no WAL and no stored file', () => {
    const files = fakeDataFiles();
    files.addFile(`${DATA}/home.db`, 8_192);

    expect(estimateSafetyBackupBytes(DOCUMENT, files)).toBe(2 * 8_192);
  });

  it('is 0 when data/ is missing or no folder, so R1 checks the rest and R8 decides', () => {
    expect(estimateSafetyBackupBytes(DOCUMENT, fakeDataFiles())).toBe(0);

    const linked = fakeDataFiles();
    linked.addFile(`${DOCUMENT}/elsewhere/home.db`, 8_192);
    linked.addSymlink(DATA, `${DOCUMENT}/elsewhere`);
    expect(estimateSafetyBackupBytes(DOCUMENT, linked)).toBe(0);
  });

  it('counts only data/: other data folders, -shm and names outside the path rule stay out', () => {
    const files = fakeDataFiles();
    files.addFile(`${DATA}/home.db`, 1_000);
    files.addFile(`${DATA}/home.db-shm`, 32_768);
    files.addFile(`${DATA}/notes.txt`, 5);
    files.addFile(`${DATA}/files/Photo/UPPER.jpg`, 7);
    files.addFile(`${DATA}/files/photo/a.jpg`, 300);
    files.addSymlink(`${DATA}/files/photo/b.jpg`, `${DOCUMENT}/outside.jpg`);
    files.addFile(`${DOCUMENT}/outside.jpg`, 9_999);
    files.addFile(`${DOCUMENT}/restore-staging/home.db`, 50_000);
    files.addFile(`${DOCUMENT}/data.previous/home.db`, 60_000);
    files.addFile(`${DOCUMENT}/backups/safety/safety.zip`, 70_000);

    expect(estimateSafetyBackupBytes(DOCUMENT, files)).toBe(2 * 1_000 + 300);
  });

  it('only reads file facts and lists, never anything outside data/', () => {
    const files = fakeDataFiles();
    files.addFile(`${DATA}/home.db`, 1_000);
    files.addFile(PHOTO, 10);
    files.addFile(`${DOCUMENT}/restore-staging/home.db`, 50_000);

    estimateSafetyBackupBytes(DOCUMENT, files);

    // Besides `data/` only where the document directory really is, to find a link at `data/`.
    const outside = files.fileStat.calls.filter((call) => !call.includes(` ${DATA}`));
    expect(outside).toEqual([`realpath ${DOCUMENT}`]);
  });

  it('caps the estimate at Number.MAX_SAFE_INTEGER, so it stays a valid input of R1', () => {
    const files = fakeDataFiles();
    files.addFile(`${DATA}/home.db`, Number.MAX_SAFE_INTEGER);
    files.addFile(PHOTO, 1);

    const estimate = estimateSafetyBackupBytes(DOCUMENT, files);

    expect(estimate).toBe(Number.MAX_SAFE_INTEGER);
    const manifest = { entries: [{ path: 'database.sqlite', size: 1, sha256: '0'.repeat(64) }] };
    expect(restoreBytesNeeded(manifest, estimate)).toBe(Number.MAX_SAFE_INTEGER);
  });

  it('passes on a failed read of a stored-files folder, rather than leaving its files out', () => {
    const files = fakeDataFiles();
    files.addFile(`${DATA}/home.db`, 1_000);
    files.addFile(PHOTO, 10);
    files.fileStat.failOn('lstat', `${DATA}/files/photo`, new Error('fake: EIO'));

    expect(() => estimateSafetyBackupBytes(DOCUMENT, files)).toThrow('fake: EIO');
  });

  it('passes on a failed listing, which only support data goes on after (ADR-0050)', () => {
    const files = fakeDataFiles();
    files.addFile(`${DATA}/home.db`, 1_000);
    files.addFile(PHOTO, 10);
    const failing: SupportDataSourceFiles = {
      fileStat: files.fileStat,
      list: () => {
        throw new Error('fake: EIO');
      },
    };

    expect(() => estimateSafetyBackupBytes(DOCUMENT, failing)).toThrow('fake: EIO');
  });

  it('passes on a failed read, so an unreadable entry never counts as 0 bytes', () => {
    const files = fakeDataFiles();
    files.addFile(`${DATA}/home.db`, 1_000);
    files.fileStat.failOn('lstat', `${DATA}/home.db`, new Error('fake: EACCES'));

    expect(() => estimateSafetyBackupBytes(DOCUMENT, files)).toThrow('fake: EACCES');
  });

  it('passes on SupportDataSourceOutsideError for a file whose real path leaves data/', () => {
    const files = fakeDataFiles();
    files.addFile(`${DATA}/home.db`, 1_000);
    files.addFile(PHOTO, 10);
    const realpath = files.fileStat.realpath.bind(files.fileStat);
    const escaping: SupportDataSourceFiles = {
      list: files.list,
      fileStat: {
        lstat: (path) => files.fileStat.lstat(path),
        realpath: (path) => (path === PHOTO ? `${DOCUMENT}/elsewhere.jpg` : realpath(path)),
      },
    };

    expect(() => estimateSafetyBackupBytes(DOCUMENT, escaping)).toThrow(
      SupportDataSourceOutsideError,
    );
  });
});
