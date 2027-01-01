// The camera button of the overview (#297) with the real overview, camera step and save step, over
// home-core's real repositories on SQLite in a temp folder and in the app's real tabs and Home
// stack. Only the camera, the pipeline and the photo's file are fakes. What every capture shares is
// tested on the wall page (`photo-capture.test.tsx`, `camera-step.test.tsx`). Synthetic data only.
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';
import { STORAGE_RESERVE_BYTES, type EntityId } from '@nordbrise/home-core';
import { router, useLocalSearchParams } from 'expo-router';
import { act, fireEvent, renderRouter, screen, waitFor } from 'expo-router/testing-library';
import { useState } from 'react';
import { AccessibilityInfo, Text, TextInput } from 'react-native';

import { stripAndVerifyJpeg } from '../../../domain/photos/verified-jpeg';
import { jpegDataUri } from '../../../features/documents/jpeg-data-uri';
import { requestNewPhoto } from '../../../features/photos/new-photo-request';
import type { PhotoCaptureService } from '../../../features/photos/use-photo-capture';
import type { DataAccess, ReadyDataAccess } from '../../../services/data-access/data-access';
import { appFileSaveGuard, createFileSaveGuard } from '../../../services/files/file-save-guard';
import { createCaptureLock } from '../../../services/photos/capture-lock';
import type { CameraPermission } from '../../../services/photos/device-camera';
import type { CapturedImage, PhotoProcessingResult } from '../../../services/photos/photo-pipeline';
import type { PendingPhoto } from '../../../services/photos/pick-photo';
import { openPhotoSave } from '../../../services/photos/save-photo';
import { spyOnAlert, type AlertSpy } from '../../../test-support/alert-spy';
import { cameraGetsReady, camerasOn, takePicture } from '../../../test-support/fake-camera-view';
import { createFakeFileStat } from '../../../test-support/fake-file-stat';
import { createFakeFileSync } from '../../../test-support/fake-file-sync';
import { createFakeStoredFileWrites } from '../../../test-support/fake-stored-file-writes';
import type { NodeContainer } from '../../../test-support/node-expo-platform';
import { syntheticJpeg } from '../../../test-support/synthetic-jpeg';

type Platform = typeof import('../../../test-support/node-expo-platform');

const mockCurrent: { container: NodeContainer | null } = { container: null };
const mockRandom = { next: 0 };
/** The device's processing phase: what removes the copy of a photo that no screen gets. */
const mockProcessOnDevice = jest.fn<(image: CapturedImage) => Promise<PhotoProcessingResult>>();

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
jest.mock('../../../services/photos/expo-photo-pipeline', () => ({
  processCapturedPhotoOnDevice: (image: CapturedImage) => mockProcessOnDevice(image),
}));
jest.mock('expo-camera', () => ({
  CameraView: jest.requireActual<typeof import('../../../test-support/fake-camera-view')>(
    '../../../test-support/fake-camera-view',
  ).FakeCameraView,
}));

const { liveDataAccess } = jest.requireActual<
  typeof import('../../../services/data-access/live-data-access')
>('../../../services/data-access/live-data-access');
const { DataAccessProvider } = jest.requireActual<
  typeof import('../../../services/data-access/data-access-context')
>('../../../services/data-access/data-access-context');
const { default: TabLayout } = jest.requireActual<typeof import('../../../app/(tabs)/_layout')>(
  '../../../app/(tabs)/_layout',
);
const HomeStackLayout = jest.requireActual<typeof import('../../../app/(tabs)/(home)/_layout')>(
  '../../../app/(tabs)/(home)/_layout',
);
const { default: DocumentsStackLayout } = jest.requireActual<
  typeof import('../../../app/(tabs)/(documents)/_layout')
>('../../../app/(tabs)/(documents)/_layout');
const { default: HomeRoute } = jest.requireActual<
  typeof import('../../../app/(tabs)/(home)/index')
