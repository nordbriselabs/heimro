// A photo from the camera on the wall page (#295), in Expo Router's real tabs and stack: permission,
// preview, shutter, and the camera given back. The camera, the pipeline and the save are scripted;
// photo-capture.test.tsx takes a camera photo through the real save. Synthetic data only.
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { STORAGE_RESERVE_BYTES } from '@nordbrise/home-core';
import type { CameraCapturedPicture } from 'expo-camera';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { act, fireEvent, renderRouter, screen } from 'expo-router/testing-library';
import { AccessibilityInfo, AppState, Dimensions, Text, type AppStateStatus } from 'react-native';

import TabLayout from '../../../app/(tabs)/_layout';
import { stripAndVerifyJpeg } from '../../../domain/photos/verified-jpeg';
import type { CameraService } from '../../../features/photos/use-camera-access';
import type { PhotoCaptureService } from '../../../features/photos/use-photo-capture';
import { WallDetailScreen } from '../../../features/walls/wall-detail-screen';
import { DataAccessProvider } from '../../../services/data-access/data-access-context';
import { startCleanupOnce, type StartCleanupOutcome } from '../../../services/backup/start-cleanup';
import { appFileSaveGuard } from '../../../services/files/file-save-guard';
import { cameraMayShoot, type CameraPermission } from '../../../services/photos/device-camera';
import type {
  PhotoProcessingFailure,
  PhotoProcessingResult,
} from '../../../services/photos/photo-pipeline';
import { spyOnAlert, type AlertSpy } from '../../../test-support/alert-spy';
import {
  cameraFailsToStart,
  cameraGetsReady,
  cameraProps,
  camerasOn,
  takePicture,
} from '../../../test-support/fake-camera-view';
import {
  fakeReadAccess,
  syntheticFloor,
  syntheticProperty,
  syntheticRoom,
  syntheticWall,
} from '../../../test-support/fake-read-access';
import { syntheticJpeg } from '../../../test-support/synthetic-jpeg';

jest.mock('expo-camera', () => ({
  CameraView: jest.requireActual<typeof import('../../../test-support/fake-camera-view')>(
    '../../../test-support/fake-camera-view',
  ).FakeCameraView,
}));

const PROPERTY_ID = '019a0000-0000-7000-8000-0000000000a1';
const FLOOR_ID = '019a0000-0000-7000-8000-0000000000a2';
const ROOM_ID = '019a0000-0000-7000-8000-0000000000a3';
const WALL_ID = '019a0000-0000-7000-8000-0000000000a4';

const CHECKED = stripAndVerifyJpeg(syntheticJpeg({ width: 12, height: 9 }), {
  widthPx: 12,
  heightPx: 9,
});
if (!CHECKED.ok) throw new Error('synthetic JPEG did not verify');
const { jpeg } = CHECKED;
/** A processed photo; `takenAt` tells two of them apart. */
const processed = (takenAt: number): PhotoProcessingResult => ({
  ok: true,
  photo: { jpeg, takenAt },
});

const picture = (name: string): CameraCapturedPicture => ({
  uri: `file:///cache/Camera/${name}.jpg`,
  width: 12,
  height: 9,
  format: 'jpg',
  exif: { Orientation: 1 },
});
const imageOf = (name: string) => ({
  source: 'camera',
  uri: `file:///cache/Camera/${name}.jpg`,
  exif: { Orientation: 1 },
});

/** A promise the test settles. */
function held<T>() {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: Error) => void = () => undefined;
  const promise = new Promise<T>((settle, fail) => {
    resolve = settle;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function setUp({
  permission = 'granted',
  openStorageSettings = null,
  mayShoot = () => Promise.resolve(),
}: {
  readonly permission?: CameraPermission;
  readonly openStorageSettings?: PhotoCaptureService['openStorageSettings'];
  readonly mayShoot?: CameraService['mayShoot'];
} = {}) {
  const device = { free: STORAGE_RESERVE_BYTES as number | null };
  const readPermission = jest.fn<CameraService['readPermission']>().mockResolvedValue(permission);
  const requestPermission = jest
    .fn<CameraService['requestPermission']>()
    .mockResolvedValue('denied');
  const openAppSettings = jest.fn<CameraService['openAppSettings']>().mockResolvedValue(true);
  const pick = jest.fn<PhotoCaptureService['pick']>().mockResolvedValue({
    kind: 'picked',
    image: { source: 'gallery', uri: 'file:///cache/ImagePicker/synthetic.jpeg' },
  });
  const process = jest
    .fn<PhotoCaptureService['process']>()
    .mockResolvedValue(processed(1_763_812_800_000));
  const openSave = jest.fn<PhotoCaptureService['openSave']>().mockReturnValue({
    kind: 'invalid',
    issues: [],
  });
  const discard = jest.fn<PhotoCaptureService['discard']>().mockResolvedValue(undefined);
  const service: PhotoCaptureService = {
    pick,
    camera: {
      readPermission,
      requestPermission,
      openAppSettings,
      freeStorage: () => device.free,
      mayShoot,
    },
    process,
    discard,
    openSave,
    contactSupport: () => Promise.resolve(),
    openStorageSettings,
    seenAppErrors: new Set(),
  };
  return {
    service,
    device,
    readPermission,
    requestPermission,
    openAppSettings,
    pick,
    process,
    discard,
    openSave,
  };
}

type Setup = ReturnType<typeof setUp>;

async function openWall({ service }: Setup) {
  const access = fakeReadAccess({
    properties: [syntheticProperty(PROPERTY_ID, 'Testhaus')],
    floors: [syntheticFloor(FLOOR_ID, PROPERTY_ID, 'Erdgeschoss', 0)],
    rooms: [syntheticRoom(ROOM_ID, 'Küche', FLOOR_ID)],
    walls: [syntheticWall(WALL_ID, ROOM_ID, 'Nordwand')],
  });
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
      '(home)/_layout': { unstable_settings: { anchor: 'index' }, default: () => <Stack /> },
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

/** Opens the camera on the wall page and, with the permission, waits until it is ready. */
async function openCamera(setup: Setup) {
  const view = await openWall(setup);
  await press('Foto aufnehmen');
  await screen.findByRole('image', { name: 'Kamerabild' });
  await cameraGetsReady();
  return view;
}

const listeners = new Set<(state: AppStateStatus) => void>();

/** The system moves the app; React Native updates `currentState` before it tells any listener. */
const appGoes = (state: AppStateStatus) =>
  act(async () => {
    AppState.currentState = state;
    for (const listener of [...listeners]) listener(state);
    await Promise.resolve();
  });

const shownText = (): string => JSON.stringify(screen.toJSON());
const saveStep = () => screen.queryByRole('header', { name: 'Foto speichern' });

/** Starts a shot that the test ends. */
async function startShot() {
  const shot = held<CameraCapturedPicture>();
  takePicture.mockReturnValueOnce(shot.promise);
  await press('Auslösen');
  return shot;
}

/** Starts a shot, leaves the app during it, and comes back to a camera that is ready again. */
async function interruptedShot() {
  const shot = await startShot();
  await appGoes('background');
  await appGoes('active');
  await cameraGetsReady();
  return shot;
}

let alert: AlertSpy;

beforeEach(() => {
  alert = spyOnAlert();
  takePicture.mockReset().mockResolvedValue(picture('synthetic'));
  jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => undefined);
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
    const changed = listener as (state: AppStateStatus) => void;
    listeners.add(changed);
    return { remove: () => void listeners.delete(changed) };
  });
});

