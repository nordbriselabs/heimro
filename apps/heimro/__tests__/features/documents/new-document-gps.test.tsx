// A document photo with GPS data on its whole way (#476): from the gallery and from the camera
// through the real route, the real photo pipeline, the real save and home-core's repository, over
// real files and real SQLite in a temp folder. Only what the platform does is scripted, and its image
// library keeps the GPS data, so nothing but the app's own step can remove it. Synthetic data only.
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, jest } from '@jest/globals';
import type { EntityId } from '@nordbrise/home-core';
import { Stack } from 'expo-router';
import { fireEvent, renderRouter, screen } from 'expo-router/testing-library';
import { AccessibilityInfo } from 'react-native';

import type { ReadyDataAccess } from '../../../services/data-access/data-access';
import { cameraGetsReady, takePicture } from '../../../test-support/fake-camera-view';
import {
  makeFolder,
  readBytesOf,
  writeBytes,
  type NodeContainer,
} from '../../../test-support/node-expo-platform';
import { containsAscii, exif, syntheticJpeg, xmp } from '../../../test-support/synthetic-jpeg';

type Platform = typeof import('../../../test-support/node-expo-platform');
type SyntheticJpeg = typeof import('../../../test-support/synthetic-jpeg');

const mockCurrent: { container: NodeContainer | null } = { container: null };
const mockRandom = { next: 0 };
const mockPick = jest.fn<() => Promise<unknown>>();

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
jest.mock('expo-crypto', () => ({
  // Not all the same: IDs of one millisecond differ only in these bytes.
  getRandomValues: (array: Uint8Array) => array.fill((mockRandom.next += 1)),
  randomUUID: () => {
    mockRandom.next += 1;
    return `3b241101-e2bb-4255-8caf-${String(mockRandom.next).padStart(12, '0')}`;
  },
}));
jest.mock('expo-camera', () => ({
  Camera: {
    getCameraPermissionsAsync: () => Promise.resolve({ granted: true, canAskAgain: true }),
  },
  CameraView: jest.requireActual<typeof import('../../../test-support/fake-camera-view')>(
    '../../../test-support/fake-camera-view',
  ).FakeCameraView,
}));
jest.mock('expo-image-picker', () => ({
  launchImageLibraryAsync: () => mockPick(),
  UIImagePickerPreferredAssetRepresentationMode: { Current: 'current' },
}));
// Decodes a photo of 40 × 30, and writes what it is asked for with GPS data in EXIF and in XMP.
jest.mock('expo-image-manipulator', () => {
  const platform = jest.requireActual<Platform>('../../../test-support/node-expo-platform');
  const jpeg = jest.requireActual<SyntheticJpeg>('../../../test-support/synthetic-jpeg');
  const imageOf = (width: number, height: number) => ({
    width,
    height,
    release: () => undefined,
    saveAsync: async () => {
      if (mockCurrent.container === null) throw new Error('test: no container');
      mockRandom.next += 1;
      const path = `${mockCurrent.container.caches}/ImageManipulator/${mockRandom.next}.jpg`;
      const metadata = [jpeg.exif({ orientation: 1, gps: true, thumbnail: true }), jpeg.xmp()];
      platform.writeBytes(path, jpeg.syntheticJpeg({ width, height, metadata }));
      return { uri: `file://${path}` };
    },
  });
  return {
    SaveFormat: { JPEG: 'jpeg' },
    ImageManipulator: {
      manipulate: () => {
        let size = { width: 40, height: 30 };
        return {
          flip: () => undefined,
          rotate: () => undefined,
          resize: (next: typeof size) => {
            size = next;
          },
          renderAsync: async () => imageOf(size.width, size.height),
          release: () => undefined,
        };
      },
    },
  };
});

const { liveDataAccess } = jest.requireActual<
  typeof import('../../../services/data-access/live-data-access')
>('../../../services/data-access/live-data-access');
const { DataAccessProvider } = jest.requireActual<
  typeof import('../../../services/data-access/data-access-context')
>('../../../services/data-access/data-access-context');
const { default: NewDocumentRoute } = jest.requireActual<
  typeof import('../../../app/(tabs)/(home,documents)/documents/document/new')
>('../../../app/(tabs)/(home,documents)/documents/document/new');
const { default: DocumentsTab } = jest.requireActual<
  typeof import('../../../app/(tabs)/(documents)/documents/index')
>('../../../app/(tabs)/(documents)/documents/index');

const NAME = 'IMG_0815';
const LEVELS = ['log', 'info', 'warn', 'error', 'debug'] as const;

let access: ReadyDataAccess;
let propertyId: EntityId;
let logged: unknown[][];

