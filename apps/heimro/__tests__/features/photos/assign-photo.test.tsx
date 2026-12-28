// Assigning a new photo to a wall (#296), over home-core's real repositories on SQLite in a temp
// folder and in Expo Router's real tabs and stack, with the real screens for a new floor, room and
// wall above the save step. The photo's file is written by fakes. Synthetic data only.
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
import {
  DatabaseError,
  STORAGE_RESERVE_BYTES,
  type EntityId,
  type Property,
} from '@nordbrise/home-core';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { act, fireEvent, renderRouter, screen, waitFor } from 'expo-router/testing-library';
import { useState } from 'react';
import { AccessibilityInfo, Text } from 'react-native';

import { stripAndVerifyJpeg } from '../../../domain/photos/verified-jpeg';
import type { PhotoCaptureService } from '../../../features/photos/use-photo-capture';
import type { ReadyDataAccess } from '../../../services/data-access/data-access';
import { createFileSaveGuard } from '../../../services/files/file-save-guard';
import { createCaptureLock } from '../../../services/photos/capture-lock';
import { openPhotoSave } from '../../../services/photos/save-photo';
import { spyOnAlert, type AlertSpy } from '../../../test-support/alert-spy';
import { createFakeFileStat } from '../../../test-support/fake-file-stat';
import { createFakeFileSync } from '../../../test-support/fake-file-sync';
import { createFakeStoredFileWrites } from '../../../test-support/fake-stored-file-writes';
import type { NodeContainer } from '../../../test-support/node-expo-platform';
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
jest.mock('expo-camera', () => ({ CameraView: () => null }));

const { liveDataAccess } = jest.requireActual<
  typeof import('../../../services/data-access/live-data-access')
>('../../../services/data-access/live-data-access');
const { DataAccessProvider } = jest.requireActual<
  typeof import('../../../services/data-access/data-access-context')
>('../../../services/data-access/data-access-context');
const { default: TabLayout } = jest.requireActual<typeof import('../../../app/(tabs)/_layout')>(
  '../../../app/(tabs)/_layout',
);
const { default: NewFloorRoute } = jest.requireActual<
  typeof import('../../../app/(tabs)/(home)/floor/new')
>('../../../app/(tabs)/(home)/floor/new');
const { default: NewRoomRoute } = jest.requireActual<
  typeof import('../../../app/(tabs)/(home)/room/new')
>('../../../app/(tabs)/(home)/room/new');
const { default: NewWallRoute } = jest.requireActual<
  typeof import('../../../app/(tabs)/(home)/wall/new')
>('../../../app/(tabs)/(home)/wall/new');
const { SavePhotoStep } = jest.requireActual<
  typeof import('../../../features/photos/save-photo-step')
>('../../../features/photos/save-photo-step');
const { WallDetailScreen } = jest.requireActual<
  typeof import('../../../features/walls/wall-detail-screen')
>('../../../features/walls/wall-detail-screen');

const TAKEN_AT = 1_763_812_800_000; // 22.11.2025
const CHECKED = stripAndVerifyJpeg(syntheticJpeg({ width: 12, height: 9 }), {
  widthPx: 12,
  heightPx: 9,
});
if (!CHECKED.ok) throw new Error('synthetic JPEG did not verify');
const PHOTO = { jpeg: CHECKED.jpeg, takenAt: TAKEN_AT };

let access: ReadyDataAccess;
let home: Property;
let alert: AlertSpy;

function valueOf<Value>(result: { readonly ok: boolean; readonly value?: Value }): Value {
  if (result.value === undefined) throw new Error('test: the fixture was refused');
  return result.value;
}

const addHome = () =>
  valueOf(access.repositories.property.create(access.newId(), { name: 'Testhaus' }));
const addFloor = (name = 'Erdgeschoss') =>
  valueOf(access.repositories.floor.create(access.newId(), { propertyId: home.id, name }));
