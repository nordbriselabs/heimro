// The share adapter (ADR-0044, guards 4 and 6): its options per platform, that only a checked ZIP
// reaches the package, and that no native error text leaves it.
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { isAvailableAsync, shareAsync } from 'expo-sharing';
import { Platform } from 'react-native';

import { ShareFailedError, shareZip } from '../../../services/backup/expo-share-zip';
import { ShareableZip } from '../../../services/backup/shareable-zip';
import {
  createFakeLeftoverFiles,
  FAKE_DOCUMENT_DIRECTORY,
} from '../../../test-support/fake-leftover-files';
import { storedZip } from '../../../test-support/stored-zip';

jest.mock('expo-sharing', () => ({ isAvailableAsync: jest.fn(), shareAsync: jest.fn() }));

const ZIP = `${FAKE_DOCUMENT_DIRECTORY}/backups/manual/1798761600000/Heimro-Backup-2027-01-01.zip`;

function checkedZip(): ShareableZip {
  const files = createFakeLeftoverFiles();
  files.addFile(ZIP, storedZip());
  return ShareableZip.ofManualBackup(files, ZIP);
}

/** What `call` rejects with. */
async function rejectionOf(call: Promise<unknown>): Promise<unknown> {
  return call.then(
    () => {
      throw new Error('test: it did not reject');
    },
    (error: unknown) => error,
  );
}

beforeEach(() => {
  jest.mocked(isAvailableAsync).mockReset().mockResolvedValue(true);
  jest.mocked(shareAsync).mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('shareZip', () => {
  it.each([
    ['android', { mimeType: 'application/zip', dialogTitle: 'Backup teilen' }],
    // Never `mimeType` or `UTI` on iOS: the package could copy the backup into the cache.
    ['ios', { dialogTitle: 'Backup teilen' }],
  ] as const)('passes the file URL and the options of %s', async (os, options) => {
    jest.replaceProperty(Platform, 'OS', os);

    await shareZip(checkedZip(), 'Backup teilen');

    expect(jest.mocked(shareAsync).mock.calls).toEqual([[`file://${ZIP}`, options]]);
  });

  it.each([
    ['a path', ZIP],
    ['a look-alike object', { path: ZIP }],
  ])('refuses %s that skipped the check', async (_case, value) => {
    const forced = value as unknown as ShareableZip;

    await expect(shareZip(forced, 'Backup teilen')).rejects.toBeInstanceOf(ShareFailedError);
    expect(shareAsync).not.toHaveBeenCalled();
  });

  it('opens nothing once the user left the screen', async () => {
    const signal = { aborted: false };
    jest.mocked(isAvailableAsync).mockImplementation(() => {
      signal.aborted = true;
      return Promise.resolve(true);
    });

    await shareZip(checkedZip(), 'Backup teilen', signal);

    expect(shareAsync).not.toHaveBeenCalled();
  });

  it('opens nothing where sharing is not available', async () => {
    jest.mocked(isAvailableAsync).mockResolvedValue(false);

    await expect(shareZip(checkedZip(), 'Backup teilen')).rejects.toBeInstanceOf(ShareFailedError);
    expect(shareAsync).not.toHaveBeenCalled();
  });

  it('replaces a native error, whose text and cause can name the file, by a fixed code', async () => {
    const native = new Error(`Failed to share the file: content://heimro${ZIP}`, {
      cause: new Error(ZIP),
    });
    jest.mocked(shareAsync).mockRejectedValue(native);

    const error = await rejectionOf(shareZip(checkedZip(), 'Backup teilen'));

    expect(error).toBeInstanceOf(ShareFailedError);
    expect(error).toMatchObject({ code: 'shareFailed' });
    expect(error).not.toHaveProperty('cause');
    expect(`${String(error)} ${JSON.stringify(error)}`).not.toContain(ZIP);
  });
});