>('../../../app/(tabs)/(home)/index');
const { default: CreateFloorRoute } = jest.requireActual<
  typeof import('../../../app/(tabs)/(home)/floor/new')
>('../../../app/(tabs)/(home)/floor/new');
const { NewPhotoScreen } = jest.requireActual<
  typeof import('../../../features/photos/new-photo-screen')
>('../../../features/photos/new-photo-screen');
const { WallDetailScreen } = jest.requireActual<
  typeof import('../../../features/walls/wall-detail-screen')
>('../../../features/walls/wall-detail-screen');

const TAKEN_AT = 1_763_812_800_000;
const SIZE = { widthPx: 12, heightPx: 9 };
const CHECKED = stripAndVerifyJpeg(syntheticJpeg({ width: 12, height: 9 }), SIZE);
if (!CHECKED.ok) throw new Error('synthetic JPEG did not verify');
const PHOTO = { jpeg: CHECKED.jpeg, takenAt: TAKEN_AT };
const BUTTON = 'Foto aufnehmen';

let access: ReadyDataAccess;
let alert: AlertSpy;

function valueOf<Value>(result: { readonly ok: boolean; readonly value?: Value }): Value {
  if (result.value === undefined) throw new Error('test: the fixture was refused');
  return result.value;
}

/** A home with the walls "Nordwand" and "Südwand"; the last photo is one of "Nordwand". */
function homeWithLastUsedWall() {
  const { property, floor, room, wall, photo } = access.repositories;
  const { newId } = access;
  const home = valueOf(property.create(newId(), { name: 'Testhaus' }));
  const ground = valueOf(floor.create(newId(), { propertyId: home.id, name: 'Erdgeschoss' }));
  const kitchen = valueOf(room.create(newId(), { floorId: ground.id, name: 'Küche' }));
  const north = valueOf(wall.create(newId(), { roomId: kitchen.id, name: 'Nordwand' }));
  const south = valueOf(wall.create(newId(), { roomId: kitchen.id, name: 'Südwand' }));
  const id = newId();
  valueOf(
    photo.create(id, {
      ...SIZE,
      propertyId: home.id,
      roomId: kitchen.id,
      wallId: north.id,
      filePath: `photo/${id}.jpg`,
      stage: 'shell',
      takenAt: TAKEN_AT,
      note: null,
    }),
  );
  return { north, south };
}

const photosOf = (wallId: EntityId) => access.repositories.photo.listByWall(wallId);

function createDevice(permission: CameraPermission = 'granted') {
  const tree = createFakeFileStat();
  tree.addDirectory('/doc/data/files');
  const writes = createFakeStoredFileWrites(tree);
  const sync = createFakeFileSync();
  const guard = createFileSaveGuard();
  const lock = createCaptureLock();
  const pick = jest.fn<PhotoCaptureService['pick']>().mockResolvedValue({
    kind: 'picked',
    image: { source: 'gallery', uri: 'file:///synthetic.jpg' },
  });
  const readPermission = jest
    .fn<PhotoCaptureService['camera']['readPermission']>()
    .mockResolvedValue(permission);
  const service: PhotoCaptureService = {
    pick,
    camera: {
      readPermission,
      requestPermission: () => Promise.resolve(permission),
      openAppSettings: () => Promise.resolve(true),
      freeStorage: () => STORAGE_RESERVE_BYTES,
      mayShoot: () => Promise.resolve(),
    },
    process: () => Promise.resolve({ ok: true, photo: PHOTO }),
    discard: () => Promise.resolve(),
    contactSupport: () => Promise.resolve(),
    openSave: (request, from) =>
      openPhotoSave(request, {
        guard,
        lock,
        files: {
          dataDirectory: '/doc/data',
          loadFileStat: () => tree,
          loadFileSync: () => sync,
          writes,
        },
        availableDiskSpace: () => STORAGE_RESERVE_BYTES,
        photos: from.repositories.photo,
        newId: from.newId,
      }),
    openStorageSettings: null,
    seenAppErrors: new Set(),
  };
  return { service, sync, pick, readPermission };
}