function container(): NodeContainer {
  if (mockCurrent.container === null) throw new Error('test: no container');
  return mockCurrent.container;
}

const press = (name: string) => fireEvent.press(screen.getByRole('button', { name }));
const cacheFiles = () =>
  container()
    .cacheEntries()
    .filter((path) => path.endsWith('.jpg'));

/** Puts a photo with GPS data where the library `folder` leaves it, and returns its URI. */
function originalIn(folder: 'ImagePicker' | 'Camera'): string {
  const bytes = syntheticJpeg({
    width: 40,
    height: 30,
    metadata: [exif({ orientation: 1, gps: true }), xmp()],
  });
  expect(containsAscii(bytes, 'GPSLatitude')).toBe(true);
  const path = `${container().caches}/${folder}/${NAME}.jpg`;
  writeBytes(path, bytes);
  return `file://${path}`;
}

/** What the libraries hand over next to the file: the place as numbers, too. */
const EXIF = { Orientation: 1, GPSLatitude: 51.17, GPSLongitude: 10.45 };

beforeAll(() => {
  const live = liveDataAccess();
  if (live.kind !== 'ready') throw new Error('test: the database did not start');
  access = live;
  const home = access.repositories.property.create(access.newId(), { name: 'Testhaus' });
  if (!home.ok) throw new Error('test: the fixture was refused');
  propertyId = home.value.id;
  for (const folder of ['ImagePicker', 'Camera', 'ImageManipulator']) {
    makeFolder(`${container().caches}/${folder}`);
  }
});

beforeEach(() => {
  logged = [];
  for (const level of LEVELS) {
    jest.spyOn(console, level).mockImplementation((...args: unknown[]) => void logged.push(args));
  }
  jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
});

afterAll(() => {
  for (const close of [...container().connections]) close();
  container().remove();
});

const fromGallery = async (): Promise<void> => {
  mockPick.mockResolvedValue({
    canceled: false,
    assets: [{ uri: originalIn('ImagePicker'), mimeType: 'image/jpeg', exif: EXIF }],
  });
  await press('Foto aus der Galerie');
};
const fromCamera = async (): Promise<void> => {
  takePicture.mockResolvedValue({
    uri: originalIn('Camera'),
    width: 40,
    height: 30,
    format: 'jpg',
    exif: EXIF,
  });
  await press('Foto aufnehmen');
  await screen.findByRole('image', { name: 'Kamerabild' });
  await cameraGetsReady();
  await press('Auslösen');
};

it.each([
  ['the gallery', 'Rechnung Galerie', fromGallery],
  ['the camera', 'Rechnung Kamera', fromCamera],
])('a photo with GPS data from %s is stored without them', async (_source, title, takeIt) => {
  const Layout = () => (
    <DataAccessProvider value={access}>
      <Stack />
    </DataAccessProvider>
  );
  const view = await renderRouter(
    {
      _layout: Layout,
      index: () => null,
      'documents/index': DocumentsTab,
      'documents/document/new': NewDocumentRoute,
    },
    { initialUrl: '/documents' },
  );
  await press('Dokument hinzufügen');
  await takeIt();

  const preview = await screen.findByRole('image', { name: 'Foto des Dokuments' });
  // The original and every file on the way are gone before the user fills in anything.
  expect(cacheFiles()).toEqual([]);
  expect(view.getSearchParams()).toEqual({ propertyId });
  const [, shown = ''] = String(preview.props.source.uri).split(',');
  await fireEvent.changeText(screen.getByLabelText('Titel'), title);
  await press('Speichern');
  await screen.findByRole('button', { name: new RegExp(`^${title}, `) });

  const document = access.repositories.document
    .listByProperty(propertyId)
    .find((one) => one.title === title);
  if (document === undefined) throw new Error('test: no document');
  expect(document).toMatchObject({
    filePath: `document/${document.id}.jpg`,
    fileType: 'image',
    date: null,
  });
  const stored = readBytesOf(`${container().documents}/data/files/${document.filePath}`);
  expect(Array.from(stored.subarray(0, 2))).toEqual([0xff, 0xd8]);
  for (const gone of ['Exif', 'GPSLatitude', 'http://ns.adobe.com/xap']) {
    expect(containsAscii(stored, gone)).toBe(false);
  }
  // The preview showed these very bytes.
  expect(shown).toHaveLength(Math.ceil(stored.length / 3) * 4);
  const log = JSON.stringify(logged);
  for (const secret of [NAME, 'file://', 'GPS', 'base64', document.filePath]) {
    expect(log).not.toContain(secret);
  }
});
