// The save of a new document as it is wired for the device (#476), over real files and real SQLite
// in a temp folder, with home-core's repository. Synthetic data only.
import { afterAll, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { EntityId } from '@nordbrise/home-core';

import { stripAndVerifyJpeg, type VerifiedJpeg } from '../../../domain/photos/verified-jpeg';
import { appDataLock } from '../../../services/backup/data-lock';
import type { ReadyDataAccess } from '../../../services/data-access/data-access';
import type { NewDocumentDetails } from '../../../services/documents/save-new-document';
import { appFileSaveGuard } from '../../../services/files/file-save-guard';
import { readBytesOf, type NodeContainer } from '../../../test-support/node-expo-platform';
import { containsAscii, exif, syntheticJpeg, xmp } from '../../../test-support/synthetic-jpeg';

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
const { openNewDocumentSaveOnDevice } = jest.requireActual<
  typeof import('../../../services/documents/expo-save-new-document')
>('../../../services/documents/expo-save-new-document');

const DETAILS: NewDocumentDetails = { title: '  Rechnung Therme ', kind: 'invoice' };

let access: ReadyDataAccess;
let propertyId: EntityId;
let photo: VerifiedJpeg;

function container(): NodeContainer {
  if (mockCurrent.container === null) throw new Error('test: no container');
  return mockCurrent.container;
}

const storedDocuments = () => access.repositories.document.listByProperty(propertyId);
const documentFiles = () =>
  container()
    .documentEntries()
    .filter((path) => path.startsWith('data/files/document/'));
const openSave = () => {
  const start = openNewDocumentSaveOnDevice({ photo, propertyId }, access);
  if (start.kind !== 'open') throw new Error(`expected an open save, got ${start.kind}`);
  return start.save;
};

beforeAll(() => {
  const live = liveDataAccess();
  if (live.kind !== 'ready') throw new Error('test: the database did not start');
  access = live;
  const home = access.repositories.property.create(access.newId(), { name: 'Testhaus' });
  if (!home.ok) throw new Error('test: the fixture was refused');
  propertyId = home.value.id;
  // As the converter may hand it over: with GPS in EXIF and in XMP.
  const converted = syntheticJpeg({
    width: 12,
    height: 9,
    metadata: [exif({ orientation: 1, gps: true, thumbnail: true }), xmp()],
  });
  expect(containsAscii(converted, 'GPSLatitude')).toBe(true);
  const checked = stripAndVerifyJpeg(converted, { widthPx: 12, heightPx: 9 });
  if (!checked.ok) throw new Error('synthetic JPEG did not verify');
  photo = checked.jpeg;
});

beforeEach(() => {
  container().freeBytes = 9_000_000_000;
  container().beforeCall = () => undefined;
});

afterAll(() => {
  for (const close of [...container().connections]) close();
  container().remove();
});

describe('openNewDocumentSaveOnDevice', () => {
  it('stores the photo without EXIF or GPS, and a row that fits it', async () => {
    const saved = await openSave().save(DETAILS);

    const [document] = storedDocuments();
    expect(saved).toEqual({ kind: 'saved', documentId: document?.id });
    expect(document).toMatchObject({
      propertyId,
      title: 'Rechnung Therme',
      kind: 'invoice',
      filePath: `document/${document?.id}.jpg`,
      fileType: 'image',
    });
    const stored = readBytesOf(`${container().documents}/data/files/${document?.filePath}`);
    expect(Array.from(stored)).toEqual(Array.from(photo.bytes));
    for (const gone of ['Exif', 'GPSLatitude', 'http://ns.adobe.com/xap']) {
      expect(containsAscii(stored, gone)).toBe(false);
    }
  });

  it('stores no document for a failed sync, and one after the retry', async () => {
    const rowsBefore = storedDocuments().length;
    container().beforeCall = (call) => {
      if (call.startsWith('sync ')) throw new Error('test: /secret/path');
    };
    const save = openSave();

    await expect(save.save(DETAILS)).resolves.toEqual({
      kind: 'failed',
      failure: 'file-not-written',
      maybeSaved: false,
    });
    expect(storedDocuments()).toHaveLength(rowsBefore);

    container().beforeCall = () => undefined;
    await expect(save.save(DETAILS)).resolves.toMatchObject({ kind: 'saved' });
    expect(storedDocuments()).toHaveLength(rowsBefore + 1);
  });

  it('retries with the same file once blocked writes are free again', async () => {
    const [rowsBefore, filesBefore] = [storedDocuments().length, documentFiles().length];
    const save = openSave();

    await appDataLock().runExclusive(
      async () => {
        await expect(save.save(DETAILS)).resolves.toMatchObject({ failure: 'writes-blocked' });
      },
      { blocksWrites: true },
    );

    await expect(save.save(DETAILS)).resolves.toMatchObject({ kind: 'saved' });
    expect(storedDocuments()).toHaveLength(rowsBefore + 1);
    expect(documentFiles()).toHaveLength(filesBefore + 1);
  });

  it('keeps the photo for another choice when the contact is not there', async () => {
    const rowsBefore = storedDocuments().length;
    const save = openSave();

    await expect(save.save({ ...DETAILS, contactId: access.newId() })).resolves.toEqual({
      kind: 'failed',
      failure: 'target-missing',
      maybeSaved: false,
    });
    await expect(save.save({ ...DETAILS, contactId: null })).resolves.toMatchObject({
      kind: 'saved',
    });

    expect(storedDocuments()).toHaveLength(rowsBefore + 1);
  });

  it('holds the open-save guard of the app, which photos and the restore use', () => {
    const save = openSave();
    expect(appFileSaveGuard().startRestore()).toEqual({ started: false, reason: 'save-open' });
    save.end();

    expect(appFileSaveGuard().startRestore()).toEqual({ started: true });
    try {
      expect(openNewDocumentSaveOnDevice({ photo, propertyId }, access)).toEqual({
        kind: 'refused',
        failure: 'restore-running',
      });
    } finally {
      appFileSaveGuard().finishRestore();
    }
  });
});
