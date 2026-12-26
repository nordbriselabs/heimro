// The camera behind the camera step (#295): the options of ADR-0027 §1, its permission, and that no
// error or extra field of the library gets through. Synthetic data only.
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { Camera, PermissionStatus, type PermissionResponse } from 'expo-camera';
import { Linking } from 'react-native';

import { startCleanupOnce, type StartCleanupOutcome } from '../../../services/backup/start-cleanup';
import {
  cameraMayShoot,
  openAppSettings,
  readCameraPermission,
  requestCameraPermission,
  takePhoto,
} from '../../../services/photos/device-camera';

jest.mock('expo-camera', () => ({
  Camera: { getCameraPermissionsAsync: jest.fn(), requestCameraPermissionsAsync: jest.fn() },
  PermissionStatus: { GRANTED: 'granted', DENIED: 'denied' },
}));

const get = jest.mocked(Camera.getCameraPermissionsAsync);
const request = jest.mocked(Camera.requestCameraPermissionsAsync);
const URI = 'file:///cache/Camera/synthetic.jpg';

beforeEach(() => {
  jest.clearAllMocks();
  delete globalThis.__nordbriseHeimroStartCleanup;
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('the camera permission', () => {
  const answer = (granted: boolean, canAskAgain: boolean): PermissionResponse => ({
    granted,
    canAskAgain,
    status: granted ? PermissionStatus.GRANTED : PermissionStatus.DENIED,
    expires: 'never',
  });

  it.each([
    [answer(true, true), 'granted'],
    [answer(true, false), 'granted'],
    [answer(false, true), 'askable'],
    [answer(false, false), 'denied'],
  ])('reads %j as "%s"', async (response, permission) => {
    get.mockResolvedValue(response);
    request.mockResolvedValue(response);

    await expect(readCameraPermission()).resolves.toBe(permission);
    expect(request).not.toHaveBeenCalled();
    await expect(requestCameraPermission()).resolves.toBe(permission);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('counts an error as denied', async () => {
    get.mockRejectedValue(new Error('no activity'));

    await expect(readCameraPermission()).resolves.toBe('denied');
  });
});

describe('takePhoto', () => {
  const PICTURE = { uri: URI, exif: { Orientation: 6 }, width: 12, height: 9, format: 'jpg' };
  const camera = (picture: Promise<unknown>) => ({
    takePictureAsync: jest.fn(() => picture as Promise<never>),
  });

  it('takes the photo with the options of ADR-0027 and hands over only what the pipeline reads', async () => {
    const view = camera(Promise.resolve(PICTURE));

    await expect(takePhoto(view)).resolves.toEqual({
      kind: 'taken',
      image: { source: 'camera', uri: URI, exif: { Orientation: 6 } },
    });
    expect(view.takePictureAsync.mock.calls).toEqual([
      [{ quality: 1, exif: true, skipProcessing: false }],
    ]);
  });

  it('hands over no photo when the library answers without a URI (iOS could not write the file)', async () => {
    const withoutUri = { exif: { Orientation: 6 }, width: 12, height: 9, format: 'jpg' };

    await expect(takePhoto(camera(Promise.resolve(withoutUri)))).resolves.toEqual({
      kind: 'not-taken',
    });
    await expect(takePhoto(camera(Promise.resolve({ ...withoutUri, uri: null })))).resolves.toEqual(
      { kind: 'not-taken' },
    );
  });

  describe('and the start cleanup, whose step 1a empties <cache>/Camera/ (#542)', () => {
    /** A start cleanup run the test ends. */
    function runningCleanup() {
      let end: (outcome: StartCleanupOutcome) => void = () => undefined;
      void startCleanupOnce(() => new Promise<StartCleanupOutcome>((resolve) => (end = resolve)));
      return { end: (outcome: StartCleanupOutcome) => end(outcome) };
    }

    it.each<StartCleanupOutcome>(['done', 'failed', 'skipped-by-guard', 'not-a-normal-start'])(
      'shoots only once the run has ended as "%s"',
      async (outcome) => {
        const cleanup = runningCleanup();
        const view = camera(Promise.resolve(PICTURE));
        const mayShoot = jest.fn();
        void cameraMayShoot().then(mayShoot);

        const taken = takePhoto(view);
        for (let round = 0; round < 10; round += 1) await Promise.resolve();
        expect(view.takePictureAsync).not.toHaveBeenCalled();
        expect(mayShoot).not.toHaveBeenCalled();

        cleanup.end(outcome);

        await expect(taken).resolves.toMatchObject({ kind: 'taken' });
        expect(view.takePictureAsync).toHaveBeenCalledTimes(1);
        expect(mayShoot).toHaveBeenCalledTimes(1);
      },
    );

    it('shoots at once when no run was requested, and requests none', async () => {
      const view = camera(Promise.resolve(PICTURE));

      await expect(cameraMayShoot()).resolves.toBeUndefined();
      await expect(takePhoto(view)).resolves.toMatchObject({ kind: 'taken' });

      expect(globalThis.__nordbriseHeimroStartCleanup).toBeUndefined();
    });
  });

  it('hands over no error of the library, and none for a view that is gone', async () => {
    await expect(takePhoto(camera(Promise.reject(new Error(URI))))).resolves.toEqual({
      kind: 'not-taken',
    });
    await expect(takePhoto(camera(Promise.resolve(undefined)))).resolves.toEqual({
      kind: 'not-taken',
    });
  });
});

describe('openAppSettings', () => {
  it('says whether the settings opened', async () => {
    const open = jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined);
    await expect(openAppSettings()).resolves.toBe(true);

    open.mockRejectedValue(new Error('no such page'));
    await expect(openAppSettings()).resolves.toBe(false);
  });
});