const addRoom = (floorId: EntityId, name = 'Küche') =>
  valueOf(access.repositories.room.create(access.newId(), { floorId, name }));
const addWall = (roomId: EntityId, name = 'Nordwand') =>
  valueOf(access.repositories.wall.create(access.newId(), { roomId, name }));

/** A home with one wall "Nordwand" in "Küche", which has a photo if `used`. */
function homeWithWall({ used = false } = {}) {
  const floor = addFloor();
  const room = addRoom(floor.id);
  const wall = addWall(room.id);
  if (used) {
    const id = access.newId();
    valueOf(
      access.repositories.photo.create(id, {
        propertyId: home.id,
        roomId: room.id,
        wallId: wall.id,
        filePath: `photo/${id}.jpg`,
        widthPx: 12,
        heightPx: 9,
        stage: 'shell',
        takenAt: TAKEN_AT,
        note: null,
      }),
    );
  }
  return { floor, room, wall };
}

const photosOf = (wallId: EntityId) => access.repositories.photo.listByWall(wallId);
const wallNames = (roomId: EntityId) =>
  access.repositories.wall.listByRoom(roomId).map(({ name }) => name);

function deviceService() {
  const tree = createFakeFileStat();
  tree.addDirectory('/doc/data/files');
  const writes = createFakeStoredFileWrites(tree);
  const sync = createFakeFileSync();
  const guard = createFileSaveGuard();
  const lock = createCaptureLock();
  const service: PhotoCaptureService = {
    pick: () => Promise.resolve({ kind: 'picked', image: { source: 'gallery', uri: 'file:///x' } }),
    camera: {
      readPermission: () => Promise.resolve('granted'),
      requestPermission: () => Promise.resolve('granted'),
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
  return { service, sync };
}

/** The save step of a photo that has no wall yet, or what became of it. */
function PhotoWithoutWall({
  data,
  service,
}: {
  readonly data: ReadyDataAccess;
  readonly service: PhotoCaptureService;
}) {
  const [end, setEnd] = useState<string | null>(null);
  if (end !== null) return <Text>{end}</Text>;
  return (
    <SavePhotoStep
      photo={PHOTO}
      wall={null}
      access={data}
      service={service}
      onSaved={(wallId) => setEnd(`Gespeichert: ${wallId}`)}
      onClose={() => setEnd('Verworfen')}
    />
  );
}

/** Opens `initialUrl` in the Home tab; `/capture` is a photo without a wall. */
async function open(initialUrl: string, data: ReadyDataAccess = access) {
  const device = deviceService();
  function WallRoute() {
    const { wallId } = useLocalSearchParams<{ wallId: string }>();
    return (
      <WallDetailScreen wallId={wallId} resolveUri={() => null} photoCapture={device.service} />
    );
  }
  const view = await renderRouter(
    {
      _layout: () => (
        <DataAccessProvider value={data}>
          <TabLayout />
        </DataAccessProvider>
      ),
      '(home)/_layout': { unstable_settings: { anchor: 'index' }, default: () => <Stack /> },
      '(home)/index': () => <Text>Übersicht</Text>,
      '(home)/capture': () => <PhotoWithoutWall data={data} service={device.service} />,
      '(home)/floor/new': NewFloorRoute,
      '(home)/room/new': NewRoomRoute,
      '(home)/wall/new': NewWallRoute,
      '(home)/wall/[wallId]': WallRoute,
      search: () => <Text>Suche</Text>,
      documents: () => <Text>Dokumente</Text>,
      'more/index': () => <Text>Mehr-Seite</Text>,
      'more/trash': () => <Text>Papierkorb-Seite</Text>,
      'more/_layout': { unstable_settings: { anchor: 'index' }, default: () => <Stack /> },
    },
    { initialUrl },
  );
  return { ...device, view };
}

const button = (name: string) => screen.getByRole('button', { name });
const press = async (name: string) => {
  await fireEvent.press(button(name));
};
const pressRadio = async (name: string) => {
  await fireEvent.press(screen.getByRole('radio', { name }));
};

/** Opens the list of rooms and chooses the one a screen reader calls `name`. */
async function chooseRoom(name: string, before = 'Noch kein Raum gewählt') {
  await press(`Raum: ${before}`);
  await pressRadio(name);
}

/** Two taps before React draws again. */
async function doubleTap(name: string): Promise<void> {
  const tap = button(name).props.onClick as (event: object) => void;
  await act(async () => {
    tap({});
    tap({});
    await Promise.resolve();
  });
}

async function saveAt(wallId: EntityId): Promise<void> {
  await press('Speichern');
  expect(await screen.findByText(`Gespeichert: ${wallId}`)).toBeOnTheScreen();
}

/** The data access with `create` of walls failing as `plan` says, in order; then it works. */
function withWallCreate(...plan: { readonly error: unknown; readonly applied: boolean }[]) {
  const { wall } = access.repositories;
  const create: typeof wall.create = (id, input) => {
    const next = plan.shift();
    if (next === undefined) return wall.create(id, input);
    if (next.applied) wall.create(id, input);
    throw next.error;
  };
  return {
    ...access,
    repositories: { ...access.repositories, wall: { ...wall, create } },
  } satisfies ReadyDataAccess;
}

const writeFailed = (step: 'statement' | 'commit') =>
  new DatabaseError({ code: 'write-failed', step, reason: 'error', entity: 'wall' });

beforeAll(() => {
  const live = liveDataAccess();
  if (live.kind !== 'ready') throw new Error('test: the database did not start');
  access = live;
});

beforeEach(() => {
  home = addHome();
  alert = spyOnAlert();
  jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => undefined);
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

describe('a photo without a wall', () => {
  it('goes to the last used wall with one tap', async () => {
    const { wall, room } = homeWithWall({ used: true });
    addWall(room.id, 'Südwand');
    await open('/capture');

    expect(screen.getByText('Wand: Nordwand')).toBeOnTheScreen();
    expect(screen.getByText('Raum: Küche, Erdgeschoss')).toBeOnTheScreen();
    expect(screen.getByText('Aufgenommen am 22.11.2025')).toBeOnTheScreen();
    expect(screen.getByRole('radio', { name: 'Vor dem Verputzen' })).toBeChecked();
    await saveAt(wall.id);

    // Several photos of a wall, each with its own stage.
    expect(photosOf(wall.id).map(({ stage }) => stage)).toEqual(['shell', 'before_plaster']);
    expect(photosOf(wall.id)[1]).toMatchObject({
      propertyId: home.id,
      roomId: room.id,
      takenAt: TAKEN_AT,
      note: null,
    });
  });

  it('goes to a wall made with one tap on a suggestion, with stage and note', async () => {
    const room = addRoom(addFloor().id);
    await open('/capture');
    expect(screen.queryByText('Neue Wand')).toBeNull();

    await chooseRoom('Küche, Erdgeschoss');
    expect(screen.getByText('noch keine Wand', { exact: false })).toBeOnTheScreen();
    await press('Ostwand');
    expect(screen.getByText('Wand: Ostwand')).toBeOnTheScreen();
    await pressRadio('Fertig');
    await fireEvent.changeText(screen.getByLabelText('Notiz (freiwillig)'), ' Leitung links ');

    const [wall] = access.repositories.wall.listByRoom(room.id);
    if (wall === undefined) throw new Error('test: no wall');
    await saveAt(wall.id);
    expect(photosOf(wall.id)).toEqual([
      expect.objectContaining({ stage: 'finished', note: 'Leitung links' }),
    ]);
  });

  it('goes to an existing wall, and offers no suggestion the room already has', async () => {
    const { wall } = homeWithWall();
    await open('/capture');

    await chooseRoom('Küche, Erdgeschoss');
    expect(screen.queryByRole('button', { name: 'Nordwand' })).toBeNull();
    expect(button('Südwand')).toBeOnTheScreen();
    await pressRadio('Nordwand');

    await saveAt(wall.id);
  });

  it('asks for the wall when "Speichern" is tapped without one, and keeps the input', async () => {
    homeWithWall();
    await open('/capture');
    await fireEvent.changeText(screen.getByLabelText('Notiz (freiwillig)'), 'Leitung');

    await press('Speichern');

    expect(screen.getByText('Die Wand für das Foto fehlt.', { exact: false })).toBeOnTheScreen();
    expect(screen.getByLabelText('Notiz (freiwillig)').props.value).toBe('Leitung');
    await chooseRoom('Küche, Erdgeschoss');
    await pressRadio('Nordwand');
    expect(screen.queryByText('Die Wand für das Foto fehlt.', { exact: false })).toBeNull();
  });

  it('creates a missing floor, room and wall with a typed name without losing the photo', async () => {
    await open('/capture');
    await pressRadio('Rohbau');
    expect(screen.getByText('Noch kein Geschoss angelegt.', { exact: false })).toBeOnTheScreen();

    await press('Geschoss anlegen');
    await press('Erdgeschoss');
    expect(screen.getByText('Noch kein Raum angelegt.', { exact: false })).toBeOnTheScreen();
    await press('Raum anlegen in Erdgeschoss');
    await press('Bad');
    // The new room is chosen.
    expect(button('Raum: Bad, Erdgeschoss')).toBeOnTheScreen();
    await press('Wand mit eigenem Namen anlegen');
    await fireEvent.changeText(screen.getByLabelText('Name'), 'Wand mit Tür');
    await press('Wand anlegen');

    expect(screen.getByText('Wand: Wand mit Tür')).toBeOnTheScreen();
    expect(screen.getByRole('radio', { name: 'Rohbau' })).toBeChecked();
    const [floor] = access.repositories.floor.listByProperty(home.id);
    const [room] = access.repositories.room.listByFloor(floor?.id ?? '');
    const [wall] = access.repositories.wall.listByRoom(room?.id ?? '');
    await saveAt(wall?.id ?? '');
  });

  it('creates another room where there are some, from the open list', async () => {
    const { floor } = homeWithWall();
    await open('/capture');

    await press('Raum: Noch kein Raum gewählt');
    expect(screen.queryByRole('radio', { name: 'Noch kein Raum gewählt' })).toBeNull();
    await press('Raum anlegen in Erdgeschoss');
    await press('Bad');

    // The new room is chosen, and the list is closed.
    expect(button('Raum: Bad, Erdgeschoss')).toBeCollapsed();
    expect(screen.queryByRole('radio', { name: 'Küche, Erdgeschoss' })).toBeNull();
    expect(access.repositories.room.listByFloor(floor.id)).toHaveLength(2);
  });

  it('says that there is no home and leads to the trash; the photo waits', async () => {
    const { wall } = homeWithWall();
    access.repositories.trash.moveToTrash({ entity: 'property', id: home.id });
    await open('/capture');
    expect(screen.getByText('gerade kein Zuhause', { exact: false })).toBeOnTheScreen();

    await press('Zum Papierkorb');
    expect(screen.getByText('Papierkorb-Seite')).toBeOnTheScreen();
    expect(alert.shown()).toEqual([]);
    access.repositories.trash.restore({ entity: 'property', id: home.id });
    await press('Home');

    // Its only room came back with it.
    expect(button('Raum: Küche, Erdgeschoss')).toBeOnTheScreen();
    await pressRadio('Nordwand');
    await saveAt(wall.id);
  });

  it('asks before it is dropped, and creates nothing then', async () => {
    homeWithWall({ used: true });
    await open('/capture');

    await press('Abbrechen');
    expect(alert.last().title).toBe('Foto verwerfen?');
    await alert.press('Verwerfen');

    expect(screen.getByText('Verworfen')).toBeOnTheScreen();
  });
});

describe('a new wall that is not created cleanly', () => {
  async function openRoom(data: ReadyDataAccess) {
    const room = addRoom(addFloor().id);
    const opened = await open('/capture', data);
    await chooseRoom('Küche, Erdgeschoss');
    return { room, ...opened };
  }

  it('is one wall for a double tap', async () => {
    const { room } = await openRoom(access);

    await doubleTap('Nordwand');

    expect(wallNames(room.id)).toEqual(['Nordwand']);
  });

  it('is tried again after an error, and the photo stays', async () => {
    const { room } = await openRoom(
      withWallCreate({ error: writeFailed('statement'), applied: false }),
    );

    await press('Nordwand');
    expect(screen.getByRole('header', { name: 'Nicht gespeichert' })).toBeOnTheScreen();
    await press('Erneut versuchen');

    expect(screen.getByText('Wand: Nordwand')).toBeOnTheScreen();
    expect(wallNames(room.id)).toEqual(['Nordwand']);
  });

  it.each([true, false])(
    'is looked for after an unclear save and never made twice (stored: %s)',
    async (applied) => {
      const { room } = await openRoom(withWallCreate({ error: writeFailed('commit'), applied }));

      await press('Nordwand');
      await press('Neu laden');

      if (applied) expect(screen.getByText('Wand: Nordwand')).toBeOnTheScreen();
      else await press('Nordwand');
      expect(wallNames(room.id)).toEqual(['Nordwand']);
    },
  );

  it('is looked for again when "Neu laden" cannot read', async () => {
    const data = withWallCreate({ error: writeFailed('commit'), applied: true });
    const { findById } = data.repositories.wall;
    const failing = { now: true };
    data.repositories.wall.findById = (id) => {
      if (failing.now) throw new Error('synthetic');
      return findById(id);
    };
    const { room } = await openRoom(data);
    await press('Nordwand');

    await press('Neu laden');
    expect(screen.queryByText('Wand: Nordwand')).toBeNull();
    failing.now = false;
    await press('Erneut versuchen');

    expect(screen.getByText('Wand: Nordwand')).toBeOnTheScreen();
    expect(wallNames(room.id)).toEqual(['Nordwand']);
  });

  const failureTitle = () => screen.queryByRole('header', { name: 'Nicht gespeichert' });

  it('keeps its message while its room is open, also after a look at another tab', async () => {
    const { room } = await openRoom(
      withWallCreate({ error: writeFailed('statement'), applied: false }),
    );
    await press('Nordwand');

    await press('Mehr');
    await press('Home');

    expect(failureTitle()).toBeOnTheScreen();
    await press('Erneut versuchen');
    expect(wallNames(room.id)).toEqual(['Nordwand']);
  });

  it.each(['chosen', 'created'])('loses its message when another room is %s', async (way) => {
    const { room } = await openRoom(
      withWallCreate({ error: writeFailed('statement'), applied: false }),
    );
    if (way === 'chosen') {
      addRoom(room.floorId, 'Bad');
      addRoom(room.floorId, 'Flur');
      // Two new rooms at once: none of them is chosen on the return.
      await press('Mehr');
      await press('Home');
    }
    await press('Nordwand');
    expect(failureTitle()).toBeOnTheScreen();

    if (way === 'chosen') {
      await chooseRoom('Bad, Erdgeschoss', 'Küche, Erdgeschoss');
    } else {
      await press('Raum: Küche, Erdgeschoss');
      await press('Raum anlegen in Erdgeschoss');
      await press('Bad');
    }

    expect(button('Raum: Bad, Erdgeschoss')).toBeOnTheScreen();
    expect(failureTitle()).toBeNull();
    expect(screen.queryByRole('button', { name: 'Erneut versuchen' })).toBeNull();
    // Back in its room, the old message stays away.
    await press('Raum: Bad, Erdgeschoss');
    await pressRadio('Küche, Erdgeschoss');
    expect(failureTitle()).toBeNull();
    expect(wallNames(room.id)).toEqual([]);
  });

  it('goes on with the other rooms when its room is gone', async () => {
    const { room } = await openRoom(access);
    access.repositories.trash.moveToTrash({ entity: 'room', id: room.id });

    await press('Nordwand');
    await press('Neu laden');

    expect(screen.getByText('Noch kein Raum angelegt.', { exact: false })).toBeOnTheScreen();
  });

  it('stays when saving the photo fails; the retry makes no second one', async () => {
    const { room, sync } = await openRoom(access);
    await press('Nordwand');
    sync.rejectNext(new Error('synthetic'));

    await press('Speichern');
    await screen.findByRole('header', { name: 'Foto nicht gespeichert' });
    expect(wallNames(room.id)).toEqual(['Nordwand']);
    await press('Erneut versuchen');

    const [wall] = access.repositories.wall.listByRoom(room.id);
    await screen.findByText(`Gespeichert: ${wall?.id}`);
    expect(wallNames(room.id)).toEqual(['Nordwand']);
    expect(photosOf(wall?.id ?? '')).toHaveLength(1);
  });
});

describe('a wall that is gone', () => {
  it('is named when "Speichern" finds it in the trash; another one takes the photo', async () => {
    const { wall, room } = homeWithWall({ used: true });
    const other = addWall(room.id, 'Südwand');
    await open('/capture');
    await pressRadio('Fertig');
    access.repositories.wall.moveToTrash(wall.id);

    await press('Speichern');
    await screen.findByRole('header', { name: 'Foto nicht gespeichert' });
    expect(screen.getByText('Oben eine andere Wand wählen', { exact: false })).toBeOnTheScreen();
    await pressRadio('Südwand');

    // The message was about the other wall.
    expect(screen.queryByRole('header', { name: 'Foto nicht gespeichert' })).toBeNull();
    await saveAt(other.id);
    expect(photosOf(other.id)).toEqual([expect.objectContaining({ stage: 'finished' })]);
  });

  it('is named on the return to the step, and chosen again once it is restored', async () => {
    const { wall } = homeWithWall({ used: true });
    await open('/capture');

    await press('Mehr');
    access.repositories.wall.moveToTrash(wall.id);
    await press('Home');
    expect(
      screen.getByText('Die Wand „Nordwand“ gibt es nicht mehr', { exact: false }),
    ).toBeOnTheScreen();
    await press('Mehr');
    access.repositories.wall.restore(wall.id);
    await press('Home');

    expect(screen.getByText('Wand: Nordwand')).toBeOnTheScreen();
    expect(alert.shown()).toEqual([]);
    await saveAt(wall.id);
  });
});

describe('choosing another wall', () => {
  it('gives up the old wall with another room, so no photo goes to an unseen wall', async () => {
    const { floor } = homeWithWall({ used: true });
    const bath = addRoom(floor.id, 'Bad');
    const other = addWall(bath.id, 'Westwand');
    await open('/capture');

    await press('Andere Wand wählen');
    expect(screen.getByRole('radio', { name: 'Nordwand' })).toBeChecked();
    await chooseRoom('Bad, Erdgeschoss', 'Küche, Erdgeschoss');
    await press('Speichern');
    expect(screen.getByText('Die Wand für das Foto fehlt.', { exact: false })).toBeOnTheScreen();
    await pressRadio('Westwand');

    await saveAt(other.id);
  });

  it('asks for the wall again only after a new tap on "Speichern"', async () => {
    const { floor } = homeWithWall();
    addRoom(floor.id, 'Bad');
    const missing = () => screen.queryByText('Die Wand für das Foto fehlt.', { exact: false });
    await open('/capture');
    await press('Speichern');
    expect(missing()).toBeOnTheScreen();
    await chooseRoom('Küche, Erdgeschoss');
    expect(missing()).toBeOnTheScreen();
    await pressRadio('Nordwand');

    await press('Andere Wand wählen');
    await chooseRoom('Bad, Erdgeschoss', 'Küche, Erdgeschoss');

    expect(missing()).toBeNull();
    await press('Speichern');
    expect(missing()).toBeOnTheScreen();
  });

  it('creates no wall for a tap that comes right after "Speichern"', async () => {
    const { wall, room } = homeWithWall({ used: true });
    await open('/capture');
    await press('Andere Wand wählen');
    const save = button('Speichern').props.onClick as (event: object) => void;
    const add = button('Ostwand').props.onClick as (event: object) => void;

    await act(async () => {
      save({});
      add({});
      await Promise.resolve();
    });

    expect(await screen.findByText(`Gespeichert: ${wall.id}`)).toBeOnTheScreen();
    expect(wallNames(room.id)).toEqual(['Nordwand']);
  });

  it('shows the photo at the chosen wall after a photo begun on another wall page', async () => {
    const { wall, room } = homeWithWall();
    const other = addWall(room.id, 'Südwand');
    const { view } = await open(`/wall/${wall.id}`);
    await press('Foto aus der Galerie');
    // Preselected although no photo was ever saved to it.
    expect(await screen.findByText('Wand: Nordwand')).toBeOnTheScreen();

    await press('Andere Wand wählen');
    await pressRadio('Südwand');
    await press('Speichern');

    await waitFor(() => expect(view.getPathname()).toBe(`/wall/${other.id}`));
    expect(screen.getByRole('header', { name: 'Südwand' })).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: 'Vor dem Verputzen, 1 Foto' })).toBeOnTheScreen();
    await act(async () => router.back());
    expect(view.getPathname()).toBe(`/wall/${wall.id}`);
    expect(screen.getByText('An dieser Wand gibt es noch keine Fotos.')).toBeOnTheScreen();
  });

  it('leaves another tab in front when the save ends there', async () => {
    const { wall, room } = homeWithWall();
    const other = addWall(room.id, 'Südwand');
    const { view, sync } = await open(`/wall/${wall.id}`);
    await press('Foto aus der Galerie');
    await screen.findByText('Wand: Nordwand');
    await press('Andere Wand wählen');
    await pressRadio('Südwand');
    const held = sync.holdNext();
    await press('Speichern');
    await act(() => held.called);

    await press('Mehr');
    await act(async () => held.resolve());
    await waitFor(() => expect(photosOf(other.id)).toHaveLength(1));
    expect(screen.getByText('Mehr-Seite')).toBeOnTheScreen();

    await press('Home');
    await waitFor(() => expect(view.getPathname()).toBe(`/wall/${other.id}`));
  });
});