/** A page of the Documents tab with input. */
function DocumentsPage() {
  const [typed, setTyped] = useState('');
  return (
    <TextInput accessibilityLabel="Synthetisches Feld" value={typed} onChangeText={setTyped} />
  );
}

/** Opens the app at `initialUrl`; "Mehr" is another tab. */
async function openApp(device = createDevice(), initialUrl = '/', data: DataAccess = access) {
  function WallRoute() {
    const { wallId } = useLocalSearchParams<{ wallId: string }>();
    return (
      <WallDetailScreen wallId={wallId} resolveUri={() => null} photoCapture={device.service} />
    );
  }
  return renderRouter(
    {
      _layout: () => (
        <DataAccessProvider value={data}>
          <TabLayout />
        </DataAccessProvider>
      ),
      '(home)/_layout': HomeStackLayout,
      '(home)/index': HomeRoute,
      '(home)/floor/new': CreateFloorRoute,
      '(home)/photo/new': () => <NewPhotoScreen service={device.service} />,
      '(home)/wall/[wallId]': WallRoute,
      search: () => <Text>Suche-Seite</Text>,
      '(documents)/_layout': DocumentsStackLayout,
      '(documents)/documents/index': DocumentsPage,
      more: () => <Text>Mehr-Seite</Text>,
    },
    { initialUrl },
  );
}

const button = (name: string) => screen.getByRole('button', { name });
const press = async (name: string) => {
  await fireEvent.press(button(name));
};

async function cameraIsOn(): Promise<void> {
  await waitFor(() => expect(camerasOn()).toBe(1));
  await cameraGetsReady();
}

/** From the overview to the save step, which starts with the last used wall. */
async function takePhoto(tap = press): Promise<void> {
  await tap(BUTTON);
  await cameraIsOn();
  await tap('Auslösen');
  expect(await screen.findByText('Wand: Nordwand')).toBeOnTheScreen();
}

beforeAll(() => {
  const live = liveDataAccess();
  if (live.kind !== 'ready') throw new Error('test: the database did not start');
  access = live;
});

beforeEach(() => {
  alert = spyOnAlert();
  jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => undefined);
  mockProcessOnDevice.mockReset().mockResolvedValue({ ok: true, photo: PHOTO });
  takePicture.mockReset();
  takePicture.mockResolvedValue({
    uri: 'file:///cache/Camera/synthetic.jpg',
    width: 12,
    height: 9,
    format: 'jpg',
  });
});

afterEach(() => {
  jest.restoreAllMocks();
  for (const { id } of access.repositories.property.list()) {
    access.repositories.trash.moveToTrash({ entity: 'property', id });
  }
});

afterAll(() => {
  const { container } = mockCurrent;
  for (const close of [...(container?.connections ?? [])]) close();
  container?.remove();
});