afterEach(() => {
  jest.restoreAllMocks();
  listeners.clear();
  AppState.currentState = 'active';
});

describe('the camera permission', () => {
  it('is neither read nor asked for before the user opens the camera', async () => {
    const setup = setUp({ permission: 'askable' });
    setup.requestPermission.mockResolvedValue('granted');
    await openWall(setup);
    expect(setup.readPermission).not.toHaveBeenCalled();
    expect(setup.requestPermission).not.toHaveBeenCalled();

    await press('Foto aufnehmen');

    expect(await screen.findByRole('image', { name: 'Kamerabild' })).toBeOnTheScreen();
    expect(setup.requestPermission).toHaveBeenCalledTimes(1);
  });

  it('is not asked for again once it is granted', async () => {
    const setup = setUp();
    await openCamera(setup);

    expect(setup.requestPermission).not.toHaveBeenCalled();
  });

  it('shows no camera while the system asks, and does not ask twice', async () => {
    const answer = held<CameraPermission>();
    const setup = setUp({ permission: 'askable' });
    setup.requestPermission.mockReturnValue(answer.promise);
    await openWall(setup);
    await press('Foto aufnehmen');
    expect(screen.getByText('Kamera wird geöffnet …')).toBeOnTheScreen();

    // Android's question sends the app to the background and back.
    await appGoes('background');
    await appGoes('active');
    expect(camerasOn()).toBe(0);
    await act(async () => answer.resolve('granted'));

    expect(camerasOn()).toBe(1);
    expect(setup.readPermission).toHaveBeenCalledTimes(1);
    expect(setup.requestPermission).toHaveBeenCalledTimes(1);
  });

  it('denied: explains it and opens the settings; granted there, the camera opens', async () => {
    const setup = setUp({ permission: 'denied' });
    await openWall(setup);
    await press('Foto aufnehmen');
    expect(await screen.findByRole('header', { name: 'Kamera nicht erlaubt' })).toBeOnTheScreen();
    expect(setup.requestPermission).not.toHaveBeenCalled();

    await press('Zu den Einstellungen');
    expect(setup.openAppSettings).toHaveBeenCalledTimes(1);
    expect(alert.shown()).toEqual([]);

    // Back without a change, then with the permission.
    await appGoes('background');
    await appGoes('active');
    expect(screen.getByRole('header', { name: 'Kamera nicht erlaubt' })).toBeOnTheScreen();
    setup.readPermission.mockResolvedValue('granted');
    await appGoes('background');
    await appGoes('active');

    expect(camerasOn()).toBe(1);
    expect(setup.requestPermission).not.toHaveBeenCalled();
  });

  it('looks again without asking when the app comes back', async () => {
    const setup = setUp({ permission: 'askable' });
    await openWall(setup);
    await press('Foto aufnehmen');
    await screen.findByRole('header', { name: 'Kamera nicht erlaubt' });

    await appGoes('background');
    await appGoes('active');

    expect(setup.readPermission).toHaveBeenCalledTimes(2);
    expect(setup.requestPermission).toHaveBeenCalledTimes(1);
  });

  it('denied: says how to get to the settings if they do not open', async () => {
    const setup = setUp({ permission: 'denied' });
    setup.openAppSettings.mockResolvedValue(false);
    await openWall(setup);
    await press('Foto aufnehmen');
    await screen.findByRole('header', { name: 'Kamera nicht erlaubt' });

    await press('Zu den Einstellungen');

    expect(alert.last().title).toBe('Einstellungen nicht geöffnet');
    await alert.press('Schließen');
    expect(screen.getByRole('header', { name: 'Kamera nicht erlaubt' })).toBeOnTheScreen();
  });

  it('denied: the gallery leads to the save step', async () => {
    const setup = setUp({ permission: 'denied' });
    await openWall(setup);
    await press('Foto aufnehmen');
    await screen.findByRole('header', { name: 'Kamera nicht erlaubt' });

    await press('Foto aus der Galerie');

    expect(await screen.findByRole('header', { name: 'Foto speichern' })).toBeOnTheScreen();
    expect(setup.pick).toHaveBeenCalledTimes(1);
  });

  it('denied: a closed picker leads back to the wall', async () => {
    const setup = setUp({ permission: 'denied' });
    setup.pick.mockResolvedValue({ kind: 'canceled' });
    await openWall(setup);
    await press('Foto aufnehmen');
    await screen.findByRole('header', { name: 'Kamera nicht erlaubt' });

    await press('Foto aus der Galerie');

    expect(await screen.findByRole('header', { name: 'Nordwand' })).toBeOnTheScreen();
    expect(button('Foto aufnehmen')).toBeEnabled();
  });
});

