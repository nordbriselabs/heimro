// A photo from the gallery on the wall page (#294), in Expo Router's real tabs and stack: the
// picker and the pipeline are scripted, the save is the real `openPhotoSave` over fake files, with
// the app's kind of open-save guard and capture lock. So the screen cases of ADR-0035 §4 run with
// the real screen: back, the Home tab, another tab, an unmount and a restore. Synthetic data only.
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  DatabaseError,
  STORAGE_RESERVE_BYTES,
  type EntityId,
  type Photo,
  type PhotoInput,
} from '@nordbrise/home-core';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { act, fireEvent, renderRouter, screen, waitFor } from 'expo-router/testing-library';
import { AccessibilityInfo, Text } from 'react-native';

import TabLayout from '../../../app/(tabs)/_layout';
import { stripAndVerifyJpeg } from '../../../domain/photos/verified-jpeg';
import type { PhotoCaptureService } from '../../../features/photos/use-photo-capture';
import { WallDetailScreen } from '../../../features/walls/wall-detail-screen';
import type { ReadyDataAccess } from '../../../services/data-access/data-access';
import { DataAccessProvider } from '../../../services/data-access/data-access-context';
import {
  DataReplacedError,
  RestartRequiredError,
  WritesBlockedError,
  type Repositories,
} from '../../../services/data-access/guarded-repositories';
import { appFileSaveGuard, createFileSaveGuard } from '../../../services/files/file-save-guard';
import { createCaptureLock } from '../../../services/photos/capture-lock';
import type { PhotoProcessingResult } from '../../../services/photos/photo-pipeline';
import type { PickedPhoto } from '../../../services/photos/pick-photo';
import { openPhotoSave } from '../../../services/photos/save-photo';
import { spyOnAlert, type AlertSpy } from '../../../test-support/alert-spy';
import { cameraGetsReady, takePicture } from '../../../test-support/fake-camera-view';
import { createFakeFileStat } from '../../../test-support/fake-file-stat';
import { createFakeFileSync } from '../../../test-support/fake-file-sync';
import {
  fakeReadAccess,
  syntheticFloor,
  syntheticPhoto,
  syntheticProperty,
  syntheticRoom,
  syntheticWall,
} from '../../../test-support/fake-read-access';
import { createFakeStoredFileWrites } from '../../../test-support/fake-stored-file-writes';
import { syntheticJpeg } from '../../../test-support/synthetic-jpeg';

jest.mock('expo-camera', () => ({
  CameraView: jest.requireActual<typeof import('../../../test-support/fake-camera-view')>(
    '../../../test-support/fake-camera-view',
  ).FakeCameraView,
}));

/** The listeners of Android's back button; the newest is asked first. */
const mockBackListeners: (() => boolean | null | undefined)[] = [];

// The tests run as iOS, where React Native's own `BackHandler` does nothing.
jest.mock('react-native/Libraries/Utilities/BackHandler', () => ({
  __esModule: true,
  default: {
    exitApp: () => undefined,
    addEventListener: (_event: string, listener: () => boolean | null | undefined) => {
      mockBackListeners.push(listener);
      return {
        remove: () => {
          mockBackListeners.splice(mockBackListeners.indexOf(listener), 1);
        },
      };
    },
  },
}));

const PROPERTY_ID = '019a0000-0000-7000-8000-0000000000a1';
const FLOOR_ID = '019a0000-0000-7000-8000-0000000000a2';
const ROOM_ID = '019a0000-0000-7000-8000-0000000000a3';
const WALL_ID = '019a0000-0000-7000-8000-0000000000a4';
const TAKEN_AT = 1_763_812_800_000;
const SECRET = 'file:///cache/ImagePicker/IMG_0815.heic';

const SIZE = { widthPx: 12, heightPx: 9 };
const CHECKED = stripAndVerifyJpeg(syntheticJpeg({ width: 12, height: 9 }), SIZE);
if (!CHECKED.ok) throw new Error('synthetic JPEG did not verify');
const PROCESSED: PhotoProcessingResult = {
  ok: true,
  photo: { jpeg: CHECKED.jpeg, takenAt: TAKEN_AT },
};
const PICKED: PickedPhoto = {
  kind: 'picked',
  image: { source: 'gallery', uri: SECRET, mimeType: 'image/heic', exif: { Orientation: 1 } },
};
const COMMIT_FAILED = new DatabaseError({
  code: 'write-failed',
  step: 'commit',
  reason: 'error',
  entity: null,
});

/** A promise the test settles. */
function held<T>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