describe('the camera button of the overview', () => {
  it('takes at most 4 taps from the start to the photo at the last used wall (A-F2-1)', async () => {
    const { north } = homeWithLastUsedWall();
    const view = await openApp();
    let taps = 0;
    const tap = async (name: string) => {
      taps += 1;
      await press(name);
    };

    await takePhoto(tap);
    await tap('Speichern');
    await waitFor(() => expect(photosOf(north.id)).toHaveLength(2));

    expect(taps).toBeLessThanOrEqual(4);
    // The user sees where the photo is, and back leads to the overview, not to the camera.
    await waitFor(() => expect(view.getPathname()).toBe(`/wall/${north.id}`));
    expect(screen.getByRole('header', { name: 'Vor dem Verputzen, 1 Foto' })).toBeOnTheScreen();
    await act(async () => router.back());
    expect(view.getPathname()).toBe('/');
    expect(screen.getByRole('header', { name: 'Erdgeschoss' })).toBeOnTheScreen();
    expect(alert.shown()).toEqual([]);
  });

  it('shows the photo at the wall the user chose instead', async () => {
    const { south } = homeWithLastUsedWall();
    const view = await openApp();
    await takePhoto();

    await press('Andere Wand wählen');
    await fireEvent.press(screen.getByRole('radio', { name: 'Südwand' }));
    await press('Speichern');

    await waitFor(() => expect(view.getPathname()).toBe(`/wall/${south.id}`));
    expect(photosOf(south.id)).toHaveLength(1);
  });

  it('offers the gallery without the camera permission', async () => {
    const { north } = homeWithLastUsedWall();
    const device = createDevice('denied');
    const view = await openApp(device);

    await press(BUTTON);
    await fireEvent.press(await screen.findByRole('button', { name: 'Foto aus der Galerie' }));
    expect(await screen.findByText('Wand: Nordwand')).toBeOnTheScreen();
    await press('Speichern');

    await waitFor(() => expect(view.getPathname()).toBe(`/wall/${north.id}`));
    expect(device.pick).toHaveBeenCalledTimes(1);
    expect(photosOf(north.id)).toHaveLength(2);
  });

  it('waits for the gallery, and goes back to the overview without a photo', async () => {
    homeWithLastUsedWall();
    const device = createDevice('denied');
    let cancel: () => void = () => undefined;
    device.pick.mockReturnValue(
      new Promise((resolve) => {
        cancel = () => resolve({ kind: 'canceled' });
      }),
    );
    const view = await openApp(device);
    await press(BUTTON);
    await fireEvent.press(await screen.findByRole('button', { name: 'Foto aus der Galerie' }));
    expect(screen.getByText('Warten auf das Foto …')).toBeOnTheScreen();

    await act(async () => cancel());

    await waitFor(() => expect(view.getPathname()).toBe('/'));
  });

  it('goes back to the overview with "Abbrechen", and opens the camera again', async () => {
    homeWithLastUsedWall();
    const view = await openApp();
    await press(BUTTON);
    await cameraIsOn();

    await press('Abbrechen');

    await waitFor(() => expect(view.getPathname()).toBe('/'));
    expect(camerasOn()).toBe(0);
    expect(alert.shown()).toEqual([]);
    await press(BUTTON);
    await cameraIsOn();
  });

  it('asks before back drops the photo', async () => {
    const { north } = homeWithLastUsedWall();
    const view = await openApp();
    await takePhoto();

    await act(async () => router.back());
    expect(alert.last().title).toBe('Foto verwerfen?');
    await alert.press('Behalten');
    expect(screen.getByText('Wand: Nordwand')).toBeOnTheScreen();
    await act(async () => router.back());
    await alert.press('Verwerfen');

    await waitFor(() => expect(view.getPathname()).toBe('/'));
    expect(photosOf(north.id)).toHaveLength(1);
  });

  it('leaves another tab in front when the save ends there', async () => {
    const { north } = homeWithLastUsedWall();
    const device = createDevice();
    const view = await openApp(device);
    await takePhoto();
    const held = device.sync.holdNext();
    await press('Speichern');
    await act(() => held.called);
    await press('Mehr');

    await act(async () => held.resolve());
    await waitFor(() => expect(photosOf(north.id)).toHaveLength(2));
    expect(view.getPathname()).toBe('/more');
    await press('Home');

    await waitFor(() => expect(view.getPathname()).toBe(`/wall/${north.id}`));
  });

  it('opens one camera for a double tap', async () => {
    homeWithLastUsedWall();
    const view = await openApp();
    const tap = button(BUTTON).props.onClick as (event: object) => void;

    await act(async () => {
      tap({});
      tap({});
      await Promise.resolve();
    });

    await cameraIsOn();
    await press('Abbrechen');
    await waitFor(() => expect(view.getPathname()).toBe('/'));
    expect(camerasOn()).toBe(0);
  });
});

