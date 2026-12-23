import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import { prepareDataFolder } from '../../../services/database/data-folder';
import { databaseLayout } from '../../../services/database/paths';
import { restoreRecoveryNeed } from '../../../services/database/restore-recovery-need';
import {
  createFakeDatabaseFiles,
  FAKE_DOCUMENT_DIRECTORY,
  type FakeDatabaseFiles,
} from '../../../test-support/fake-database-files';

// The decision must load no native module of ours (ADR-0046 §1): importing one fails every test.
jest.mock('../../../modules/stored-file-stat', () => {
  throw new Error('stored-file-stat loaded');
});
jest.mock('../../../modules/backup-exclusion', () => {
  throw new Error('backup-exclusion loaded');
});

const inDocuments = (relative: string): string => `${FAKE_DOCUMENT_DIRECTORY}/${relative}`;

describe('restoreRecoveryNeed', () => {
  let files: FakeDatabaseFiles;
  let reportError: jest.Mock<(error: unknown) => void>;

  beforeEach(() => {
    files = createFakeDatabaseFiles();
    reportError = jest.fn<(error: unknown) => void>();
  });

  const need = () => restoreRecoveryNeed({ files, reportError });

  describe.each(['restore.json', 'restore-rollback.json', 'restore-check.started'])(
    'with the file %s',
    (name) => {
      it('is needed alone', () => {
        files.addFile(inDocuments(name));

        expect(need()).toBe('needed');
      });

      it('is needed next to data/', () => {
        files.addFile(inDocuments('data/home.db'));
        files.addFile(inDocuments(name));

        expect(need()).toBe('needed');
      });
    },
  );

  describe.each(['data.previous', 'data.failed'])('with the folder %s/', (name) => {
    it('is needed alone', () => {
      files.addDirectory(inDocuments(name));

      expect(need()).toBe('needed');
    });

    it('is needed next to data/', () => {
      files.addFile(inDocuments('data/home.db'));
      files.addDirectory(inDocuments(name));

      expect(need()).toBe('needed');
    });
  });

  describe.each(['restore-staging', 'data.discard'])('with the folder %s/', (name) => {
    it('is needed without data/', () => {
      files.addDirectory(inDocuments(name));

      expect(need()).toBe('needed');
    });

    it('is not needed next to data/: the leftover cleanup removes it', () => {
      files.addFile(inDocuments('data/home.db'));
      files.addDirectory(inDocuments(name));

      expect(need()).toBe('not-needed');
    });
  });

  it('is not needed on a first start', () => {
    expect(need()).toBe('not-needed');
  });

  it('is not needed on a normal start with the other entries of the app', () => {
    files.addFile(inDocuments('data/home.db'));
    for (const folder of ['snapshots', 'backups', 'backup-work', 'data.damaged-1795107600000']) {
      files.addDirectory(inDocuments(folder));
    }
    for (const file of [
      'restore.json.partial',
      'restore-interrupted.noticed',
      'start-cleanup.started',
      'restore-recovery.started',
    ]) {
      files.addFile(inDocuments(file));
    }

    expect(need()).toBe('not-needed');
    expect(reportError).not.toHaveBeenCalled();
  });

  it('leaves data/ without home.db to the check of the start, as data-folder-unexpected', () => {
    files.addFile(inDocuments('data/files/photo.jpg'));

    expect(need()).toBe('not-needed');
    expect(prepareDataFolder(files, databaseLayout(FAKE_DOCUMENT_DIRECTORY))).toBe('unexpected');
  });

  it('leaves snapshots/ without data/ to the check of the start (ADR-0049)', () => {
    files.addDirectory(inDocuments('snapshots'));

    expect(need()).toBe('not-needed');
    expect(prepareDataFolder(files, databaseLayout(FAKE_DOCUMENT_DIRECTORY))).toBe('unexpected');
  });

  it('decides by the names alone and changes nothing', () => {
    files.addFile(inDocuments('restore.json'));
    files.addDirectory(inDocuments('data.previous'));
    const before = files.entries();
    const list = jest.fn(files.list);

    const namesOnly = { documentDirectory: FAKE_DOCUMENT_DIRECTORY, list };
    expect(restoreRecoveryNeed({ files: namesOnly, reportError })).toBe('needed');
    expect(list.mock.calls).toEqual([[FAKE_DOCUMENT_DIRECTORY]]);
    expect(files.entries()).toEqual(before);
  });

  it('is unknown if the folder cannot be listed, and reports why', () => {
    const listError = new Error('io');
    const failing = {
      documentDirectory: FAKE_DOCUMENT_DIRECTORY,
      list: () => {
        throw listError;
      },
    };

    expect(restoreRecoveryNeed({ files: failing, reportError })).toBe('unknown');
    expect(reportError).toHaveBeenCalledWith(listError);
  });

  it('is unknown if the document directory cannot be resolved', () => {
    const uriError = new Error('uri');
    const failing = {
      get documentDirectory(): string {
        throw uriError;
      },
      list: () => [],
    };

    expect(restoreRecoveryNeed({ files: failing, reportError })).toBe('unknown');
    expect(reportError).toHaveBeenCalledWith(uriError);
  });

  it('stays unknown when the logger throws', () => {
    reportError.mockImplementation(() => {
      throw new Error('logger');
    });
    const failing = {
      documentDirectory: FAKE_DOCUMENT_DIRECTORY,
      list: () => {
        throw new Error('io');
      },
    };

    expect(restoreRecoveryNeed({ files: failing, reportError })).toBe('unknown');
  });
});