describe('taking a photo', () => {
  it('takes it with the options of ADR-0027, processes it and shows the save step', async () => {
    const setup = setUp();
    await openCamera(setup);

    await press('Auslösen');

    expect(await screen.findByRole('header', { name: 'Foto speichern' })).toBeOnTheScreen();
    expect(screen.getByText('Wand: Nordwand')).toBeOnTheScreen();
    expect(takePicture.mock.calls).toEqual([[{ quality: 1, exif: true, skipProcessing: false }]]);
    expect(setup.process.mock.calls).toEqual([[imageOf('synthetic')]]);
    expect(camerasOn()).toBe(0);
  });

  it('uses only the preview and picture mode of the camera', async () => {
    await openCamera(setUp());

    expect(cameraProps()).toMatchObject({ facing: 'back', mode: 'picture' });
    expect(Object.keys(cameraProps()).filter((name) => /barcode|record|video/i.test(name))).toEqual(
      [],
    );
  });

  it('waits until the camera is ready', async () => {
    const setup = setUp();
    await openWall(setup);
    await press('Foto aufnehmen');
    await screen.findByRole('image', { name: 'Kamerabild' });

    expect(screen.getByText('Kamera startet …')).toBeOnTheScreen();
    expect(button('Auslösen')).toBeDisabled();
    await cameraGetsReady();
    expect(screen.queryByText('Kamera startet …')).toBeNull();
    expect(button('Auslösen')).toBeEnabled();
  });

  it('takes one photo for a double tap', async () => {
    const shot = held<CameraCapturedPicture>();
    takePicture.mockReturnValue(shot.promise);
    const setup = setUp();
    await openCamera(setup);

    const tap = button('Auslösen').props.onClick as (event: object) => void;
    await act(async () => {
      tap({});
      tap({});
    });

    expect(takePicture).toHaveBeenCalledTimes(1);
    expect(button('Auslösen')).toBeDisabled();
    expect(screen.getByText('Foto wird aufgenommen …')).toBeOnTheScreen();
    await act(async () => shot.resolve(picture('synthetic')));
    expect(await screen.findByRole('header', { name: 'Foto speichern' })).toBeOnTheScreen();
    expect(setup.process).toHaveBeenCalledTimes(1);
  });

  it('explains a failed shot without the error, and "Erneut aufnehmen" opens the camera', async () => {
    takePicture.mockRejectedValueOnce(new Error('cannot write file:///cache/Camera/x.jpg'));
    const setup = setUp();
    await openCamera(setup);

    await press('Auslösen');

    expect(await screen.findByRole('header', { name: 'Foto nicht aufgenommen' })).toBeVisible();
    expect(shownText()).not.toContain('file:');
    expect(camerasOn()).toBe(0);
    await press('Erneut aufnehmen');
    await screen.findByRole('image', { name: 'Kamerabild' });
    await cameraGetsReady();
    await press('Auslösen');
    expect(await screen.findByRole('header', { name: 'Foto speichern' })).toBeOnTheScreen();
  });

  it('explains a camera that does not start, with a retry and the gallery', async () => {
    const setup = setUp();
    await openCamera(setup);

    await cameraFailsToStart('camera 0 in use by com.example');

    expect(screen.getByRole('header', { name: 'Kamera startet nicht' })).toBeOnTheScreen();
    expect(shownText()).not.toContain('com.example');
    await press('Erneut versuchen');
    expect(await screen.findByRole('image', { name: 'Kamerabild' })).toBeOnTheScreen();
    await cameraFailsToStart('camera 0 in use by com.example');
    await press('Foto aus der Galerie');
    expect(await screen.findByRole('header', { name: 'Foto speichern' })).toBeOnTheScreen();
  });

  it.each<[PhotoProcessingFailure, string, readonly string[]]>([
    [{ kind: 'decode-failed', source: 'camera' }, 'aufgenommene Foto', ['Erneut aufnehmen']],
    [{ kind: 'cache-io', step: 'move' }, 'iPhone-Speicher', ['Erneut aufnehmen']],
    [
      { kind: 'verification-failed', source: 'camera' },
      'Fehler der App',
      ['Erneut aufnehmen', 'Problem melden'],
    ],
  ])('explains %j of a camera photo with a new shot', async (failure, text, buttons) => {
    const setup = setUp();
    setup.process.mockResolvedValueOnce({ ok: false, failure });
    await openCamera(setup);
    await press('Auslösen');

    expect(await screen.findByText(text, { exact: false })).toBeOnTheScreen();
    expect(
      [
        'Erneut aufnehmen',
        'Mit der Kamera aufnehmen',
        'Anderes Foto wählen',
        'Erneut versuchen',
        'Problem melden',
      ].filter((name) => screen.queryByRole('button', { name }) !== null),
    ).toEqual(buttons);

    await press('Erneut aufnehmen');
    expect(await screen.findByRole('image', { name: 'Kamerabild' })).toBeOnTheScreen();
  });

  it('explains an error the pipeline did not expect', async () => {
    const setup = setUp();
    setup.process.mockRejectedValue(new Error('file:///cache/Camera/x.jpg'));
    await openCamera(setup);

    await press('Auslösen');

    expect(await screen.findByRole('header', { name: 'Foto nicht aufgenommen' })).toBeVisible();
    expect(shownText()).not.toContain('file:');
  });
});

