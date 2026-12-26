// The photo save as it is wired for the device (#293), over real files and real SQLite in a temp
// folder, with home-core's repository. Synthetic data only.
import { afterAll, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { EntityId } from '@nordbrise/home-core';

import { stripAndVerifyJpeg } from '../../../domain/photos/verified-jpeg';
import { appDataLock } from '../../../services/backup/data-lock';
import type { ReadyDataAccess } from '../../../services/data-access/data-access';
import { appFileSaveGuard } from '../../../services/files/file-save-guard';
import type { PhotoSave, PhotoSaveRequest } from '../../../services/photos/save-photo';
import { readBytesOf, type NodeContainer } from '../../../test-support/node-expo-platform';
import { syntheticJpeg } from '../../../test-support/synthetic-jpeg';

type Platform = typeof import('../../../test-support/node-expo-platform');

const mockCurrent: { container: NodeContainer | null } = { container: null };
const mockRandom = { next: 0 };

jest.mock('expo', () => {
  const actual = jest.requireActual<typeof import('expo')>('expo');
  return {
    ...actual,
    requireNativeModule: (name: string) => {
      if (name !== 'StoredFileStat' && name !== 'BackupExclusion') {
        return actual.requireNativeModule(name);
      }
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
jest.mock('expo-sqlite', () => {
  const platform = jest.requireActual<Platform>('../../../test-support/node-expo-platform');
  mockCurrent.container ??= platform.createNodeContainer();
  return platform.createNodeSqlite(mockCurrent.container);
});
// Not all the same: IDs of one millisecond differ only in these bytes.
jest.mock('expo-crypto', () => ({
  getRandomValues: (array: Uint8Array) => array.fill((mockRandom.next += 1)),
}));

const { liveDataAccess } = jest.requireActual<
  typeof import('../../../services/data-access/live-data-access')
>('../../../services/data-access/live-data-access');
const { openPhotoSaveOnDevice } = jest.requireActual<
  typeof import('../../../services/photos/expo-save-photo')
>('../../../services/photos/expo-save-photo');

const TAKEN_AT = 1_795_107_600_000;
const FREE = 9_000_000_000;

function container(): NodeContainer {
  if (mockCurrent.container === null) throw new Error('test: no container');
  return mockCurrent.container;
}

let access: ReadyDataAccess;
let request: PhotoSaveRequest;

function idOf(result: { readonly ok: boolean; readonly value?: { readonly id: EntityId } }) {
  if (result.value === undefined) throw new Error('test: the fixture was refused');
  return result.value.id;
}

const failedWith = (failure: string) => ({ kind: 'failed', failure, maybeSaved: false });
const storedPhotos = () => access.repositories.photo.listByProperty(request.propertyId);
const photoFiles = () =>
  container()
    .documentEntries()
    .filter((path) => path.startsWith('data/files/photo/'));

function openSave(over: Partial<PhotoSaveRequest> = {}): PhotoSave {
  const start = openPhotoSaveOnDevice({ ...request, ...over }, access);
  if (start.kind !== 'open') throw new Error(`expected an open save, got ${start.kind}`);
  return start.save;
}

beforeAll(() => {
  const live = liveDataAccess();
  if (live.kind !== 'ready') throw new Error('test: the database did not start');
  access = live;
  const size = { widthPx: 12, heightPx: 9 };
  const checked = stripAndVerifyJpeg(syntheticJpeg({ width: 12, height: 9 }), size);
  if (!checked.ok) throw new Error('synthetic JPEG did not verify');
  const { newId, repositories } = access;
  const propertyId = idOf(repositories.property.create(newId(), { name: 'Testhaus' }));
  const floorId = idOf(repositories.floor.create(newId(), { propertyId, name: 'Erdgeschoss' }));
  const roomId = idOf(repositories.room.create(newId(), { floorId, name: 'Küche' }));
  const wallId = idOf(repositories.wall.create(newId(), { roomId, name: 'Nordwand' }));
  request = {
    photo: { jpeg: checked.jpeg, takenAt: TAKEN_AT },
    propertyId,
    roomId,
    wallId,
    stage: 'shell',
    note: '  Leitung links ',
  };
});

beforeEach(() => {
  container().freeBytes = FREE;
  container().beforeCall = () => undefined;
});

afterAll(() => {
  for (const close of [...container().connections]) close();
  container().remove();
});

describe('openPhotoSaveOnDevice', () => {
  it('stores the file and a row that fits it, without the data lock', async () => {
    let saved: unknown;
    // Would never end if the save asked for the data lock.
    await appDataLock().runExclusive(
      async () => {
        saved = await openSave().save();
      },
      { blocksWrites: false },
    );

    const [photo] = storedPhotos();
    expect(saved).toEqual({ kind: 'saved', photoId: photo?.id });
    expect(photo).toMatchObject({
      propertyId: request.propertyId,
      roomId: request.roomId,
      wallId: request.wallId,
      filePath: `photo/${photo?.id}.jpg`,
      widthPx: 12,
      heightPx: 9,
      stage: 'shell',
      takenAt: TAKEN_AT,
      note: 'Leitung links',
    });
    expect(
      Array.from(readBytesOf(`${container().documents}/data/files/${photo?.filePath}`)),
    ).toEqual(Array.from(request.photo.jpeg.bytes));
  });

  it('stores no row for a failed sync, and one photo after the retry', async () => {
    const [rowsBefore, filesBefore] = [storedPhotos().length, photoFiles().length];
    container().beforeCall = (call) => {
      if (call.startsWith('sync ')) throw new Error('test: /secret/path');
    };
    const save = openSave();

    await expect(save.save()).resolves.toEqual(failedWith('file-not-written'));
    expect(storedPhotos()).toHaveLength(rowsBefore);

    container().beforeCall = () => undefined;
    await expect(save.save()).resolves.toMatchObject({ kind: 'saved' });
    expect(storedPhotos()).toHaveLength(rowsBefore + 1);
    // The file of the failed attempt stays for the orphan cleanup.
    expect(photoFiles()).toHaveLength(filesBefore + 2);
  });

  it('retries with the same file once blocked writes are free again', async () => {
    const [rowsBefore, filesBefore] = [storedPhotos().length, photoFiles().length];
    const save = openSave();

    await appDataLock().runExclusive(
      async () => {
        await expect(save.save()).resolves.toEqual(failedWith('writes-blocked'));
      },
      { blocksWrites: true },
    );

    await expect(save.save()).resolves.toMatchObject({ kind: 'saved' });
    expect(storedPhotos()).toHaveLength(rowsBefore + 1);
    expect(photoFiles()).toHaveLength(filesBefore + 1);
  });

  it('stores no row for a wall that belongs to another room', async () => {
    const rowsBefore = storedPhotos().length;
    const save = openSave({ roomId: null });

    await expect(save.save()).resolves.toEqual(failedWith('target-missing'));
    save.end();

    expect(storedPhotos()).toHaveLength(rowsBefore);
  });

  it('writes nothing while less than 200 MB are free', async () => {
    const filesBefore = photoFiles();
    container().freeBytes = 199_999_999;
    const save = openSave();

    await expect(save.save()).resolves.toEqual(failedWith('low-storage'));
    save.end();

    expect(photoFiles()).toEqual(filesBefore);
  });

  it('is refused while a restore holds the open-save guard of the app', () => {
    expect(appFileSaveGuard().startRestore()).toEqual({ started: true });
    try {
      expect(openPhotoSaveOnDevice(request, access)).toEqual({
        kind: 'refused',
        failure: 'restore-running',
      });
    } finally {
      appFileSaveGuard().finishRestore();
    }
  });
});