describe('the note and failed reads', () => {
  it('marks a note that is too long and stores nothing until it is shorter', async () => {
    const { wall } = homeWithWall({ used: true });
    await open('/capture');
    const note = () => screen.getByLabelText('Notiz (freiwillig)');
    await fireEvent.changeText(note(), 'x'.repeat(100_000));

    await press('Speichern');

    expect(screen.getByText(/^Die Notiz ist 100\.000 Zeichen lang/)).toBeOnTheScreen();
    expect(photosOf(wall.id)).toHaveLength(1);
    await fireEvent.changeText(note(), 'kurz');
    expect(screen.queryByText(/^Die Notiz ist/)).toBeNull();
    await saveAt(wall.id);
  });

  it('explains rooms that cannot be read and reads them again', async () => {
    homeWithWall();
    const failing = { now: true };
    const { property } = access.repositories;
    const data: ReadyDataAccess = {
      ...access,
      repositories: {
        ...access.repositories,
        property: {
          ...property,
          list: () => {
            if (failing.now) {
              throw new DatabaseError({ code: 'read-failed', entity: 'property' } as never);
            }
            return property.list();
          },
        },
      },
    };
    await open('/capture', data);
    expect(button('Erneut versuchen')).toBeOnTheScreen();

    failing.now = false;
    await press('Erneut versuchen');

    await chooseRoom('Küche, Erdgeschoss');
    expect(screen.getByRole('radio', { name: 'Nordwand' })).toBeOnTheScreen();
  });
});