describe('giving the camera back', () => {
  it('"Abbrechen" closes it and asks nothing', async () => {
    const { getPathname } = await openCamera(setUp());

    await press('Abbrechen');

    expect(camerasOn()).toBe(0);
    expect(alert.shown()).toEqual([]);
    expect(getPathname()).toBe(`/wall/${WALL_ID}`);
    expect(button('Foto aufnehmen')).toBeOnTheScreen();
  });

  it('going back closes it and leads to the wall', async () => {
    const { getPathname } = await openCamera(setUp());

    await act(async () => router.back());

    expect(alert.shown()).toEqual([]);
    expect(camerasOn()).toBe(0);
    expect(getPathname()).toBe(`/wall/${WALL_ID}`);
    expect(button('Foto aufnehmen')).toBeOnTheScreen();
  });

  it('is off in the background and on again after it, but stays on for a short "inactive"', async () => {
    await openCamera(setUp());

    await appGoes('inactive');
    expect(camerasOn()).toBe(1);
    await appGoes('background');
    expect(camerasOn()).toBe(0);
    await appGoes('active');

    expect(camerasOn()).toBe(1);
    // A new camera, which has to get ready first.
    expect(button('Auslösen')).toBeDisabled();
    expect(screen.queryByText('unterbrochen', { exact: false })).toBeNull();
  });

  it('is off while another tab is open', async () => {
    await openCamera(setUp());

    await press('Mehr');
    expect(camerasOn()).toBe(0);
    await press('Home');

    expect(camerasOn()).toBe(1);
  });

  it('an interrupted shot that never ends does not block the next one', async () => {
    const lost = held<CameraCapturedPicture>();
    takePicture.mockReturnValueOnce(lost.promise);
    const setup = setUp();
    await openCamera(setup);
    await press('Auslösen');

    await appGoes('background');
    await appGoes('active');

    expect(screen.getByText('Aufnahme wurde unterbrochen', { exact: false })).toBeOnTheScreen();
    await cameraGetsReady();
    const next = held<CameraCapturedPicture>();
    takePicture.mockReturnValueOnce(next.promise);
    await press('Auslösen');
    // The first one fails late: the shot that runs goes on.
    await act(async () => lost.reject(new Error('camera is closed')));
    expect(screen.getByText('Foto wird aufgenommen …')).toBeOnTheScreen();
    await act(async () => next.resolve(picture('second')));
    expect(await screen.findByRole('header', { name: 'Foto speichern' })).toBeOnTheScreen();
    expect(setup.process.mock.calls).toEqual([[imageOf('second')]]);
  });

  it.each<[string, PhotoProcessingResult]>([
    ['can be processed', processed(1)],
    [
      'cannot be processed',
      { ok: false, failure: { kind: 'refused-structure', source: 'camera' } },
    ],
  ])(
    'keeps the new shot when the photo of the interrupted one comes during it and %s',
    async (_case, lateResult) => {
      const setup = setUp();
      await openCamera(setup);
      const first = await interruptedShot();
      const second = await startShot();

      setup.process.mockResolvedValueOnce(lateResult);
      await act(async () => first.resolve(picture('first')));

      // Only processing removes the file from the cache (ADR-0027 §8).
      expect(setup.process.mock.calls).toEqual([[imageOf('first')]]);
      expect(saveStep()).toBeNull();
      expect(screen.getByText('Foto wird aufgenommen …')).toBeOnTheScreen();

      setup.process.mockResolvedValueOnce(processed(2));
      await act(async () => second.resolve(picture('second')));

      expect(setup.process.mock.calls).toEqual([[imageOf('first')], [imageOf('second')]]);
      expect(setup.service.seenAppErrors.size).toBe(0);
      await press('Speichern');
      expect(setup.openSave.mock.calls.map(([{ photo }]) => photo.takenAt)).toEqual([2]);
    },
  );

  it('only cleans up the photo of an interrupted shot that comes after the new one', async () => {
    const setup = setUp();
    await openCamera(setup);
    const first = await interruptedShot();
    const second = await startShot();
    setup.process.mockResolvedValueOnce(processed(2)).mockResolvedValueOnce(processed(1));

    await act(async () => second.resolve(picture('second')));
    await act(async () => first.resolve(picture('first')));

    expect(setup.process.mock.calls).toEqual([[imageOf('second')], [imageOf('first')]]);
    await press('Speichern');
    expect(setup.openSave.mock.calls.map(([{ photo }]) => photo.takenAt)).toEqual([2]);
  });

  it('uses the late photo of an interrupted shot if the user has not taken a new one', async () => {
    const setup = setUp();
    await openCamera(setup);
    const first = await interruptedShot();

    await act(async () => first.resolve(picture('first')));

    expect(setup.process.mock.calls).toEqual([[imageOf('first')]]);
    expect(saveStep()).toBeOnTheScreen();
  });

  it('says so when the new shot fails after the photo of the interrupted one was dropped', async () => {
    const setup = setUp();
    await openCamera(setup);
    const first = await interruptedShot();
    const second = await startShot();
    await act(async () => first.resolve(picture('first')));

    await act(async () => second.reject(new Error('camera is closed')));

    expect(screen.getByRole('header', { name: 'Foto nicht aufgenommen' })).toBeOnTheScreen();
    expect(button('Erneut aufnehmen')).toBeOnTheScreen();
    expect(saveStep()).toBeNull();
  });

  it('another tab interrupts the shot without a question, and the new shot counts', async () => {
    const setup = setUp();
    await openCamera(setup);
    const first = await startShot();

    await press('Mehr');
    expect(camerasOn()).toBe(0);
    await press('Home');

    expect(alert.shown()).toEqual([]);
    expect(screen.getByText('Aufnahme wurde unterbrochen', { exact: false })).toBeOnTheScreen();
    await cameraGetsReady();
    const second = await startShot();
    await act(async () => first.resolve(picture('first')));
    expect(saveStep()).toBeNull();
    await act(async () => second.resolve(picture('second')));
    expect(saveStep()).toBeOnTheScreen();
  });

  it.each(['during', 'after an interruption of'] as const)(
    'says that the shot is lost when the camera fails %s it',
    async (when) => {
      const setup = setUp();
      await openCamera(setup);
      const shot = when === 'during' ? await startShot() : await interruptedShot();

      await cameraFailsToStart('camera 0 in use by com.example');

      expect(screen.getByRole('header', { name: 'Foto nicht aufgenommen' })).toBeOnTheScreen();
      expect(
        screen.getByText('letzte Aufnahme wurde nicht übernommen', { exact: false }),
      ).toBeOnTheScreen();
      expect(button('Foto aus der Galerie')).toBeOnTheScreen();
      // Its photo is only cleaned up, as the text says.
      await act(async () => shot.resolve(picture('late')));
      expect(setup.process.mock.calls).toEqual([[imageOf('late')]]);
      expect(saveStep()).toBeNull();
      await press('Erneut aufnehmen');
      expect(await screen.findByRole('image', { name: 'Kamerabild' })).toBeOnTheScreen();
    },
  );

  it.each(['cancelled', 'lost'] as const)(
    'cleans up and drops a photo that comes after the camera is %s',
    async (way) => {
      const setup = setUp();
      const view = await openCamera(setup);
      const shot = await startShot();
      if (way === 'lost') await view.unmount();
      else {
        await press('Abbrechen');
        await alert.press('Verwerfen');
      }

      await act(async () => shot.resolve(picture('late')));

      expect(setup.process.mock.calls).toEqual([[imageOf('late')]]);
      if (way === 'lost') return;
      expect(button('Foto aufnehmen')).toBeOnTheScreen();
      expect(saveStep()).toBeNull();
    },
  );
});