function setUp(over: Partial<PhotoCaptureService> = {}) {
  const tree = createFakeFileStat();
  tree.addDirectory('/doc/data/files');
  const writes = createFakeStoredFileWrites(tree);
  const sync = createFakeFileSync();
  const guard = createFileSaveGuard();
  const lock = createCaptureLock();

  const rows: Photo[] = [];
  /** What the next creates throw, before or after the row is stored. */
  const createPlans: { readonly error: unknown; readonly applied: boolean }[] = [];
  const reads = fakeReadAccess({
    properties: [syntheticProperty(PROPERTY_ID, 'Testhaus')],
    floors: [syntheticFloor(FLOOR_ID, PROPERTY_ID, 'Erdgeschoss', 0)],
    rooms: [syntheticRoom(ROOM_ID, 'Küche', FLOOR_ID)],
    walls: [syntheticWall(WALL_ID, ROOM_ID, 'Nordwand')],
  });
  if (reads.kind !== 'ready') throw new Error('expected a ready access');
  const wallReads = { error: null as unknown, gone: false };
  let ids = 0;
  const repositories = {
    ...reads.repositories,
    wall: {
      listByRoom: (roomId: EntityId) => {
        if (wallReads.error !== null) throw wallReads.error;
        return wallReads.gone ? [] : reads.repositories.wall.listByRoom(roomId);
      },
      findById: (id: EntityId) => {
        if (wallReads.error !== null) throw wallReads.error;
        return wallReads.gone ? null : reads.repositories.wall.findById(id);
      },
    },
    photo: {
      findById: (id: EntityId) => rows.find((row) => row.id === id) ?? null,
      listByWall: (wallId: EntityId) => rows.filter((row) => row.wallId === wallId),
      create: (id: EntityId, input: PhotoInput) => {
        const plan = createPlans.shift();
        if (plan !== undefined && !plan.applied) throw plan.error;
        if (rows.some((row) => row.id === id)) {
          throw new DatabaseError({ code: 'entity-exists', entity: 'photo', id });
        }
        const row = syntheticPhoto(id, WALL_ID, input as Partial<Photo>);
        rows.push(row);
        if (plan !== undefined) throw plan.error;
        return { ok: true, value: row };
      },
    },
  };
  const access: ReadyDataAccess = {
    kind: 'ready',
    repositories: repositories as unknown as Repositories,
    newId: () => {
      ids += 1;
      return `019a0000-0000-7000-8000-00000000000${ids}`;
    },
  };
  const space = { free: STORAGE_RESERVE_BYTES };
  const pick = jest.fn<PhotoCaptureService['pick']>().mockResolvedValue(PICKED);
  const process = jest.fn<PhotoCaptureService['process']>().mockResolvedValue(PROCESSED);
  const contactSupport = jest.fn<PhotoCaptureService['contactSupport']>().mockResolvedValue(null);
  const discard = jest.fn<PhotoCaptureService['discard']>().mockResolvedValue(undefined);
  const service: PhotoCaptureService = {
    pick,
    camera: {
      readPermission: () => Promise.resolve('granted'),
      requestPermission: () => Promise.resolve('granted'),
      openAppSettings: () => Promise.resolve(true),
      freeStorage: () => space.free,
      mayShoot: () => Promise.resolve(),
    },
    process,
    discard,
    contactSupport,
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
        availableDiskSpace: () => space.free,
        photos: from.repositories.photo,
        newId: from.newId,
      }),
    openStorageSettings: null,
    seenAppErrors: new Set(),
    ...over,
  };
  return {
    access,
    service,
    pick,
    process,
    discard,
    contactSupport,
    writes,
    sync,
    guard,
    lock,
    rows,
    space,
    wallReads,
    failCreate: (error: unknown, applied = false) => createPlans.push({ error, applied }),
  };
}

type Setup = ReturnType<typeof setUp>;

/** The wall page above the overview in the Home tab, as in the app; "Mehr" is another tab. */
async function openWall({ access, service }: Setup) {
  function Layout() {
    return (
      <DataAccessProvider value={access}>
        <TabLayout />
      </DataAccessProvider>
    );
  }
  function WallRoute() {
    const { wallId } = useLocalSearchParams<{ wallId: string }>();
    return <WallDetailScreen wallId={wallId} resolveUri={() => null} photoCapture={service} />;
  }
  return renderRouter(
    {
      _layout: Layout,
      '(home)/_layout': {
        unstable_settings: { anchor: 'index' },
        default: () => <Stack />,
      },
      '(home)/index': () => <Text>Übersicht</Text>,
      '(home)/wall/[wallId]': WallRoute,
      search: () => <Text>Suche</Text>,
      documents: () => <Text>Dokumente</Text>,
      more: () => <Text>Mehr-Seite</Text>,
    },
    { initialUrl: `/wall/${WALL_ID}` },
  );
}

const button = (name: string) => screen.getByRole('button', { name });
const press = async (name: string) => {
  await fireEvent.press(button(name));
};
const pickPhoto = () => press('Foto aus der Galerie');

/** Two taps before React draws again, so the button is still there for the second one. */
async function doubleTap(name: string): Promise<void> {
  const tap = button(name).props.onClick as (event: object) => void;
  await act(async () => {
    tap({});
    tap({});
    await Promise.resolve();
  });
}

/** Picks a photo and waits for the save step. */
async function openSaveStep(setup: Setup) {
  const view = await openWall(setup);
  await pickPhoto();
  expect(await screen.findByRole('header', { name: 'Foto speichern' })).toBeOnTheScreen();
  return view;
}

async function pressBack(): Promise<void> {
  await act(async () => {
    expect([...mockBackListeners].reverse().some((listener) => listener() === true)).toBe(true);
    await Promise.resolve();
  });
}

/** On the open tab, the stack goes to its first screen a frame after the tap. */
async function tapHomeTab(): Promise<void> {
  await press('Home');
  // `renderRouter` runs on Jest's fake timers.
  await act(async () => {
    await jest.advanceTimersByTimeAsync(50);
  });
}

const restoreMayStart = ({ guard }: Setup): boolean => {
  const { started } = guard.startRestore();
  if (started) guard.finishRestore();
  return started;
};

/** Every text on the screen, for what no message may hold. */
const shownText = (): string => JSON.stringify(screen.toJSON());

let alert: AlertSpy;

