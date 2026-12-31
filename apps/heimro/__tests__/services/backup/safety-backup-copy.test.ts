// Finding the safety backups and the one-time copy of one (ADR-0044, guard 5; `kept-<ms>.zip`: ADR-0055
// §4), as they are wired for the device, over real files in a temp folder
// (`test-support/node-expo-platform.ts`). Only the platform modules are replaced. Synthetic data.
import { afterAll, afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { STORAGE_RESERVE_BYTES } from '@nordbrise/home-core';
import { shareAsync } from 'expo-sharing';

import { i18n } from '../../../i18n';
import type { ReportBackup } from '../../../services/backup/backup-service';
import { appDataLock, createDataLock } from '../../../services/backup/data-lock';
import { runLeftoverCleanup } from '../../../services/backup/leftover-cleanup';
import {
  copySafetyBackup,
  removeSharedBackups,
  SHARED_BACKUP_BASE_NAMES,
  type CopySafetyBackupOptions,
  type SafetyBackupCopyFiles,
} from '../../../services/backup/safety-backup-copy';
import { createNobleSha256 } from '../../../services/backup/sha256';
import { CheckStuckError, markCheckStuck } from '../../../services/backup/stuck-check';
import type { WritableFile } from '../../../services/backup/support-data';
import {
  makeFolder,
  makeLink,
  readBytesOf,
  removeTree,
  writeBytes,
  type NodeContainer,
} from '../../../test-support/node-expo-platform';
import { cutShortZip, storedZip } from '../../../test-support/stored-zip';

type Platform = typeof import('../../../test-support/node-expo-platform');

/** The container of the tests; the module mocks below read it on every call. */
const mockCurrent: { container: NodeContainer | null } = { container: null };
/** Counts the calls for random bytes, so every folder name differs. */
const mockRandom = { calls: 0 };

jest.mock('expo', () => {
  const actual = jest.requireActual<typeof import('expo')>('expo');
  return {
    ...actual,
    requireNativeModule: (name: string) => {
      if (name !== 'StoredFileStat') return actual.requireNativeModule(name);
      const platform = jest.requireActual<Platform>('../../../test-support/node-expo-platform');
      if (mockCurrent.container === null) throw new Error('test: no container');
      return platform.createNodeNativeModules(mockCurrent.container)(name);
    },
  };
});
jest.mock('expo-file-system', () => {
  const platform = jest.requireActual<Platform>('../../../test-support/node-expo-platform');
  mockCurrent.container ??= platform.createNodeContainer();
  return platform.createNodeFileSystem(mockCurrent.container);
});
jest.mock('expo-sqlite', () =>
  jest.requireActual<Platform>('../../../test-support/node-expo-platform').createNodeSqlite(),
);
jest.mock('expo-crypto', () => ({
  getRandomValues: (array: Uint8Array) => {
    mockRandom.calls += 1;
    return array.fill(mockRandom.calls);
  },
}));
jest.mock('expo-sharing', () => ({
  isAvailableAsync: jest.fn(() => Promise.resolve(true)),
  shareAsync: jest.fn(() => Promise.resolve()),
}));

const live = jest.requireActual<typeof import('../../../services/backup/expo-safety-backup-copy')>(
  '../../../services/backup/expo-safety-backup-copy',
);
const { liveSafetyBackups } = jest.requireActual<
  typeof import('../../../services/backup/expo-safety-backup-list')
>('../../../services/backup/expo-safety-backup-list');
const { shareLiveSafetyBackupCopy } = jest.requireActual<
  typeof import('../../../services/backup/expo-share-safety-backup')
>('../../../services/backup/expo-share-safety-backup');
const { createExpoSupportDataFiles } = jest.requireActual<
  typeof import('../../../services/backup/expo-support-data')
>('../../../services/backup/expo-support-data');
const { createExpoLeftoverFiles } = jest.requireActual<
  typeof import('../../../services/backup/expo-leftover-files')
>('../../../services/backup/expo-leftover-files');
const { loadStoredFileStat } = jest.requireActual<
  typeof import('../../../modules/stored-file-stat')
>('../../../modules/stored-file-stat');

const SAFETY_BYTES = storedZip();
const PENDING_BYTES = storedZip({ files: ['photo/a.jpg'] });
const COPY_NAME = 'Heimro-Sicherheits-Backup.zip';
const STAYS = { aborted: false };

function container(): NodeContainer {
  if (mockCurrent.container === null) throw new Error('test: no container');
  return mockCurrent.container;
}

const inDocuments = (path: string): string => `${container().documents}/${path}`;
const inCache = (path: string): string => `${container().caches}/${path}`;

/** Every entry below `folder` in the cache, relative to the cache. */
function cacheEntries(folder = container().caches): string[] {
  const files = createExpoSupportDataFiles();
  return files.list(folder).flatMap((name) => {
    const path = `${folder}/${name}`;
    const below = files.fileStat.lstat(path)?.type === 'directory' ? cacheEntries(path) : [];
    return [path.slice(container().caches.length + 1), ...below];
  });
}

/** `copySafetyBackup` over the real files, with parts replaced to make it fail. */
function copyWith(
  files: Partial<SafetyBackupCopyFiles>,
  overrides: Partial<CopySafetyBackupOptions> = {},
): Promise<string | null> {
  const real = createExpoSupportDataFiles();
  return copySafetyBackup({
    documentDirectory: container().documents,
    files: { ...real, ...files },
    lock: createDataLock(),
    backup: 'safety',
    signal: STAYS,
    randomValues: (array) => {
      array.fill(0xab);
    },
    createSha256: createNobleSha256,
    fileBaseName: 'Heimro-Sicherheits-Backup',
    report: () => undefined,
    ...overrides,
  });
}

/** `createNew` whose writes go through `change` first. */
function writingWith(
  change: (bytes: Uint8Array) => Uint8Array,
): Pick<SafetyBackupCopyFiles, 'createNew'> {
  return {
    createNew: (path): WritableFile => {
      const file = createExpoSupportDataFiles().createNew(path);
      return {
        writeBytes: (bytes) => file.writeBytes(change(bytes)),
        close: () => file.close(),
      };
    },
  };
}

beforeEach(() => {
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  jest.mocked(shareAsync).mockClear();
  mockRandom.calls = 0;
  container().freeBytes = 10_000_000_000;
  makeFolder(inDocuments('backups'));
  makeFolder(inDocuments('backups/safety'));
  writeBytes(inDocuments('backups/safety/safety.zip'), SAFETY_BYTES);
});

afterEach(() => {
  for (const folder of [container().documents, container().caches]) {
    for (const name of createExpoSupportDataFiles().list(folder)) removeTree(`${folder}/${name}`);
  }
  jest.restoreAllMocks();
});

afterAll(() => container().remove());

describe('sharing a safety backup (guard 5)', () => {
  async function shareOnce(): Promise<string> {
    const path = await live.copyLiveSafetyBackup('safety', STAYS);
    if (path === null) throw new Error('test: no copy');
    await shareLiveSafetyBackupCopy(path, STAYS);
    return path;
  }

  it('shares a verified copy under a random folder, never the file itself', async () => {
    const path = await shareOnce();

    expect(path.slice(container().caches.length + 1)).toMatch(
      /^shared-backup\/[0-9a-f]{32}\/Heimro-Sicherheits-Backup\.zip$/,
    );
    expect(readBytesOf(path)).toEqual(SAFETY_BYTES);
    expect(jest.mocked(shareAsync).mock.calls).toEqual([
      [`file://${encodeURI(path)}`, { dialogTitle: 'Backup teilen' }],
    ]);
    expect(readBytesOf(inDocuments('backups/safety/safety.zip'))).toEqual(SAFETY_BYTES);
  });

  it('gives a new path each time and deletes the copy before', async () => {
    const first = await shareOnce();
    const second = await shareOnce();

    expect(second).not.toBe(first);
    expect(
      cacheEntries()
        .filter((path) => path.endsWith('.zip'))
        .map(inCache),
    ).toEqual([second]);
    for (const [url] of jest.mocked(shareAsync).mock.calls) {
      expect(url).not.toContain('backups/safety');
    }
  });

  it.each(['safety.zip', 'pending.zip'])('refuses the fixed path of %s', async (name) => {
    const path = inDocuments(`backups/safety/${name}`);

    await expect(shareLiveSafetyBackupCopy(path, STAYS)).rejects.toMatchObject({
      code: 'zipNotShareable',
    });
    expect(shareAsync).not.toHaveBeenCalled();
  });

  it('refuses a copy that was cut short or is only partial', async () => {
    const folder = inCache(`shared-backup/${'1'.repeat(32)}`);
    makeFolder(inCache('shared-backup'));
    makeFolder(folder);
    writeBytes(`${folder}/${COPY_NAME}`, cutShortZip());
    writeBytes(`${folder}/${COPY_NAME}.partial`, SAFETY_BYTES);

    for (const name of [COPY_NAME, `${COPY_NAME}.partial`]) {
      await expect(shareLiveSafetyBackupCopy(`${folder}/${name}`, STAYS)).rejects.toMatchObject({
        code: 'zipNotShareable',
      });
    }
    expect(shareAsync).not.toHaveBeenCalled();
  });

  it('opens nothing once the user left, also with a finished copy', async () => {
    const path = await live.copyLiveSafetyBackup('safety', STAYS);
    if (path === null) throw new Error('test: no copy');

    await shareLiveSafetyBackupCopy(path, { aborted: true });
    // Left while the platform was still asked whether sharing is available.
    const signal = { aborted: false };
    const sharing = shareLiveSafetyBackupCopy(path, signal);
    signal.aborted = true;
    await sharing;

    expect(shareAsync).not.toHaveBeenCalled();
  });
});

describe('sharing the very ZIP the list showed (#514)', () => {
  const inSafety = (name: string): string => inDocuments(`backups/safety/${name}`);
  const NOT_AS_SHOWN = { detail: { code: 'not-as-shown' } };

  /** The one entry of the real list. */
  async function shownEntry() {
    const list = await liveSafetyBackups();
    const [entry] = list.status === 'read' ? list.entries : [];
    if (entry === undefined) throw new Error('test: no entry');
    return entry;
  }

  it('lists safety.zip and every kept one with the files of the device, never pending.zip', async () => {
    writeBytes(inSafety('pending.zip'), PENDING_BYTES);
    writeBytes(inSafety('kept-1.zip'), cutShortZip());

    expect(await liveSafetyBackups()).toMatchObject({
      status: 'read',
      entries: [
        { backup: 'safety', canShareAndRestore: true, sizeInBytes: SAFETY_BYTES.length },
        { backup: { keptAt: 1 }, canShareAndRestore: false },
      ],
    });
  });

  it('copies it if it is still there', async () => {
    const path = await live.copyLiveSafetyBackup('safety', STAYS, await shownEntry());

    if (path === null) throw new Error('test: no copy');
    expect(readBytesOf(path)).toEqual(SAFETY_BYTES);
  });

  it('copies nothing if a restore replaced it while the copy waited, also of the same size', async () => {
    const other = storedZip({ createdAt: 2 });
    expect(other).toHaveLength(SAFETY_BYTES.length);
    const shown = await shownEntry();
    let release = (): void => undefined;
    const restore = appDataLock().runExclusive(
      () => new Promise<void>((resolve) => (release = resolve)),
      { blocksWrites: true },
    );
    const copying = live.copyLiveSafetyBackup('safety', STAYS, shown);
    await new Promise<void>((resolve) => setTimeout(() => resolve(), 0));
    removeTree(inSafety('safety.zip'));
    writeBytes(inSafety('safety.zip'), other);
    release();
    await restore;

    await expect(copying).rejects.toMatchObject(NOT_AS_SHOWN);
    expect(cacheEntries()).toEqual([]);
    expect(readBytesOf(inSafety('safety.zip'))).toEqual(other);
  });

  it('never takes one without a fingerprint for the same', async () => {
    const shown = { ...(await shownEntry()), fingerprint: null };
    await expect(live.copyLiveSafetyBackup('safety', STAYS, shown)).rejects.toMatchObject(
      NOT_AS_SHOWN,
    );
  });

  it('copies nothing if it cannot be read any more, and reports no path', async () => {
    const shown = await shownEntry();
    container().beforeHandleCall = () => {
      throw new Error(`test: ${inSafety('safety.zip')}`);
    };
    try {
      await expect(live.copyLiveSafetyBackup('safety', STAYS, shown)).rejects.toMatchObject(
        NOT_AS_SHOWN,
      );
    } finally {
      container().beforeHandleCall = () => undefined;
    }
    expect(cacheEntries()).toEqual([]);
    expect(console.warn).toHaveBeenCalled();
    expect(JSON.stringify(jest.mocked(console.warn).mock.calls)).not.toContain('/backups/');
  });
});

describe('the data lock', () => {
  it.each([true, false])(
    'copies pending.zip and deletes nothing of a restore (marker: %s)',
    async (hasMarker) => {
      writeBytes(inDocuments('backups/safety/pending.zip'), PENDING_BYTES);
      if (hasMarker) writeBytes(inDocuments('restore.json'), Uint8Array.from([1]));
      const before = container().documentEntries();

      const path = await live.copyLiveSafetyBackup('pending', STAYS);

      if (path === null) throw new Error('test: no copy');
      expect(readBytesOf(path)).toEqual(PENDING_BYTES);
      // Another name than the copy of safety.zip, which the path check and the clean-up know too.
      expect(path.endsWith('/Heimro-Sicherheits-Backup-unterbrochene-Wiederherstellung.zip')).toBe(
        true,
      );
      await shareLiveSafetyBackupCopy(path, STAYS);
      expect(shareAsync).toHaveBeenCalledTimes(1);
      await live.discardLiveSafetyBackupCopy();
      expect(cacheEntries()).toEqual([]);
      expect(container().documentEntries()).toEqual(before);
      expect(readBytesOf(inDocuments('backups/safety/pending.zip'))).toEqual(PENDING_BYTES);
    },
  );

  it('waits for the operation before it and blocks no write', async () => {
    let release = (): void => undefined;
    const other = appDataLock().runExclusive(
      () => new Promise<void>((resolve) => (release = resolve)),
      { blocksWrites: false },
    );
    const copying = live.copyLiveSafetyBackup('safety', STAYS);
    await new Promise<void>((resolve) => setTimeout(() => resolve(), 0));
    expect(cacheEntries()).toEqual([]);

    release();
    await other;
    expect(appDataLock().isBusy()).toBe(true);
    expect(appDataLock().writesBlocked()).toBe(false);

    expect(await copying).not.toBeNull();
  });

  it('ends the wait if a backup or restore hangs, and copies nothing even later (#709)', async () => {
    let release = (): void => undefined;
    const hanging = appDataLock().runExclusive(
      () => new Promise<void>((resolve) => (release = resolve)),
      { blocksWrites: true },
    );
    try {
      const copying = live.copyLiveSafetyBackup('safety', STAYS);
      markCheckStuck();

      await expect(copying).rejects.toBeInstanceOf(CheckStuckError);
      await expect(live.copyLiveSafetyBackup('safety', STAYS)).rejects.toBeInstanceOf(
        CheckStuckError,
      );
      release();
      await hanging;
      await live.discardLiveSafetyBackupCopy();

      // Every copy takes a random name first.
      expect(mockRandom.calls).toBe(0);
      expect(cacheEntries()).toEqual([]);
      expect(readBytesOf(inDocuments('backups/safety/safety.zip'))).toEqual(SAFETY_BYTES);
    } finally {
      release();
      delete globalThis.__nordbriseHeimroStuckCheck;
    }
  });
});

describe('a copy that is not made', () => {
  const needed = SAFETY_BYTES.length + STORAGE_RESERVE_BYTES;

  it('needs the size of the backup plus the reserve', async () => {
    container().freeBytes = needed - 1;
    await expect(live.copyLiveSafetyBackup('safety', STAYS)).rejects.toMatchObject({
      detail: { code: 'insufficient-storage', bytesNeeded: needed, bytesAvailable: needed - 1 },
    });
    expect(cacheEntries()).toEqual([]);
    expect(container().documentEntries()).toContain('backups/safety/safety.zip');

    container().freeBytes = needed;
    expect(await live.copyLiveSafetyBackup('safety', STAYS)).not.toBeNull();
  });

  const flipLast = (bytes: Uint8Array): Uint8Array =>
    bytes.map((byte, index) => (index === bytes.length - 1 ? byte ^ 1 : byte));

  it.each<[string, Partial<SafetyBackupCopyFiles>]>([
    ['another content', writingWith(flipLast)],
    ['another size', writingWith((bytes) => bytes.slice(1))],
    ['an unknown free storage', { availableDiskSpace: () => null }],
    [
      'a failed rename',
      {
        rename: () => {
          throw new Error('test: /secret/path');
        },
      },
    ],
  ])('leaves nothing after %s', async (_case, files) => {
    const report = jest.fn<ReportBackup>();

    const failure = await copyWith(files, { report }).catch((error: unknown) => error);

    expect(failure).toMatchObject({ detail: { code: 'copy-failed' } });
    expect(failure).not.toHaveProperty('cause');
    expect(String(failure)).not.toContain('/');
    expect(JSON.stringify(report.mock.calls)).not.toContain('/');
    expect(report).toHaveBeenCalledTimes(1);
    expect(cacheEntries()).toEqual([]);
  });

  it('refuses a name the start would not delete', async () => {
    await expect(copyWith({}, { fileBaseName: 'Other' })).rejects.toMatchObject({
      detail: { code: 'copy-failed' },
    });
    expect(cacheEntries()).toEqual([]);
  });

  it('refuses a missing backup, a folder and a link in its place', async () => {
    const path = inDocuments('backups/safety/safety.zip');
    const place: (() => void)[] = [
      () => undefined,
      () => makeFolder(path),
      () => makeLink(path, inDocuments('elsewhere.zip')),
    ];
    writeBytes(inDocuments('elsewhere.zip'), SAFETY_BYTES);

    for (const put of place) {
      if (container().documentEntries().includes('backups/safety/safety.zip')) removeTree(path);
      put();
      await expect(copyWith({})).rejects.toMatchObject({ detail: { code: 'copy-failed' } });
    }
    expect(cacheEntries()).toEqual([]);
  });

  it('reports a clean-up that failed too and keeps the first failure', async () => {
    const report = jest.fn<ReportBackup>();
    const removeFile = (): void => {
      throw new Error('test: busy');
    };

    await expect(
      copyWith({ ...writingWith(flipLast), removeFile }, { report }),
    ).rejects.toMatchObject({ detail: { code: 'copy-failed' } });

    expect(report).toHaveBeenCalledTimes(2);
    // What stayed goes with the next clean-up.
    live.discardSafetyBackupCopyAtStart();
    expect(cacheEntries()).toEqual([]);
  });
});

describe('leaving the screen', () => {
  it('starts no copy when the user left while it waited', async () => {
    const createNew = jest.fn(createExpoSupportDataFiles().createNew);

    expect(await copyWith({ createNew }, { signal: { aborted: true } })).toBeNull();

    expect(createNew).not.toHaveBeenCalled();
  });

  it('stops and leaves nothing when the user leaves during the copy or the check', async () => {
    const real = createExpoSupportDataFiles();
    const duringCopy = { aborted: false };
    const duringCheck = { aborted: false };
    const afterCheck = { aborted: false };

    const outcomes = [
      await copyWith(
        writingWith((bytes) => {
          duringCopy.aborted = true;
          return bytes;
        }),
        { signal: duringCopy },
      ),
      await copyWith(
        {
          openForReading: (path) => {
            if (path.endsWith('.partial')) duringCheck.aborted = true;
            return real.openForReading(path);
          },
        },
        { signal: duringCheck },
      ),
      await copyWith(
        {
          openForReading: (path) => {
            const handle = real.openForReading(path);
            if (!path.endsWith('.partial')) return handle;
            const { close } = handle;
            return Object.assign(handle, {
              close: () => {
                afterCheck.aborted = true;
                close();
              },
            });
          },
        },
        { signal: afterCheck },
      ),
    ];

    expect(outcomes).toEqual([null, null, null]);
    expect(cacheEntries()).toEqual([]);
  });

  it('deletes a copy that was still being made', async () => {
    const copying = live.copyLiveSafetyBackup('safety', STAYS);
    const discarding = live.discardLiveSafetyBackupCopy();

    expect(await copying).not.toBeNull();
    await discarding;

    expect(cacheEntries()).toEqual([]);
  });

  it('never rejects and leaves an entry that is not its own', async () => {
    makeFolder(inCache('shared-backup'));
    writeBytes(inCache('shared-backup/notes.txt'), SAFETY_BYTES);
    await live.copyLiveSafetyBackup('safety', STAYS);

    await live.discardLiveSafetyBackupCopy();

    expect(cacheEntries()).toEqual(['shared-backup', 'shared-backup/notes.txt']);
    expect(JSON.stringify(jest.mocked(console.warn).mock.calls)).not.toContain(container().caches);
  });
});

describe('removeSharedBackups', () => {
  it('deletes finished and partial copies under every name ever used', () => {
    makeFolder(inCache('shared-backup'));
    SHARED_BACKUP_BASE_NAMES.forEach((name, index) => {
      const folder = inCache(`shared-backup/${index.toString(16).padStart(32, '0')}`);
      makeFolder(folder);
      writeBytes(`${folder}/${name}.zip`, SAFETY_BYTES);
      writeBytes(`${folder}/${name}.zip.partial`, SAFETY_BYTES);
    });

    removeSharedBackups(createExpoSupportDataFiles());

    expect(cacheEntries()).toEqual([]);
  });

  it('never follows a link: not the folder, a random folder or a file', async () => {
    const target = inDocuments('target');
    makeFolder(target);
    writeBytes(`${target}/${COPY_NAME}`, SAFETY_BYTES);
    makeLink(inCache('shared-backup'), target);
    const files = createExpoSupportDataFiles();
    expect(() => removeSharedBackups(files)).toThrow(
      expect.objectContaining({ reason: 'not-a-folder' }),
    );
    // Nor is anything written through it.
    await expect(copyWith({})).rejects.toMatchObject({ detail: { code: 'copy-failed' } });

    removeTree(inCache('shared-backup'));
    const own = inCache(`shared-backup/${'1'.repeat(32)}`);
    makeFolder(inCache('shared-backup'));
    makeFolder(own);
    makeLink(`${own}/${COPY_NAME}`, `${target}/${COPY_NAME}`);
    makeLink(inCache(`shared-backup/${'2'.repeat(32)}`), target);
    expect(() => removeSharedBackups(files)).toThrow(
      expect.objectContaining({ reason: 'unknown-entry' }),
    );

    expect(readBytesOf(`${target}/${COPY_NAME}`)).toEqual(SAFETY_BYTES);
  });
});

describe('finishedLiveSafetyBackups', () => {
  it('lists the intact ones only, the unfinished restore first', () => {
    expect(live.finishedLiveSafetyBackups()).toEqual(['safety']);

    writeBytes(inDocuments('backups/safety/pending.zip'), PENDING_BYTES);
    expect(live.finishedLiveSafetyBackups()).toEqual(['pending', 'safety']);

    removeTree(inDocuments('backups/safety/safety.zip'));
    writeBytes(inDocuments('backups/safety/safety.zip'), cutShortZip());
    expect(live.finishedLiveSafetyBackups()).toEqual(['pending']);
  });

  it('leaves out one it cannot read and never throws', () => {
    writeBytes(inDocuments('backups/safety/pending.zip'), PENDING_BYTES);
    removeTree(inDocuments('backups/safety/safety.zip'));
    makeLink(inDocuments('backups/safety/safety.zip'), inDocuments('backups/safety/pending.zip'));

    expect(live.finishedLiveSafetyBackups()).toEqual(['pending']);
    expect(console.warn).toHaveBeenCalled();
  });

  it('finds nothing without the folders', () => {
    removeTree(inDocuments('backups/safety'));
    expect(live.finishedLiveSafetyBackups()).toEqual([]);
    removeTree(inDocuments('backups'));
    expect(live.finishedLiveSafetyBackups()).toEqual([]);
  });
});

describe('kept-<ms>.zip (#443)', () => {
  const inSafety = (name: string): string => inDocuments(`backups/safety/${name}`);
  const KEPT_BYTES = storedZip({ files: ['photo/b.jpg'] });
  /** The names of what was reported; no report may hold a path. */
  const warned = (): string => JSON.stringify(jest.mocked(console.warn).mock.calls);

  afterEach(() => {
    container().beforeCall = () => undefined;
  });

  it('finds every intact one, the latest set aside first, after the other two', () => {
    writeBytes(inSafety('pending.zip'), PENDING_BYTES);
    writeBytes(inSafety('kept-999.zip'), KEPT_BYTES);
    writeBytes(inSafety('kept-1796083200000.zip'), KEPT_BYTES);
    writeBytes(inSafety('kept-1796083200001.zip'), KEPT_BYTES);
    writeBytes(inSafety('kept-1796083200002.zip'), cutShortZip());

    expect(live.finishedLiveSafetyBackups()).toEqual([
      'pending',
      'safety',
      { keptAt: 1796083200001 },
      { keptAt: 1796083200000 },
      { keptAt: 999 },
    ]);
  });

  it('finds one that is the only backup left', () => {
    removeTree(inSafety('safety.zip'));
    writeBytes(inSafety('kept-1000.zip'), KEPT_BYTES);

    expect(live.finishedLiveSafetyBackups()).toEqual([{ keptAt: 1000 }]);
  });

  it('finds the pending.zip that the cleanup set aside', () => {
    writeBytes(inSafety('pending.zip'), PENDING_BYTES);
    makeFolder(inDocuments('data'));

    const outcome = runLeftoverCleanup({
      files: createExpoLeftoverFiles(loadStoredFileStat),
      now: () => 1796083200000,
      reportError: () => undefined,
      snapshotWritesSettled: () => false,
    });

    expect(outcome).toBe('done');
    expect(live.finishedLiveSafetyBackups()).toEqual(['safety', { keptAt: 1796083200000 }]);
  });

  it('counts only a regular file with exactly that name', () => {
    writeBytes(inDocuments('elsewhere.zip'), KEPT_BYTES);
    makeLink(inSafety('kept-1.zip'), inDocuments('elsewhere.zip'));
    makeFolder(inSafety('kept-2.zip'));
    for (const name of [
      'kept-3.zip.partial',
      'kept-.zip',
      'kept-03.zip',
      'kept--3.zip',
      'kept-3a.zip',
      'kept-3 (1).zip',
      'my-kept-3.zip',
      'Kept-3.zip',
      'kept-3.ZIP',
      // Later than any date there is, so it could not even be shown.
      'kept-8640000000000001.zip',
    ]) {
      writeBytes(inSafety(name), KEPT_BYTES);
    }

    expect(live.finishedLiveSafetyBackups()).toEqual(['safety']);
    // The link is reported, without its path.
    expect(console.warn).toHaveBeenCalledTimes(1);
    expect(warned()).not.toContain('kept-');
  });

  it('keeps the others if the folder cannot be listed or one cannot be read', () => {
    writeBytes(inSafety('kept-1.zip'), KEPT_BYTES);
    writeBytes(inSafety('kept-2.zip'), KEPT_BYTES);
    const failAt = (failing: string): void => {
      container().beforeCall = (call) => {
        if (call === failing) throw new Error(`test: ${inSafety('kept-1.zip')}`);
      };
    };

    failAt('lstat kept-1.zip');
    expect(live.finishedLiveSafetyBackups()).toEqual(['safety', { keptAt: 2 }]);
    failAt('list safety');
    expect(live.finishedLiveSafetyBackups()).toEqual(['safety']);

    expect(console.warn).toHaveBeenCalledTimes(2);
    expect(warned()).not.toContain(container().documents);
  });

  it('shares a verified copy under its own name, only reads the original and deletes the copy', async () => {
    writeBytes(inSafety('kept-1.zip'), SAFETY_BYTES);
    writeBytes(inSafety('kept-2.zip'), KEPT_BYTES);
    const before = container().documentEntries();

    const path = await live.copyLiveSafetyBackup({ keptAt: 2 }, STAYS);

    if (path === null) throw new Error('test: no copy');
    expect(path.slice(container().caches.length + 1)).toMatch(
      /^shared-backup\/[0-9a-f]{32}\/Heimro-Sicherheits-Backup-beiseitegelegt\.zip$/,
    );
    expect(readBytesOf(path)).toEqual(KEPT_BYTES);
    await shareLiveSafetyBackupCopy(path, STAYS);
    expect(shareAsync).toHaveBeenCalledTimes(1);
    await live.discardLiveSafetyBackupCopy();
    expect(cacheEntries()).toEqual([]);
    expect(container().documentEntries()).toEqual(before);
    expect(readBytesOf(inSafety('kept-2.zip'))).toEqual(KEPT_BYTES);
  });

  it('never shares the original or copies through a link', async () => {
    writeBytes(inSafety('kept-1.zip'), KEPT_BYTES);
    makeLink(inSafety('kept-2.zip'), inSafety('kept-1.zip'));

    await expect(shareLiveSafetyBackupCopy(inSafety('kept-1.zip'), STAYS)).rejects.toMatchObject({
      code: 'zipNotShareable',
    });
    await expect(live.copyLiveSafetyBackup({ keptAt: 2 }, STAYS)).rejects.toMatchObject({
      detail: { code: 'copy-failed' },
    });
    expect(shareAsync).not.toHaveBeenCalled();
    expect(cacheEntries()).toEqual([]);
  });
});

describe('SHARED_BACKUP_BASE_NAMES', () => {
  it('still holds every name an app version ever wrote', () => {
    // Append-only: a name taken out of this list would leave its copies in the cache.
    expect(SHARED_BACKUP_BASE_NAMES).toEqual([
      'Heimro-Sicherheits-Backup',
      'Heimro-Sicherheits-Backup-unterbrochene-Wiederherstellung',
      'Heimro-Sicherheits-Backup-beiseitegelegt',
    ]);
  });

  it('holds the file name of every locale in plain ASCII, so the start deletes what it copies', () => {
    const languages = Object.keys(i18n.options.resources ?? {});
    expect(languages.length).toBeGreaterThan(0);
    for (const language of languages) {
      expect(SHARED_BACKUP_BASE_NAMES).toContain(
        i18n.getFixedT(language)('backup.safety.fileName'),
      );
      expect(SHARED_BACKUP_BASE_NAMES).toContain(
        i18n.getFixedT(language)('backup.safety.pendingFileName'),
      );
      expect(SHARED_BACKUP_BASE_NAMES).toContain(
        i18n.getFixedT(language)('backup.safety.keptFileName'),
      );
    }
    for (const name of SHARED_BACKUP_BASE_NAMES) expect(name).toMatch(/^[A-Za-z0-9][A-Za-z0-9-]*$/);
  });
});