/** The tab bar goes back to the first page a moment after the tap, on Jest's fake timers. */
async function tapHomeTab(): Promise<void> {
  await press('Home');
  await act(async () => {
    await jest.advanceTimersByTimeAsync(50);
  });
}

describe('leaving during a shot', () => {
  const ways: [string, () => Promise<void>][] = [
    ['"Abbrechen"', () => press('Abbrechen')],
    ['going back', () => act(async () => router.back())],
    ['a tap on the Home tab', tapHomeTab],
  ];

  it.each(ways)('%s asks first; "Behalten" leads to the save step', async (_way, leave) => {
    await openCamera(setUp());
    const shot = await startShot();

    await leave();

    expect(alert.shown()).toHaveLength(1);
    expect(alert.last()).toMatchObject({ title: 'Foto verwerfen?' });
    // The shot goes on while the question is open.
    expect(camerasOn()).toBe(1);
    await act(async () => shot.resolve(picture('synthetic')));
    await alert.press('Behalten');
    expect(saveStep()).toBeOnTheScreen();
  });

  it.each(ways)('%s and "Verwerfen" lead to the wall', async (_way, leave) => {
    const { getPathname } = await openCamera(setUp());
    await startShot();

    await leave();
    await alert.press('Verwerfen');

    expect(camerasOn()).toBe(0);
    expect(getPathname()).toBe(`/wall/${WALL_ID}`);
    expect(button('Foto aufnehmen')).toBeOnTheScreen();
  });
});