beforeEach(() => {
  mockBackListeners.length = 0;
  alert = spyOnAlert();
  jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('a photo from the gallery', () => {
  it('is processed at once, saved only after "Speichern", and then shown in its stage', async () => {
    const setup = setUp();
    await openSaveStep(setup);

    expect(setup.process.mock.calls).toEqual([[PICKED.kind === 'picked' ? PICKED.image : null]]);
    expect(screen.getByText('Wand: Nordwand')).toBeOnTheScreen();
    expect(screen.getByRole('radio', { name: 'Vor dem Verputzen' })).toBeChecked();
    expect(setup.writes.calls).toEqual([]);
    expect(setup.rows).toEqual([]);

    await fireEvent.press(screen.getByRole('radio', { name: 'Rohbau' }));
    await press('Speichern');

    expect(await screen.findByRole('header', { name: 'Rohbau, 1 Foto' })).toBeOnTheScreen();
    expect(setup.rows).toEqual([
      expect.objectContaining({
        propertyId: PROPERTY_ID,
        roomId: ROOM_ID,
        wallId: WALL_ID,
        stage: 'shell',
        takenAt: TAKEN_AT,
        note: null,
      }),
    ]);
    expect(alert.shown()).toEqual([]);
    expect(restoreMayStart(setup)).toBe(true);
  });

  it('starts with the stage "Vor dem Verputzen"', async () => {
    const setup = setUp();
    await openSaveStep(setup);

    await press('Speichern');

    expect(
      await screen.findByRole('header', { name: 'Vor dem Verputzen, 1 Foto' }),
    ).toBeOnTheScreen();
  });

  it('changes nothing when the picker is closed, and can be started again', async () => {
    const setup = setUp();
    setup.pick.mockResolvedValueOnce({ kind: 'canceled' });
    await openWall(setup);

    await pickPhoto();

    expect(screen.getByText('An dieser Wand gibt es noch keine Fotos.')).toBeOnTheScreen();
    expect(setup.process).not.toHaveBeenCalled();
    await pickPhoto();
    expect(await screen.findByRole('header', { name: 'Foto speichern' })).toBeOnTheScreen();
  });

  it('opens one picker for a double tap', async () => {
    const picking = held<PickedPhoto>();
    const setup = setUp();
    setup.pick.mockReturnValue(picking.promise);
    await openWall(setup);

    await doubleTap('Foto aus der Galerie');

    expect(setup.pick).toHaveBeenCalledTimes(1);
  });

  it('shows that it waits for the photo, and an unchanged page when the picker is closed', async () => {
    const picking = held<PickedPhoto>();
    const setup = setUp();
    setup.pick.mockReturnValue(picking.promise);
    await openWall(setup);
    expect(screen.queryByText('Warten auf das Foto …')).toBeNull();

    await pickPhoto();

    expect(screen.getByText('Warten auf das Foto …')).toBeOnTheScreen();
    expect(button('Foto aus der Galerie')).toBeDisabled();
    expect(screen.getByRole('header', { name: 'Nordwand' })).toBeOnTheScreen();
    await act(async () => picking.resolve({ kind: 'canceled' }));
    expect(screen.queryByText('Warten auf das Foto …')).toBeNull();
    expect(button('Foto aus der Galerie')).toBeEnabled();
    expect(alert.shown()).toEqual([]);
  });

  // The library's copy still has its EXIF with GPS; only processing moves and deletes it
  // (ADR-0027 §8).
  const REFUSED: PhotoProcessingResult = {
    ok: false,
    failure: { kind: 'refused-structure', source: 'gallery' },
  };
  it.each([
    ['lost', 'processed', () => Promise.resolve(PROCESSED)],
    ['lost', 'refused', () => Promise.resolve(REFUSED)],
    ['left', 'processed', () => Promise.resolve(PROCESSED)],
    ['left', 'refused', () => Promise.resolve(REFUSED)],
    ['left', 'rejected', () => Promise.reject(new Error(SECRET))],
  ] as const)(
    'cleans up and drops a photo handed over after the screen is %s (%s)',
    async (way, _outcome, process) => {
      const picking = held<PickedPhoto>();
      const setup = setUp();
      setup.pick.mockReturnValue(picking.promise);
      setup.process.mockImplementation(process);
      const view = await openWall(setup);
      await pickPhoto();
      if (way === 'lost') await view.unmount();
      else await act(async () => router.back());

      await act(async () => {
        picking.resolve(PICKED);
        await Promise.resolve();
      });

      expect(setup.process.mock.calls).toEqual([[PICKED.kind === 'picked' ? PICKED.image : null]]);
      expect(setup.service.seenAppErrors.size).toBe(0);
      expect(setup.writes.calls).toEqual([]);
      if (way === 'lost') return;
      expect(view.getPathname()).toBe('/');
      await act(async () => router.push(`/wall/${WALL_ID}`));
      expect(button('Foto aus der Galerie')).toBeEnabled();
      expect(screen.queryByRole('header', { name: /^Foto / })).toBeNull();
    },
  );

  it.each(['canceled', 'not-loaded'] as const)(
    'ignores a picker that answers "%s" after the screen is left',
    async (kind) => {
      const picking = held<PickedPhoto>();
      const setup = setUp();
      setup.pick.mockReturnValue(picking.promise);
      await openWall(setup);
      await pickPhoto();
      await act(async () => router.back());

      await act(async () => picking.resolve({ kind }));

      expect(setup.process).not.toHaveBeenCalled();
      expect(screen.getByText('Übersicht')).toBeOnTheScreen();
    },
  );

  describe('while the picker still waits to open (#540)', () => {
    /** A picker like `pickPhotoFromGallery`: it waits, asks whether its run counts, then opens. */
    function waitingPicker(setup: Setup) {
      const waiting = held<undefined>();
      const opened = jest.fn();
      setup.pick.mockImplementation(async (isCurrent) => {
        await waiting.promise;
        if (!isCurrent()) return { kind: 'canceled' };
        opened();
        return PICKED;
      });
      const endWait = () =>
        act(async () => {
          waiting.resolve(undefined);
          await Promise.resolve();
        });
      return { opened, endWait };
    }

    it.each(['left', 'lost'] as const)(
      'opens no picker once the screen is %s, and ends silently',
      async (way) => {
        const setup = setUp();
        const { opened, endWait } = waitingPicker(setup);
        const view = await openWall(setup);
        await pickPhoto();
        if (way === 'lost') await view.unmount();
        else await act(async () => router.back());

        await endWait();

        expect(opened).not.toHaveBeenCalled();
        expect(setup.process).not.toHaveBeenCalled();
        expect(setup.service.seenAppErrors.size).toBe(0);
        expect(setup.writes.calls).toEqual([]);
        expect(alert.shown()).toEqual([]);
        if (way === 'lost') return;
        expect(screen.getByText('Übersicht')).toBeOnTheScreen();
        await act(async () => router.push(`/wall/${WALL_ID}`));
        expect(button('Foto aus der Galerie')).toBeEnabled();
        expect(screen.queryByText('Warten auf das Foto …')).toBeNull();
        expect(screen.queryByRole('header', { name: /^Foto / })).toBeNull();
      },
    );

    it('opens the picker as before while the user stays on the page', async () => {
      const setup = setUp();
      const { opened, endWait } = waitingPicker(setup);
      await openWall(setup);
      await pickPhoto();
      expect(screen.getByText('Warten auf das Foto …')).toBeOnTheScreen();

      await endWait();

      expect(opened).toHaveBeenCalledTimes(1);
      expect(await screen.findByRole('header', { name: 'Foto speichern' })).toBeOnTheScreen();
    });
  });

  it('shows progress while it is processed; back asks and drops the late result', async () => {
    const processing = held<PhotoProcessingResult>();
    const setup = setUp();
    setup.process.mockReturnValue(processing.promise);
    await openWall(setup);
    await pickPhoto();
    expect(await screen.findByText('Foto wird aufbereitet …')).toBeOnTheScreen();

    await pressBack();
    await alert.press('Verwerfen');

    expect(button('Foto aus der Galerie')).toBeOnTheScreen();
    await act(async () => {
      processing.resolve(PROCESSED);
      await Promise.resolve();
    });
    expect(screen.queryByRole('header', { name: 'Foto speichern' })).toBeNull();
  });
});

describe('a photo that cannot be loaded or processed', () => {
  /** Lets the picker or the pipeline fail with `failure`, then shows the message. */
  async function openFailure(setup: Setup, failure: PhotoProcessingResult | 'not-loaded') {
    if (failure === 'not-loaded') setup.pick.mockResolvedValue({ kind: 'not-loaded' });
    else setup.process.mockResolvedValue(failure);
    const view = await openWall(setup);
    await pickPhoto();
    await findFailure();
    return view;
  }
  const findFailure = () => screen.findByRole('header', { name: /^Foto (nicht|kann nicht) / });
  /** The ways out in the order they are shown, the main one first. */
  const labels = () => {
    const place = (name: string) => shownText().indexOf(`"${name}"`);
    return [
      'Anderes Foto wählen',
      'Mit der Kamera aufnehmen',
      'Erneut aufnehmen',
      'Erneut versuchen',
      'Speicher verwalten',
      'Problem melden',
    ]
      .filter((name) => screen.queryByRole('button', { name }) !== null)
      .sort((one, other) => place(one) - place(other));
  };

  it.each([
    ['not-loaded', 'Online-Speicher', ['Erneut versuchen']],
    [
      { kind: 'unsupported-format', source: 'gallery', format: 'heic' },
      'HEIC-Format',
      ['Mit der Kamera aufnehmen', 'Anderes Foto wählen'],
    ],
    [
      { kind: 'decode-failed', source: 'gallery' },
      'beschädigt',
      ['Anderes Foto wählen', 'Mit der Kamera aufnehmen'],
    ],
    [{ kind: 'cache-io', step: 'move' }, 'iPhone-Speicher', ['Erneut versuchen']],
    [
      { kind: 'refused-structure', source: 'gallery' },
      'Fehler der App',
      ['Erneut versuchen', 'Problem melden'],
    ],
    [
      { kind: 'orientation-not-applied', source: 'gallery' },
      'Fehler der App',
      ['Erneut versuchen', 'Problem melden'],
    ],
  ] as const)('explains %j with its ways out', async (failure, text, buttons) => {
    const setup = setUp();
    const { getPathname } = await openFailure(
      setup,
      failure === 'not-loaded' ? failure : { ok: false, failure },
    );

    expect(screen.getByText(text, { exact: false })).toBeOnTheScreen();
    expect(labels()).toEqual(buttons);
    expect(shownText()).not.toMatch(/IMG_0815|image\/heic|file:/);

    // Without a photo there is nothing to ask: back leads to the wall's page.
    await pressBack();
    expect(alert.shown()).toEqual([]);
    expect(button('Foto aus der Galerie')).toBeOnTheScreen();
    expect(getPathname()).toBe(`/wall/${WALL_ID}`);
  });

  it('explains an error the pipeline did not expect, without its text', async () => {
    const setup = setUp();
    setup.process.mockRejectedValue(new Error(SECRET));
    await openWall(setup);

    await pickPhoto();

    expect(await screen.findByRole('header', { name: 'Foto nicht geladen' })).toBeOnTheScreen();
    expect(shownText()).not.toContain('IMG_0815');
    // Whoever saves the photo on the device first learns what becomes of that copy (#648).
    expect(shownText()).toMatch(
      /auf dem Gerät speichern.*Kopie bleibt außerhalb von Heimro.*lässt sie sich löschen/,
    );
  });

  it('offers the storage settings where the app can open them, and the way there if not', async () => {
    const openStorageSettings = jest.fn(() => Promise.resolve(false));
    const setup = setUp({ openStorageSettings });
    await openFailure(setup, { ok: false, failure: { kind: 'cache-io', step: 'save' } });
    expect(labels()).toEqual(['Speicher verwalten', 'Erneut versuchen']);
    expect(shownText()).not.toContain('iPhone');

    await press('Speicher verwalten');

    expect(openStorageSettings).toHaveBeenCalledTimes(1);
    expect(alert.last().title).toBe('Einstellungen nicht geöffnet');
  });

  it('picks another photo from the message', async () => {
    const setup = setUp();
    await openFailure(setup, {
      ok: false,
      failure: { kind: 'decode-failed', source: 'gallery' },
    });
    setup.process.mockResolvedValue(PROCESSED);

    await press('Anderes Foto wählen');

    expect(await screen.findByRole('header', { name: 'Foto speichern' })).toBeOnTheScreen();
    expect(setup.pick).toHaveBeenCalledTimes(2);
  });

  it('takes the photo with the camera instead and stores it like one from the gallery', async () => {
    const setup = setUp();
    await openFailure(setup, {
      ok: false,
      failure: { kind: 'unsupported-format', source: 'gallery', format: 'heic' },
    });
    setup.process.mockResolvedValue(PROCESSED);
    takePicture.mockResolvedValue({ uri: SECRET, width: 12, height: 9, format: 'jpg' });

    await press('Mit der Kamera aufnehmen');
    await screen.findByRole('image', { name: 'Kamerabild' });
    await cameraGetsReady();
    await press('Auslösen');
    await screen.findByRole('header', { name: 'Foto speichern' });
    expect(setup.rows).toEqual([]);
    await press('Speichern');

    await screen.findByRole('header', { name: 'Vor dem Verputzen, 1 Foto' });
    expect(setup.process).toHaveBeenLastCalledWith({ source: 'camera', uri: SECRET });
    expect(setup.rows).toEqual([
      expect.objectContaining({ wallId: WALL_ID, stage: 'before_plaster', takenAt: TAKEN_AT }),
    ]);
  });

  it('offers one retry for an app error; when the kind repeats, only reporting it is left', async () => {
    const setup = setUp();
    await openFailure(setup, {
      ok: false,
      failure: { kind: 'verification-failed', source: 'gallery' },
    });

    await press('Erneut versuchen');
    expect(await screen.findByText('wieder nicht sicher', { exact: false })).toBeOnTheScreen();
    expect(labels()).toEqual(['Problem melden']);

    await press('Problem melden');
    expect(setup.contactSupport.mock.calls).toEqual([
      [
        {
          code: 'verification-failed',
          details: ['verify'],
          versions: expect.objectContaining({ os: expect.stringMatching(/^ios /) }),
        },
      ],
    ]);

    // Another kind of app error has its own retry, also after leaving the message.
    await press('Abbrechen');
    setup.process.mockResolvedValue({
      ok: false,
      failure: { kind: 'refused-structure', source: 'gallery' },
    });
    await pickPhoto();
    await findFailure();
    expect(labels()).toEqual(['Erneut versuchen', 'Problem melden']);
  });
});

describe('saving the photo', () => {
  it('stores one photo for a double tap', async () => {
    const setup = setUp();
    await openSaveStep(setup);

    await doubleTap('Speichern');

    await screen.findByRole('header', { name: 'Vor dem Verputzen, 1 Foto' });
    expect(setup.rows).toHaveLength(1);
    expect(setup.writes.written.size).toBe(1);
  });

  it('shows progress while it waits for the capture lock', async () => {
    const setup = setUp();
    const cleanup = held<void>();
    await openSaveStep(setup);
    void setup.lock.runExclusive(() => cleanup.promise);

    await press('Speichern');

    expect(screen.getByText('Foto wird gespeichert …')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Speichern' })).toBeNull();
    expect(screen.getByRole('radio', { name: 'Fertig' })).toBeDisabled();
    await act(async () => cleanup.resolve());
    await screen.findByRole('header', { name: 'Vor dem Verputzen, 1 Foto' });
  });

  it('keeps the photo and the stage after an error, and the retry stores one photo', async () => {
    const setup = setUp();
    setup.sync.rejectNext(new Error(SECRET));
    await openSaveStep(setup);
    await fireEvent.press(screen.getByRole('radio', { name: 'Fertig' }));

    await press('Speichern');
    expect(await screen.findByRole('header', { name: 'Foto nicht gespeichert' })).toBeOnTheScreen();
    expect(screen.getByRole('radio', { name: 'Fertig' })).toBeChecked();
    // Surely nothing is stored, so the input can still be changed.
    expect(screen.getByRole('radio', { name: 'Rohbau' })).toBeEnabled();
    expect(shownText()).not.toContain('IMG_0815');
    expect(setup.rows).toEqual([]);

    await press('Erneut versuchen');

    expect(await screen.findByRole('header', { name: 'Fertig, 1 Foto' })).toBeOnTheScreen();
    expect(setup.rows).toHaveLength(1);
  });

  it('leaves out "Speicher verwalten" where the app cannot open the settings', async () => {
    const setup = setUp();
    setup.space.free = 0;
    await openSaveStep(setup);

    await press('Speichern');

    expect(await screen.findByText('weniger als 200 MB', { exact: false })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Speicher verwalten' })).toBeNull();
    expect(button('Erneut versuchen')).toBeOnTheScreen();
  });

  it('an unclear outcome never says "not saved"; the retry finds the stored photo', async () => {
    const setup = setUp();
    setup.failCreate(COMMIT_FAILED, true);
    await openSaveStep(setup);

    await press('Speichern');
    expect(
      await screen.findByRole('header', { name: 'Speichern nicht bestätigt' }),
    ).toBeOnTheScreen();

    await press('Erneut versuchen');

    await screen.findByRole('header', { name: 'Vor dem Verputzen, 1 Foto' });
    expect(setup.rows).toHaveLength(1);
  });

  it('giving up an unclear save shows the photo as saved if it is stored', async () => {
    const setup = setUp();
    setup.failCreate(COMMIT_FAILED, true);
    await openSaveStep(setup);
    await press('Speichern');
    await screen.findByRole('header', { name: 'Speichern nicht bestätigt' });

    await press('Abbrechen');

    expect(alert.shown().map(({ title }) => title)).toEqual(['Foto ist gespeichert']);
    expect(screen.getByRole('header', { name: 'Vor dem Verputzen, 1 Foto' })).toBeOnTheScreen();
    expect(restoreMayStart(setup)).toBe(true);
    await alert.press('OK');
    expect(setup.rows).toHaveLength(1);
  });

  it('giving up an unclear save asks to look if Heimro does not find the photo', async () => {
    const setup = setUp();
    setup.failCreate(COMMIT_FAILED);
    await openSaveStep(setup);
    await press('Speichern');
    await screen.findByRole('header', { name: 'Speichern nicht bestätigt' });

    await press('Abbrechen');
    expect(alert.last().title).toBe('Foto verwerfen?');
    expect(alert.last().message).toContain('vielleicht schon gespeichert');
    await alert.press('Verwerfen');

    expect(screen.getByText('An dieser Wand gibt es noch keine Fotos.')).toBeOnTheScreen();
  });

  it('while an unclear save may have stored it, nothing of the input can be changed', async () => {
    const setup = setUp();
    setup.failCreate(COMMIT_FAILED);
    await openSaveStep(setup);

    await press('Speichern');
    await screen.findByRole('header', { name: 'Speichern nicht bestätigt' });

    expect(screen.getByRole('radio', { name: 'Rohbau' })).toBeDisabled();
    expect(screen.getByLabelText('Notiz (freiwillig)')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Andere Wand wählen' })).toBeNull();
    expect(screen.getByText('Wand: Nordwand')).toBeOnTheScreen();
    expect(screen.getByText('lassen sich gerade nicht ändern', { exact: false })).toBeVisible();
  });

  it('a change after a failed save is what the next attempt stores, once', async () => {
    const setup = setUp();
    setup.failCreate(new WritesBlockedError());
    await openSaveStep(setup);
    await press('Speichern');
    await screen.findByRole('header', { name: 'Foto nicht gespeichert' });

    await fireEvent.press(screen.getByRole('radio', { name: 'Rohbau' }));
    await fireEvent.changeText(screen.getByLabelText('Notiz (freiwillig)'), 'Leitung links');
    await press('Erneut versuchen');

    await screen.findByRole('header', { name: 'Rohbau, 1 Foto' });
    expect(setup.rows).toEqual([
      expect.objectContaining({ stage: 'shell', note: 'Leitung links' }),
    ]);
    expect(restoreMayStart(setup)).toBe(true);
  });

  describe('a change after a failed save that cannot be saved either', () => {
    const typeNote = (note: string) =>
      fireEvent.changeText(screen.getByLabelText('Notiz (freiwillig)'), note);

    /** A failed save whose next attempt is refused for its note. */
    async function openRefusedNote() {
      const setup = setUp();
      setup.failCreate(new WritesBlockedError());
      await openSaveStep(setup);
      await press('Speichern');
      await screen.findByRole('header', { name: 'Foto nicht gespeichert' });
      await typeNote('x'.repeat(100_000));
      await press('Erneut versuchen');
      expect(screen.getByText(/^Die Notiz ist 100/)).toBeOnTheScreen();
      return setup;
    }

    it.each(['', 'kurz'])('keeps a restore away until the photo is stored (%j)', async (note) => {
      const setup = await openRefusedNote();
      expect(setup.guard.startRestore()).toEqual({ started: false, reason: 'save-open' });

      await typeNote(note);
      await press('Speichern');

      await screen.findByRole('header', { name: 'Vor dem Verputzen, 1 Foto' });
      expect(setup.rows).toEqual([expect.objectContaining({ note: note === '' ? null : note })]);
      expect(restoreMayStart(setup)).toBe(true);
    });

    it('lets a restore start once the photo is discarded', async () => {
      const setup = await openRefusedNote();

      await press('Abbrechen');
      await alert.press('Verwerfen');

      expect(setup.rows).toEqual([]);
      expect(restoreMayStart(setup)).toBe(true);
    });

    it('keeps a restore away while the wall is gone', async () => {
      const setup = setUp();
      setup.failCreate(new WritesBlockedError());
      await openSaveStep(setup);
      await press('Speichern');
      await screen.findByRole('header', { name: 'Foto nicht gespeichert' });
      await fireEvent.press(screen.getByRole('radio', { name: 'Fertig' }));
      setup.wallReads.gone = true;

      await press('Erneut versuchen');

      expect(await screen.findByText('unter „Mehr“ im Papierkorb', { exact: false })).toBeVisible();
      expect(setup.guard.startRestore()).toEqual({ started: false, reason: 'save-open' });
    });
  });

  it('keeps the photo while the wall is in the trash, and saves it once it is back', async () => {
    const setup = setUp();
    await openSaveStep(setup);
    setup.wallReads.gone = true;

    await press('Speichern');
    expect(await screen.findByText('unter „Mehr“ im Papierkorb', { exact: false })).toBeVisible();
    expect(setup.writes.calls).toEqual([]);

    // Nothing was tried with the first stage, so it can still be changed.
    await fireEvent.press(screen.getByRole('radio', { name: 'Fertig' }));
    setup.wallReads.gone = false;
    await press('Erneut versuchen');
    await screen.findByRole('header', { name: 'Fertig, 1 Foto' });
    expect(setup.rows).toEqual([expect.objectContaining({ stage: 'finished' })]);
  });

  it('explains a failed read of the wall and keeps the photo', async () => {
    const setup = setUp();
    await openSaveStep(setup);
    setup.wallReads.error = new Error(SECRET);

    await press('Speichern');

    expect(await screen.findByText('Fehler gemeldet', { exact: false })).toBeOnTheScreen();
    expect(shownText()).not.toContain('IMG_0815');
    setup.wallReads.error = null;
    await press('Erneut versuchen');
    await screen.findByRole('header', { name: 'Vor dem Verputzen, 1 Foto' });
  });

  it.each([
    ['a restart is needed', (setup: Setup) => (setup.wallReads.error = new RestartRequiredError())],
    ['the data was replaced', (setup: Setup) => (setup.wallReads.error = new DataReplacedError())],
    ['a restore runs', (setup: Setup) => setup.guard.startRestore()],
  ])('offers only to close when %s', async (_case, prepare) => {
    const setup = setUp();
    await openSaveStep(setup);
    prepare(setup);
    const editHint = 'Stufe und Notiz lassen sich nach dem Speichern über „Bearbeiten“ ändern.';
    expect(screen.getByText(editHint)).toBeOnTheScreen();

    await press('Speichern');
    await screen.findByRole('header', { name: 'Foto nicht gespeichert' });
    expect(screen.queryByText(editHint, { exact: false })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Erneut versuchen' })).toBeNull();
    expect(screen.getByRole('radio', { name: 'Fertig' })).toBeDisabled();
    setup.wallReads.error = null;
    await press('Schließen');

    expect(alert.shown()).toEqual([]);
    expect(button('Foto aus der Galerie')).toBeOnTheScreen();
    expect(setup.rows).toEqual([]);
  });

  it('shows a message even for a photo the save refuses as invalid', async () => {
    const setup = setUp({ openSave: () => ({ kind: 'invalid', issues: [] }) });
    await openSaveStep(setup);

    await press('Speichern');

    expect(await screen.findByRole('header', { name: 'Foto nicht gespeichert' })).toBeOnTheScreen();
    expect(button('Erneut versuchen')).toBeOnTheScreen();
  });
});

describe('leaving a photo that is not saved (ADR-0035)', () => {
  it.each([
    ['"Abbrechen"', () => press('Abbrechen')],
    ['the back button', pressBack],
    ['a tap on the Home tab', tapHomeTab],
  ])('%s asks first, once; "Behalten" keeps the photo', async (_way, leave) => {
    const setup = setUp();
    const { getPathname } = await openSaveStep(setup);
    await fireEvent.press(screen.getByRole('radio', { name: 'Fertig' }));

    await leave();
    await leave();

    expect(alert.shown()).toHaveLength(1);
    expect(alert.last()).toMatchObject({ title: 'Foto verwerfen?' });
    expect(alert.last().buttons.map(({ text }) => text)).toEqual(['Behalten', 'Verwerfen']);
    await alert.dismiss();
    expect(screen.getByRole('radio', { name: 'Fertig' })).toBeChecked();

    await leave();
    await alert.press('Behalten');
    expect(screen.getByRole('header', { name: 'Foto speichern' })).toBeOnTheScreen();

    await leave();
    await alert.press('Verwerfen');
    expect(getPathname()).toBe(`/wall/${WALL_ID}`);
    expect(screen.getByText('An dieser Wand gibt es noch keine Fotos.')).toBeOnTheScreen();
    expect(setup.writes.calls).toEqual([]);
  });

  it('back works as before once the photo is dropped', async () => {
    const setup = setUp();
    const { getPathname } = await openSaveStep(setup);
    await press('Abbrechen');
    await alert.press('Verwerfen');

    await pressBack();

    expect(getPathname()).toBe('/');
  });

  it('a discard while the file is synced stores no photo, and a restore waits for the step', async () => {
    const setup = setUp();
    const sync = setup.sync.holdNext();
    await openSaveStep(setup);
    await press('Speichern');
    await act(() => sync.called);
    expect(setup.guard.startRestore()).toEqual({ started: false, reason: 'save-open' });

    await press('Abbrechen');
    await alert.press('Verwerfen');

    expect(button('Foto aus der Galerie')).toBeOnTheScreen();
    expect(setup.guard.startRestore()).toEqual({ started: false, reason: 'save-step-running' });
    await act(async () => {
      sync.resolve();
      await setup.guard.whenEndedStepsSettled();
    });
    expect(setup.rows).toEqual([]);
    expect(restoreMayStart(setup)).toBe(true);
  });

  /** The open dialog keeps its text, so the text must be true whichever way the save ends. */
  const expectOpenOutcome = (): void => {
    const { title, message } = alert.last();
    expect(title).toBe('Foto verwerfen?');
    expect(message).toMatch(/vielleicht/i);
    expect(message).toContain('zuerst bei den Fotos der gewählten Wand nachsehen');
    expect(message).not.toMatch(/nicht (in Heimro )?gespeichert|gerade/);
  };

  it('a save that finishes while the question is open is kept, whatever the answer', async () => {
    const setup = setUp();
    const sync = setup.sync.holdNext();
    await openSaveStep(setup);
    await press('Speichern');
    await act(() => sync.called);
    await press('Abbrechen');
    expectOpenOutcome();

    await act(async () => sync.resolve());
    await screen.findByRole('header', { name: 'Vor dem Verputzen, 1 Foto' });
    await alert.press('Verwerfen');

    expect(alert.shown()).toHaveLength(1);
    expect(screen.getByRole('header', { name: 'Vor dem Verputzen, 1 Foto' })).toBeOnTheScreen();
    expect(setup.rows).toHaveLength(1);
  });

  it('a save that ends unclear while the question is open was never called "not saved"', async () => {
    const setup = setUp();
    setup.failCreate(COMMIT_FAILED, true);
    const sync = setup.sync.holdNext();
    await openSaveStep(setup);
    await press('Speichern');
    await act(() => sync.called);
    await press('Abbrechen');
    expectOpenOutcome();

    await act(async () => sync.resolve());
    await screen.findByRole('header', { name: 'Speichern nicht bestätigt' });
    await alert.press('Verwerfen');

    // It was stored after all, and the user is told.
    expect(alert.shown()).toHaveLength(2);
    expect(alert.last().title).toBe('Foto ist gespeichert');
    expect(screen.getByRole('header', { name: 'Vor dem Verputzen, 1 Foto' })).toBeOnTheScreen();
  });

  it('back during the retry of an unclear save still says that the photo may be saved', async () => {
    const setup = setUp();
    setup.failCreate(COMMIT_FAILED, true);
    await openSaveStep(setup);
    await press('Speichern');
    await screen.findByRole('header', { name: 'Speichern nicht bestätigt' });
    const cleanup = held<void>();
    void setup.lock.runExclusive(() => cleanup.promise);
    await press('Erneut versuchen');
    expect(screen.getByText('Foto wird gespeichert …')).toBeOnTheScreen();

    await pressBack();

    expectOpenOutcome();
    expect(alert.last().message).toContain('vielleicht schon gespeichert');
    await alert.press('Verwerfen');
    await act(async () => cleanup.resolve());
    expect(screen.getByRole('header', { name: 'Vor dem Verputzen, 1 Foto' })).toBeOnTheScreen();
    expect(setup.rows).toHaveLength(1);
  });

  it('says that the photo is not saved after an attempt that surely stored nothing', async () => {
    const setup = setUp();
    setup.sync.rejectNext(new Error(SECRET));
    await openSaveStep(setup);
    await press('Speichern');
    await screen.findByRole('header', { name: 'Foto nicht gespeichert' });

    await press('Abbrechen');

    expect(alert.last().message).toContain('noch nicht in Heimro gespeichert');
  });

  it('another tab keeps a waiting error with the photo, and a restore stays refused', async () => {
    const setup = setUp();
    setup.failCreate(new WritesBlockedError());
    await openSaveStep(setup);
    await press('Speichern');
    await screen.findByRole('header', { name: 'Foto nicht gespeichert' });

    await press('Mehr');
    expect(screen.getByText('Mehr-Seite')).toBeOnTheScreen();
    expect(alert.shown()).toEqual([]);
    expect(setup.guard.startRestore()).toEqual({ started: false, reason: 'save-open' });

    await press('Home');
    await press('Erneut versuchen');
    await screen.findByRole('header', { name: 'Vor dem Verputzen, 1 Foto' });
  });

  // #516: no save is open before the first "Speichern", and a restore would drop the photo without a word.
  it('no restore starts from the picker on until the photo is saved or dropped', async () => {
    // The app's own guard, as the hook uses it: the one of the restore.
    const mayStart = () => restoreMayStart({ guard: appFileSaveGuard() } as Setup);
    const processed = held<PhotoProcessingResult>();
    const picked = held<PickedPhoto>();
    const setup = setUp();
    setup.pick.mockReturnValueOnce(picked.promise);
    setup.process.mockReturnValueOnce(processed.promise);
    await openWall(setup);
    expect(mayStart()).toBe(true);

    await pickPhoto();
    expect(mayStart()).toBe(false);
    await act(async () => picked.resolve(PICKED));
    expect(mayStart()).toBe(false);
    await act(async () => processed.resolve(PROCESSED));
    await screen.findByRole('header', { name: 'Foto speichern' });
    await press('Mehr');
    expect(appFileSaveGuard().startRestore()).toEqual({ started: false, reason: 'save-open' });

    await press('Home');
    await press('Abbrechen');
    await alert.press('Verwerfen');
    expect(mayStart()).toBe(true);

    await pickPhoto();
    await screen.findByRole('header', { name: 'Foto speichern' });
    await press('Speichern');
    await screen.findByRole('header', { name: 'Vor dem Verputzen, 1 Foto' });
    expect(mayStart()).toBe(true);
  });

  it('a photo that could not be processed keeps no restore away', async () => {
    const setup = setUp({ process: () => Promise.reject(new Error('test')) });
    await openWall(setup);
    await pickPhoto();
    await screen.findByRole('header', { name: 'Foto nicht geladen' });

    expect(appFileSaveGuard().startRestore()).toEqual({ started: true });
    appFileSaveGuard().finishRestore();
  });

  it('a save goes on while another tab is open', async () => {
    const setup = setUp();
    const sync = setup.sync.holdNext();
    await openSaveStep(setup);
    await press('Speichern');
    await act(() => sync.called);

    await press('Mehr');
    await act(async () => sync.resolve());

    await waitFor(() => expect(setup.rows).toHaveLength(1));
    await press('Home');
    expect(screen.getByRole('header', { name: 'Vor dem Verputzen, 1 Foto' })).toBeOnTheScreen();
  });

  it('a lost screen ends the save: no photo, and a restore may start', async () => {
    const setup = setUp();
    const sync = setup.sync.holdNext();
    const view = await openSaveStep(setup);
    await press('Speichern');
    await act(() => sync.called);

    await view.unmount();
    await act(async () => {
      sync.resolve();
      await setup.guard.whenEndedStepsSettled();
    });

    expect(setup.rows).toEqual([]);
    expect(restoreMayStart(setup)).toBe(true);
  });
});