describe('the onboarding (#298)', () => {
  /** Creates the home "Testhaus" with a template of the onboarding's form. */
  async function createHome(template: RegExp): Promise<void> {
    await fireEvent.changeText(screen.getByLabelText('Name'), 'Testhaus');
    await fireEvent.press(screen.getByRole('radio', { name: template }));
    await press('Zuhause anlegen');
    expect(screen.getByRole('header', { name: 'Erster Raum' })).toBeOnTheScreen();
  }

  const homes = () => access.repositories.property.list();
  const floorsOf = (propertyId: EntityId) =>
    access.repositories.floor.listByProperty(propertyId).map(({ id, name }) => ({
      name,
      rooms: access.repositories.room.listByFloor(id),
    }));
  /** The one room of the one home. */
  function onlyRoom() {
    const rooms = homes()
      .flatMap(({ id }) => floorsOf(id))
      .flatMap((floor) => floor.rooms);
    expect(rooms).toHaveLength(1);
    return rooms[0]!;
  }

  it('leads from the home over the first room into the camera, and to a wall in that room', async () => {
    const device = createDevice();
    const view = await openApp(device);
    await createHome(/^Einfamilienhaus/);
    // The permission is not asked for before the camera opens.
    expect(device.readPermission).not.toHaveBeenCalled();

    await press('Küche');
    await cameraIsOn();
    expect(view.getPathname()).toBe('/photo/new');
    const kitchen = onlyRoom();
    await press('Auslösen');
    // One tap on a suggestion makes the wall in the new room and chooses it.
    await fireEvent.press(await screen.findByRole('button', { name: 'Ostwand' }));
    expect(screen.getByText('Wand: Ostwand')).toBeOnTheScreen();
    await press('Speichern');

    const [wall] = access.repositories.wall.listByRoom(kitchen.id);
    await waitFor(() => expect(view.getPathname()).toBe(`/wall/${wall?.id}`));
    expect(photosOf(wall!.id)).toHaveLength(1);
    await act(async () => router.back());
    expect(button('Küche')).toBeOnTheScreen();
    expect(button(BUTTON)).toBeOnTheScreen();
  });

  it('creates a floor first in a home without floors, and comes back to the step', async () => {
    const view = await openApp();
    await createHome(/^Leer/);

    await press('Geschoss anlegen');
    expect(view.getPathname()).toBe('/floor/new');
    await press('Erdgeschoss');
    expect(view.getPathname()).toBe('/');
    await press('Bad');

    await cameraIsOn();
    expect(onlyRoom().name).toBe('Bad');
  });

  it('shows the overview after skipping the room, also of a home without floors', async () => {
    await openApp();
    await createHome(/^Leer/);

    await press('Überspringen');

    expect(screen.getByRole('header', { name: 'Testhaus' })).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: 'Noch keine Geschosse' })).toBeOnTheScreen();
  });

  it('keeps the room when the camera is given up, and does not ask for it again', async () => {
    const view = await openApp();
    await createHome(/^Wohnung/);
    await press('Küche');
    await cameraIsOn();

    await press('Abbrechen');

    await waitFor(() => expect(view.getPathname()).toBe('/'));
    expect(screen.queryByRole('header', { name: 'Erster Raum' })).toBeNull();
    expect(button('Küche')).toBeOnTheScreen();
    expect(onlyRoom().name).toBe('Küche');
  });

  it('goes on with the gallery without the camera permission, in the new room', async () => {
    await openApp(createDevice('denied'));
    await createHome(/^Wohnung/);
    await press('Küche');

    await fireEvent.press(await screen.findByRole('button', { name: 'Foto aus der Galerie' }));

    expect(await screen.findByRole('button', { name: 'Nordwand' })).toBeOnTheScreen();
    expect(button('Raum: Küche, Wohnung')).toBeOnTheScreen();
  });

  it('shows the overview on the next start, with what was saved', async () => {
    const view = await openApp();
    await createHome(/^Einfamilienhaus/);

    await view.unmount();
    await openApp();

    expect(screen.queryByRole('header', { name: 'Erster Raum' })).toBeNull();
    expect(screen.getByRole('header', { name: 'Testhaus' })).toBeOnTheScreen();
    expect(homes()).toHaveLength(1);
  });

  it('keeps a typed name while another tab is open, even if the home cannot be read', async () => {
    await openApp();
    await createHome(/^Wohnung/);
    await fireEvent.changeText(screen.getByLabelText('Eigener Name'), 'Werkstatt');

    await press('Mehr');
    const list = jest.spyOn(access.repositories.property, 'list').mockImplementation(() => {
      throw new Error('synthetic');
    });
    await press('Home');

    expect(screen.getByLabelText('Eigener Name').props.value).toBe('Werkstatt');
    list.mockRestore();
  });

  it('says that the read failed after "Geschoss anlegen", and goes on after a retry (#644)', async () => {
    const view = await openApp();
    await createHome(/^Leer/);
    await press('Geschoss anlegen');
    const list = jest.spyOn(access.repositories.property, 'list').mockImplementation(() => {
      throw new Error('synthetic');
    });
    await press('Erdgeschoss');
    expect(view.getPathname()).toBe('/');

    // Not the step as it was: it would say that there is no floor.
    expect(screen.queryByRole('header', { name: 'Erster Raum' })).toBeNull();
    expect(button('Erneut versuchen')).toBeOnTheScreen();
    list.mockRestore();
    await press('Erneut versuchen');

    expect(screen.getByRole('header', { name: 'Erster Raum' })).toBeOnTheScreen();
    await press('Bad');
    await cameraIsOn();
    expect(onlyRoom().name).toBe('Bad');
  });

  it('gives way to an older home that was restored while the step was open', async () => {
    const { property, floor, trash } = access.repositories;
    const older = valueOf(property.create(access.newId(), { name: 'Altes Haus' }));
    valueOf(floor.create(access.newId(), { propertyId: older.id, name: 'Dachboden' }));
    const root = { entity: 'property', id: older.id } as const;
    trash.moveToTrash(root);
    await openApp();
    await createHome(/^Wohnung/);
    await fireEvent.changeText(screen.getByLabelText('Eigener Name'), 'Werkstatt');

    await press('Mehr');
    trash.restore(root);
    await press('Home');

    // A room made now would belong to a home the overview does not show.
    expect(screen.queryByRole('header', { name: 'Erster Raum' })).toBeNull();
    expect(screen.getByRole('header', { name: 'Altes Haus' })).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: 'Dachboden' })).toBeOnTheScreen();
  });

  // The failed read between the two homes is what the step must not survive (#648).
  it.each([
    ['the retry', () => press('Erneut versuchen')],
    [
      'coming back to the tab',
      async () => {
        await press('Mehr');
        await press('Home');
      },
    ],
  ])('stays over when %s reads another home after a failed read', async (_name, readAgain) => {
    const { property, trash } = access.repositories;
    const older = valueOf(property.create(access.newId(), { name: 'Altes Haus' }));
    const root = { entity: 'property', id: older.id } as const;
    trash.moveToTrash(root);
    await openApp();
    // Without a floor the step has no input, so a failed read shows its message (#644).
    await createHome(/^Leer/);

    await press('Mehr');
    trash.restore(root);
    const list = jest.spyOn(property, 'list').mockImplementation(() => {
      throw new Error('synthetic');
    });
    await press('Home');
    list.mockRestore();
    await readAgain();
    expect(screen.getByRole('header', { name: 'Altes Haus' })).toBeOnTheScreen();

    // The new home is the one shown again, but its step is over.
    await press('Mehr');
    trash.moveToTrash(root);
    await press('Home');

    expect(screen.getByRole('header', { name: 'Testhaus' })).toBeOnTheScreen();
    expect(screen.queryByRole('header', { name: 'Erster Raum' })).toBeNull();
  });

  it('starts again with the form for the home when the new one is gone', async () => {
    await openApp();
    await createHome(/^Wohnung/);

    await press('Mehr');
    for (const { id } of homes()) {
      access.repositories.trash.moveToTrash({ entity: 'property', id });
    }
    await press('Home');

    expect(screen.queryByRole('header', { name: 'Erster Raum' })).toBeNull();
    expect(button('Zuhause anlegen')).toBeOnTheScreen();
  });

  it('keeps the typed name, but not a chosen floor that is gone', async () => {
    await openApp();
    await createHome(/^Einfamilienhaus/);
    const home = homes()[0]!;
    const cellar = access.repositories.floor.listByProperty(home.id)[0]!;
    await fireEvent.press(screen.getByRole('radio', { name: cellar.name }));
    await fireEvent.changeText(screen.getByLabelText('Eigener Name'), 'Werkstatt');

    await press('Mehr');
    access.repositories.trash.moveToTrash({ entity: 'floor', id: cellar.id });
    await press('Home');

    expect(screen.queryByRole('radio', { name: cellar.name })).toBeNull();
    expect(screen.getByRole('radio', { name: 'Erdgeschoss', checked: true })).toBeOnTheScreen();
    expect(screen.getByLabelText('Eigener Name').props.value).toBe('Werkstatt');
    await press('Raum anlegen');
    await cameraIsOn();
    expect(floorsOf(home.id).find(({ name }) => name === 'Erdgeschoss')?.rooms).toMatchObject([
      { name: 'Werkstatt' },
    ]);
  });
});