describe('the start cleanup, whose step 1a empties <cache>/Camera/ (#542)', () => {
  const WAITING = 'Heimro räumt nach dem Start noch Zwischendateien auf';

  afterEach(() => {
    delete globalThis.__nordbriseHeimroStartCleanup;
  });

  /** The start cleanup run of this runtime, which the test ends. */
  function runningCleanup() {
    const run = held<StartCleanupOutcome>();
    void startCleanupOnce(() => run.promise);
    return run;
  }

  it.each<StartCleanupOutcome>(['done', 'failed', 'skipped-by-guard', 'not-a-normal-start'])(
    'locks the shutter and says so until the run has ended as "%s"',
    async (outcome) => {
      const cleanup = runningCleanup();
      const setup = setUp({ mayShoot: cameraMayShoot });
      await openCamera(setup);

      // The camera is ready, and still no shot is possible.
      expect(screen.queryByText('Kamera startet …')).toBeNull();
      expect(button('Auslösen')).toBeDisabled();
      expect(screen.getByText(WAITING, { exact: false })).toBeOnTheScreen();
      expect(screen.getByText(WAITING, { exact: false }).props.accessibilityLiveRegion).toBe(
        'polite',
      );
      await press('Auslösen');
      expect(takePicture).not.toHaveBeenCalled();

      await act(async () => cleanup.resolve(outcome));

      expect(screen.queryByText(WAITING, { exact: false })).toBeNull();
      expect(button('Auslösen')).toBeEnabled();
      await press('Auslösen');
      expect(takePicture).toHaveBeenCalledTimes(1);
      expect(await screen.findByRole('header', { name: 'Foto speichern' })).toBeOnTheScreen();
    },
  );

  it('frees the shutter at once when no run was requested', async () => {
    await openCamera(setUp({ mayShoot: cameraMayShoot }));

    expect(screen.queryByText(WAITING, { exact: false })).toBeNull();
    expect(button('Auslösen')).toBeEnabled();
  });

  it('still waits for the camera once the run has ended', async () => {
    const cleanup = runningCleanup();
    await openWall(setUp({ mayShoot: cameraMayShoot }));
    await press('Foto aufnehmen');
    await screen.findByRole('image', { name: 'Kamerabild' });

    await act(async () => cleanup.resolve('done'));

    expect(screen.getByText('Kamera startet …')).toBeOnTheScreen();
    expect(button('Auslösen')).toBeDisabled();
    await cameraGetsReady();
    expect(button('Auslösen')).toBeEnabled();
  });

  it('leaves quietly while it waits', async () => {
    const cleanup = runningCleanup();
    const view = await openCamera(setUp({ mayShoot: cameraMayShoot }));

    await press('Abbrechen');
    await act(async () => cleanup.resolve('done'));

    expect(alert.shown()).toEqual([]);
    expect(button('Foto aufnehmen')).toBeOnTheScreen();
    await view.unmount();
  });
});

