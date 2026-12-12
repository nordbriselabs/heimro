import { describe, expect, it } from 'vitest';
import { BackupZipOrderError, planBackupZip } from './backup-order';
import { InvalidZipEntryError, planStoredZip, type StoredZipEntry } from './plan';

const PHOTO = 'files/photo/0194f3a2-7c1e-7abc-8def-0123456789ab.jpg';
const DOCUMENT = 'files/document/0194f3a2-7c1e-7abc-8def-0123456789ac.pdf';

function entries(...names: string[]): StoredZipEntry[] {
  return names.map((name, index) => ({ name, size: index, crc32: index }));
}

describe('planBackupZip', () => {
  it('plans a backup in the order of format v1 as planStoredZip does', () => {
    const given = entries('manifest.json', 'database.sqlite', PHOTO, DOCUMENT);

    expect(planBackupZip(given)).toEqual(planStoredZip(given));
  });

  it('plans a backup without files', () => {
    const plan = planBackupZip(entries('manifest.json', 'database.sqlite'));

    expect(plan.entries.map(({ name }) => name)).toEqual(['manifest.json', 'database.sqlite']);
  });

  it.each([
    [[], 0],
    [['database.sqlite', 'manifest.json'], 0],
    [['files/manifest.json', 'database.sqlite'], 0],
    [['manifest.json'], 1],
    [['manifest.json', PHOTO, 'database.sqlite'], 1],
    [['manifest.json', 'database.sqlite', 'home.db-wal'], 2],
    [['manifest.json', 'database.sqlite', PHOTO, 'database.sqlite'], 3],
    [['manifest.json', 'database.sqlite', PHOTO, 'manifest.json'], 3],
    [['manifest.json', 'database.sqlite', 'files/'], 2],
    [['manifest.json', 'database.sqlite', 'files/photo/'], 2],
    [['manifest.json', 'database.sqlite', 'files/Photo/A.jpg'], 2],
    [['manifest.json', 'database.sqlite', 'data/files/photo/a.jpg'], 2],
  ])('refuses %j at index %i', (names, index) => {
    expect(() => planBackupZip(entries(...names))).toThrow(
      expect.objectContaining({ code: 'backupZipOrder', index }),
    );
  });

  it('refuses with a BackupZipOrderError whose message names no entry', () => {
    let caught: unknown;
    try {
      planBackupZip(entries('manifest.json', 'database.sqlite', 'files/Secret.jpg'));
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(BackupZipOrderError);
    expect(caught).toMatchObject({ message: expect.not.stringContaining('Secret') });
  });

  it('leaves the entry checks to planStoredZip, such as a name listed twice', () => {
    expect(() => planBackupZip(entries('manifest.json', 'database.sqlite', PHOTO, PHOTO))).toThrow(
      InvalidZipEntryError,
    );
  });
});
