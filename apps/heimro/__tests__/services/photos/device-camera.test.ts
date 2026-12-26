// The camera behind the camera step (#295): the options of ADR-0027 §1, its permission, and that no
// error or extra field of the library gets through. Synthetic data only.
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { Camera, PermissionStatus, type PermissionResponse } from 'expo-camera';
import { Linking } from 'react-native';

import {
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
