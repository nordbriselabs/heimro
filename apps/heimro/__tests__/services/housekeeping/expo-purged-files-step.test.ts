// The live wiring of the purge's file step (#188): the data folder from the document directory,
// the `stored-file-stat` module loaded only when a file is freed, and the expo scratch database.
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  selectPurgedFilesToDelete,
  type DeviceId,
  type MigratedDatabase,
} from '@nordbrise/home-core';

import { loadStoredFileStat } from '../../../modules/stored-file-stat';
import { openExpoScratchDatabase } from '../../../services/backup/expo-check-copy';
import type { FileTree } from '../../../services/files/file-stat';
import { createLivePurgedFilesStep } from '../../../services/housekeeping/expo-purged-files-step';
import { createFakeFileTree } from '../../../test-support/fake-file-tree';

jest.mock('@nordbrise/home-core', () => {
  const actual = jest.requireActual<typeof import('@nordbrise/home-core')>('@nordbrise/home-core');
  return { ...actual, selectPurgedFilesToDelete: jest.fn() };
});
jest.mock('expo-file-system', () => ({
  Paths: { document: { uri: 'file:///var/mobile/Documents/' } },
}));
// The real loader needs the native module; the fake file tree stands in for it.
jest.mock('../../../modules/stored-file-stat', () => ({ loadStoredFileStat: jest.fn() }));
jest.mock('../../../services/backup/expo-check-copy', () => ({
  openExpoScratchDatabase: jest.fn(),
}));

const selectMock = jest.mocked(selectPurgedFilesToDelete);
const loadMock = jest.mocked<() => FileTree>(loadStoredFileStat);

const PURGED = 'photo/019a0000-0000-7000-8000-000000000001.jpg';
const STORED = `/var/mobile/Documents/data/files/${PURGED}`;
const context = {
  db: { fake: 'database' } as unknown as MigratedDatabase,
  clock: { now: () => new Date(1_795_107_600_000) },
  deviceId: '019a0000-0000-7000-8000-0000000000aa' as DeviceId,
};

beforeEach(() => {
  selectMock.mockReset();
  loadMock.mockReset();
});

describe('createLivePurgedFilesStep', () => {
  it('deletes a freed file under <document>/data/files with the native file tree', () => {
    const tree = createFakeFileTree();
    tree.stat.addFile(STORED, 100);
    loadMock.mockReturnValue(tree);
    selectMock.mockReturnValue({ deletable: [PURGED], kept: 0, heldBy: null });

    const counts = createLivePurgedFilesStep()({ context, purge: { filePaths: [PURGED] } });

    expect(counts).toEqual({ deleted: 1, missing: 0, kept: 0, failed: 0, heldBy: null });
    expect(tree.unlinked).toEqual([STORED]);
    expect(selectMock).toHaveBeenCalledWith(context.db, [PURGED], {
      openScratchDatabase: openExpoScratchDatabase,
    });
  });

  it('loads no native module while nothing is freed', () => {
    selectMock.mockReturnValue({ deletable: [], kept: 1, heldBy: 'column-missing' });

    createLivePurgedFilesStep()({ context, purge: { filePaths: [PURGED] } });

    expect(loadMock).not.toHaveBeenCalled();
  });
});