describe('a shot that could not be moved into the pipeline (#542)', () => {
  const TAKEN_AT = 1_763_812_800_007;
  const KEPT: PhotoProcessingResult = {
    ok: false,
    failure: { kind: 'camera-photo-kept', takenAt: TAKEN_AT },
  };
  const GONE: PhotoProcessingResult = { ok: false, failure: { kind: 'cache-io', step: 'move' } };
  /** The shot as it is processed again and discarded: with the moment of the first try. */
  const keptImage = (name: string) => ({ ...imageOf(name), takenAt: TAKEN_AT });
  const keptMessage = () => screen.queryByRole('header', { name: 'Foto noch nicht gespeichert' });
  const shownButtons = () =>
    ['Speicher verwalten', 'Erneut versuchen', 'Erneut aufnehmen', 'Foto aus der Galerie'].filter(
      (name) => screen.queryByRole('button', { name }) !== null,
    );

  /** Takes a shot whose move fails, up to the message about the kept photo. */
  async function keptShot(setup: Setup) {
    setup.process.mockResolvedValueOnce(KEPT);
    const view = await openCamera(setup);
    await press('Auslösen');
    await screen.findByRole('header', { name: 'Foto noch nicht gespeichert' });
    return view;
  }

  // #516: a restore would build the screen anew and delete the kept shot without a word.
  it('keeps a restore away from the shot on until it is given up, but the open camera does not', async () => {
    const mayStart = (): boolean => {
      const { started } = appFileSaveGuard().startRestore();
      if (started) appFileSaveGuard().finishRestore();
      return started;
    };
    const setup = setUp();
    await openCamera(setup);
    expect(mayStart()).toBe(true);
    const shot = held<CameraCapturedPicture>();
    takePicture.mockReturnValueOnce(shot.promise);
    setup.process.mockResolvedValueOnce(KEPT);

    await press('Auslösen');
    expect(mayStart()).toBe(false);
    await act(async () => shot.resolve(picture('one')));
    expect(keptMessage()).toBeOnTheScreen();
    expect(mayStart()).toBe(false);

    await press('Erneut aufnehmen');
    expect(mayStart()).toBe(true);
  });

  it('is kept, and the text says what that means', async () => {
    const setup = setUp();
    await keptShot(setup);

    for (const part of [
      'Es ist noch nicht gespeichert',
      'Speicher freigeben',
      'iPhone-Speicher',
      'dann „Erneut versuchen“ wählen',
      'Wird Heimro vorher beendet, ist das Foto verloren',
      '„Erneut aufnehmen“ verwirft es',
    ]) {
      expect(screen.getByText(part, { exact: false })).toBeOnTheScreen();
    }
    expect(shownButtons()).toEqual(['Erneut versuchen', 'Erneut aufnehmen']);
    expect(shownText()).not.toContain('file:');
    expect(setup.discard).not.toHaveBeenCalled();
    expect(camerasOn()).toBe(0);
  });

  it('offers the storage settings where the app can open them', async () => {
    const openStorageSettings = jest.fn(() => Promise.resolve(true));
    const setup = setUp({ openStorageSettings });
    await keptShot(setup);

    expect(shownButtons()).toEqual(['Speicher verwalten', 'Erneut versuchen', 'Erneut aufnehmen']);
    expect(screen.queryByText('iPhone-Speicher', { exact: false })).toBeNull();
    await press('Speicher verwalten');
    expect(openStorageSettings).toHaveBeenCalledTimes(1);
    // The photo is still kept when the user comes back.
    expect(keptMessage()).toBeOnTheScreen();
    expect(setup.discard).not.toHaveBeenCalled();
  });

  it('"Erneut versuchen" processes the same file, which is gone after the success', async () => {
    const setup = setUp();
    await keptShot(setup);

    await press('Erneut versuchen');

    expect(await screen.findByRole('header', { name: 'Foto speichern' })).toBeOnTheScreen();
    expect(setup.process.mock.calls).toEqual([[imageOf('synthetic')], [keptImage('synthetic')]]);
    expect(takePicture).toHaveBeenCalledTimes(1);
    // Processing moved and deleted it; nothing is left to discard, now or when the save step closes.
    await press('Abbrechen');
    await alert.press('Verwerfen');
    expect(setup.discard).not.toHaveBeenCalled();
  });

  it('keeps one file however often the retry fails', async () => {
    const setup = setUp();
    await keptShot(setup);

    for (let attempt = 0; attempt < 3; attempt += 1) {
      setup.process.mockResolvedValueOnce(KEPT);
      await press('Erneut versuchen');
      await screen.findByRole('header', { name: 'Foto noch nicht gespeichert' });
    }

    expect(takePicture).toHaveBeenCalledTimes(1);
    expect(setup.process.mock.calls.map(([image]) => image.uri)).toEqual(
      Array.from({ length: 4 }, () => imageOf('synthetic').uri),
    );
    expect(setup.discard).not.toHaveBeenCalled();
  });

  it('starts one retry for a double tap', async () => {
    const setup = setUp();
    await keptShot(setup);
    const again = held<PhotoProcessingResult>();
    setup.process.mockReturnValueOnce(again.promise);

    const tap = button('Erneut versuchen').props.onClick as (event: object) => void;
    await act(async () => {
      tap({});
      tap({});
    });

    expect(setup.process).toHaveBeenCalledTimes(2);
    expect(screen.getByText('Foto wird aufbereitet …')).toBeOnTheScreen();
    await act(async () => again.resolve(processed(1)));
    expect(saveStep()).toBeOnTheScreen();
  });

  it('is not promised any more when the retry lost it: only a new shot is offered', async () => {
    const setup = setUp();
    await keptShot(setup);
    setup.process.mockResolvedValueOnce(GONE);

    await press('Erneut versuchen');

    expect(await screen.findByRole('header', { name: 'Foto nicht aufbereitet' })).toBeOnTheScreen();
    expect(shownButtons()).toEqual(['Erneut aufnehmen']);
    expect(setup.discard).not.toHaveBeenCalled();
  });

  it('"Erneut aufnehmen" deletes it before the camera opens, and the new shot is saved', async () => {
    const setup = setUp();
    await keptShot(setup);
    takePicture.mockResolvedValueOnce(picture('second'));

    await press('Erneut aufnehmen');

    expect(setup.discard.mock.calls).toEqual([[keptImage('synthetic')]]);
    await screen.findByRole('image', { name: 'Kamerabild' });
    await cameraGetsReady();
    await press('Auslösen');
    expect(await screen.findByRole('header', { name: 'Foto speichern' })).toBeOnTheScreen();
    expect(setup.process.mock.calls).toEqual([[imageOf('synthetic')], [imageOf('second')]]);
    // Leaving the camera or the save step deletes nothing a second time.
    expect(setup.discard).toHaveBeenCalledTimes(1);
  });

  describe('leaving', () => {
    const ways: [string, () => Promise<void>][] = [
      ['"Abbrechen"', () => press('Abbrechen')],
      ['going back', () => act(async () => router.back())],
      ['a tap on the Home tab', tapHomeTab],
    ];

    it.each(ways)('%s asks "Foto verwerfen?"; "Behalten" keeps the photo', async (_way, leave) => {
      const setup = setUp();
      await keptShot(setup);

      await leave();

      expect(alert.shown()).toHaveLength(1);
      expect(alert.last()).toMatchObject({ title: 'Foto verwerfen?' });
      await alert.press('Behalten');
      expect(keptMessage()).toBeOnTheScreen();
      expect(setup.discard).not.toHaveBeenCalled();
      await press('Erneut versuchen');
      expect(await screen.findByRole('header', { name: 'Foto speichern' })).toBeOnTheScreen();
    });

    it.each(ways)('%s and "Verwerfen" delete it and lead to the wall', async (_way, leave) => {
      const setup = setUp();
      const { getPathname } = await keptShot(setup);

      await leave();
      await alert.press('Verwerfen');

      expect(setup.discard.mock.calls).toEqual([[keptImage('synthetic')]]);
      expect(getPathname()).toBe(`/wall/${WALL_ID}`);
      expect(button('Foto aufnehmen')).toBeOnTheScreen();
    });

    it('asks nothing when the shot is gone, and promises no kept photo', async () => {
      const setup = setUp();
      setup.process.mockResolvedValueOnce(GONE);
      await openCamera(setup);
      await press('Auslösen');
      await screen.findByRole('header', { name: 'Foto nicht aufbereitet' });

      expect(shownButtons()).toEqual(['Erneut aufnehmen']);
      expect(screen.getByText('das Foto erneut aufnehmen', { exact: false })).toBeOnTheScreen();
      expect(screen.queryByText('behält', { exact: false })).toBeNull();
      await press('Abbrechen');

      expect(alert.shown()).toEqual([]);
      expect(button('Foto aufnehmen')).toBeOnTheScreen();
      expect(setup.discard).not.toHaveBeenCalled();
    });

    it('deletes it when the screen goes away', async () => {
      const setup = setUp();
      const view = await keptShot(setup);

      await view.unmount();

      expect(setup.discard.mock.calls).toEqual([[keptImage('synthetic')]]);
    });
  });

  describe('when it is not wanted any more', () => {
    it('is deleted at once when a newer shot took its place', async () => {
      const setup = setUp();
      await openCamera(setup);
      const first = await interruptedShot();
      const second = await startShot();
      setup.process.mockResolvedValueOnce(processed(2)).mockResolvedValueOnce(KEPT);

      await act(async () => second.resolve(picture('second')));
      await act(async () => first.resolve(picture('first')));

      expect(setup.discard.mock.calls).toEqual([[imageOf('first')]]);
      // The newer photo is still the one to save, and nothing is said about the older one.
      expect(saveStep()).toBeOnTheScreen();
      expect(keptMessage()).toBeNull();
    });

    it('is deleted at once when the user discarded it while it was processed', async () => {
      const setup = setUp();
      const result = held<PhotoProcessingResult>();
      setup.process.mockReturnValueOnce(result.promise);
      await openCamera(setup);
      await press('Auslösen');
      await screen.findByText('Foto wird aufbereitet …');
      await press('Abbrechen');
      await alert.press('Verwerfen');
      expect(setup.discard).not.toHaveBeenCalled();

      await act(async () => result.resolve(KEPT));

      expect(setup.discard.mock.calls).toEqual([[imageOf('synthetic')]]);
      expect(keptMessage()).toBeNull();
      expect(button('Foto aufnehmen')).toBeOnTheScreen();
    });

    it('is deleted at once when the user discarded it during the retry', async () => {
      const setup = setUp();
      await keptShot(setup);
      const again = held<PhotoProcessingResult>();
      setup.process.mockReturnValueOnce(again.promise);
      await press('Erneut versuchen');
      await press('Abbrechen');
      await alert.press('Verwerfen');
      // The retry owns the file until it ends.
      expect(setup.discard).not.toHaveBeenCalled();

      await act(async () => again.resolve(KEPT));

      expect(setup.discard.mock.calls).toEqual([[keptImage('synthetic')]]);
    });

    it('is deleted when processing ended in an error the pipeline did not expect', async () => {
      const setup = setUp();
      setup.process.mockRejectedValue(new Error('file:///cache/Camera/x.jpg'));
      await openCamera(setup);

      await press('Auslösen');

      expect(await screen.findByRole('header', { name: 'Foto nicht aufgenommen' })).toBeVisible();
      expect(setup.discard.mock.calls).toEqual([[imageOf('synthetic')]]);
      expect(shownButtons()).toEqual(['Erneut aufnehmen']);
    });

    it('is deleted when the user takes a photo from the gallery instead', async () => {
      const setup = setUp({ permission: 'denied' });
      // A kept shot, then the permission is taken away in the settings.
      setup.readPermission.mockResolvedValueOnce('granted');
      await keptShot(setup);
      await press('Erneut aufnehmen');
      expect(setup.discard).toHaveBeenCalledTimes(1);
      await screen.findByRole('header', { name: 'Kamera nicht erlaubt' });

      await press('Foto aus der Galerie');

      expect(await screen.findByRole('header', { name: 'Foto speichern' })).toBeOnTheScreen();
      expect(setup.discard).toHaveBeenCalledTimes(1);
    });
  });
});