describe('a photo picked before Android ended the app (#537)', () => {
  const PICKED = {
    kind: 'picked',
    image: { source: 'gallery', uri: 'file:///pending.jpg' },
  } as const;
  const offer = (pending: PendingPhoto, endHold?: () => void) =>
    act(async () => requestNewPhoto({ roomId: null, pending, endHold }));

  /** Whether a restore could start now; starts none. */
  function mayRestore(): boolean {
    const { started } = appFileSaveGuard().startRestore();
    if (started) appFileSaveGuard().finishRestore();
    return started;
  }

  /** Keeps a restore away as `usePendingPhoto` does, and notes whether one could start once that ends. */
  function holdForRequest() {
    const release = appFileSaveGuard().holdUnsavedPhoto();
    const couldRestore: boolean[] = [];
    const endHold = (): void => {
      release();
      couldRestore.push(mayRestore());
    };
    return { endHold, couldRestore };
  }

  // #719: a restore builds the screens anew and would drop the photo without a word.
  it('keeps a restore away without a gap until the photo is dropped', async () => {
    homeWithLastUsedWall();
    await openApp();
    const { endHold, couldRestore } = holdForRequest();

    await offer(PICKED, endHold);

    expect(await screen.findByText('Wand: Nordwand')).toBeOnTheScreen();
    expect(couldRestore.length).toBeGreaterThan(0);
    expect(couldRestore).not.toContain(true);
    expect(mayRestore()).toBe(false);

    await press('Abbrechen');
    await alert.press('Verwerfen');
    await waitFor(() => expect(mayRestore()).toBe(true));
  });

  it('goes through the pipeline to the save step without a camera, and is saved only then', async () => {
    const { north } = homeWithLastUsedWall();
    const device = createDevice();
    const process = jest.spyOn(device.service, 'process');
    const view = await openApp(device);

    await offer(PICKED);

    expect(await screen.findByText('Wand: Nordwand')).toBeOnTheScreen();
    expect(process.mock.calls).toEqual([[PICKED.image]]);
    expect(device.readPermission).not.toHaveBeenCalled();
    expect(device.pick).not.toHaveBeenCalled();
    expect(photosOf(north.id)).toHaveLength(1);

    await press('Speichern');

    await waitFor(() => expect(view.getPathname()).toBe(`/wall/${north.id}`));
    expect(photosOf(north.id)).toHaveLength(2);
  });

  it('asks before it is dropped, and leads back to where the user was', async () => {
    const { north, south } = homeWithLastUsedWall();
    const view = await openApp(createDevice(), `/wall/${south.id}`);
    await offer(PICKED);
    expect(await screen.findByText('Wand: Nordwand')).toBeOnTheScreen();

    await act(async () => router.back());
    expect(alert.last().title).toBe('Foto verwerfen?');
    await alert.press('Verwerfen');

    await waitFor(() => expect(view.getPathname()).toBe(`/wall/${south.id}`));
    expect(photosOf(north.id)).toHaveLength(1);
  });

  it('shows which photo it is, as nobody asked for this screen', async () => {
    homeWithLastUsedWall();
    await openApp();
    await offer(PICKED);

    const preview = await screen.findByRole('image', { name: 'Das ausgewählte Foto' });
    // The processed photo from memory, never the original.
    expect(preview.props.source.uri).toBe(jpegDataUri(PHOTO.jpeg));

    await fireEvent(preview, 'error', { nativeEvent: { error: 'test: /secret/path' } });

    expect(screen.queryByRole('image', { name: 'Das ausgewählte Foto' })).toBeNull();
    expect(screen.getByText(/^Heimro kann das Foto hier nicht anzeigen\./)).toBeOnTheScreen();
    expect(screen.queryByText(/secret/)).toBeNull();
    expect(button('Speichern')).toBeEnabled();
  });

  it('leads to the page of the Home tab when dropped; another tab keeps its page', async () => {
    homeWithLastUsedWall();
    const view = await openApp();
    await press('Dokumente');
    await fireEvent.changeText(screen.getByLabelText('Synthetisches Feld'), 'Eingabe');
    await offer(PICKED);
    expect(await screen.findByText('Wand: Nordwand')).toBeOnTheScreen();

    await press('Abbrechen');
    await alert.press('Verwerfen');

    await waitFor(() => expect(view.getPathname()).toBe('/'));
    expect(button(BUTTON)).toBeOnTheScreen();
    await press('Dokumente');
    expect(view.getPathname()).toBe('/documents');
    expect(screen.getByLabelText('Synthetisches Feld').props.value).toBe('Eingabe');
  });

  it('leaves no copy when the data is gone before the screen takes it', async () => {
    const device = createDevice();
    const view = await openApp(device, '/', { kind: 'unavailable', reason: 'unexpected' });

    await offer(PICKED, holdForRequest().endHold);

    expect(mockProcessOnDevice.mock.calls).toEqual([[PICKED.image]]);
    expect(mayRestore()).toBe(true);
    await waitFor(() => expect(view.getPathname()).toBe('/'));
  });

  it('leaves no copy when the user opens the camera before the screen takes it', async () => {
    homeWithLastUsedWall();
    const device = createDevice();
    const process = jest.spyOn(device.service, 'process');
    const view = await openApp(device);
    const camera = button(BUTTON).props.onClick as (event: object) => void;

    const { endHold } = holdForRequest();

    await act(async () => {
      requestNewPhoto({ roomId: null, pending: PICKED, endHold });
      camera({});
    });

    expect(mockProcessOnDevice.mock.calls).toEqual([[PICKED.image]]);
    expect(process).not.toHaveBeenCalled();
    // The user gets what the last tap asked for.
    await cameraIsOn();
    expect(view.getPathname()).toBe('/photo/new');
    expect(mayRestore()).toBe(true);
  });

  it('says when it could not be loaded, with the gallery as the way out', async () => {
    homeWithLastUsedWall();
    const device = createDevice();
    await openApp(device);

    await offer({ kind: 'not-loaded' }, holdForRequest().endHold);

    expect(await screen.findByText('Foto nicht geladen')).toBeOnTheScreen();
    // No photo can be lost here.
    expect(mayRestore()).toBe(true);
    await press('Erneut versuchen');
    expect(device.pick).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('Wand: Nordwand')).toBeOnTheScreen();
  });
});

describe('a link to the route', () => {
  it('leads to the overview and never opens the camera', async () => {
    homeWithLastUsedWall();
    const device = createDevice();
    const view = await openApp(device, '/photo/new');

    await waitFor(() => expect(view.getPathname()).toBe('/'));
    expect(button(BUTTON)).toBeOnTheScreen();
    expect(device.readPermission).not.toHaveBeenCalled();
  });
});