describe('low storage', () => {
  const warning = () => screen.queryByRole('header', { name: 'Wenig Speicher frei' });

  it('warns before the shot below 200 MB, and no longer once there is enough', async () => {
    const setup = setUp();
    setup.device.free = STORAGE_RESERVE_BYTES - 1;
    await openCamera(setup);
    expect(warning()).toBeOnTheScreen();
    expect(screen.getByText('weniger als 200 MB frei', { exact: false })).toBeOnTheScreen();
    expect(screen.getByText('iPhone-Speicher', { exact: false })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Speicher verwalten' })).toBeNull();
    expect(button('Auslösen')).toBeEnabled();

    setup.device.free = STORAGE_RESERVE_BYTES;
    await appGoes('background');
    await appGoes('active');

    expect(warning()).toBeNull();
  });

  it('offers the storage settings where the app can open them', async () => {
    const openStorageSettings = jest.fn(() => Promise.resolve(true));
    const setup = setUp({ openStorageSettings });
    setup.device.free = 0;
    await openCamera(setup);
    expect(shownText()).not.toContain('iPhone');

    await press('Speicher verwalten');

    expect(openStorageSettings).toHaveBeenCalledTimes(1);
  });

  it('does not warn when the free storage is unknown', async () => {
    const setup = setUp();
    setup.device.free = null;
    await openCamera(setup);

    expect(warning()).toBeNull();
  });
});

it('puts the controls beside the preview when the screen is wide', async () => {
  jest
    .spyOn(Dimensions, 'get')
    .mockReturnValue({ width: 800, height: 400, scale: 1, fontScale: 1 });

  await openCamera(setUp());

  expect(shownText()).toContain('"flexDirection":"row"');
  expect(button('Auslösen')).toBeOnTheScreen();
});
