// The photo that was picked before Android ended the app (#537): the real root layout, its question to
// the library after the start cleanup, and the request the screen `photo/new` finds. The library, the
// start and the navigation are fakes. What the screen does with it is tested in
// new-photo-screen.test.tsx. Synthetic data only.
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, render } from '@testing-library/react-native';
import * as ImagePicker from 'expo-image-picker';
import { router } from 'expo-router';
import { Platform } from 'react-native';

import RootLayout from '../../app/_layout';
import { dropNewPhotoRequest, takeNewPhotoRequest } from '../../features/photos/new-photo-request';
import { startCleanupOnce, type StartCleanupOutcome } from '../../services/backup/start-cleanup';
import type { DataAccess } from '../../services/data-access/data-access';
import { liveDataAccess } from '../../services/data-access/live-data-access';
import { appFileSaveGuard } from '../../services/files/file-save-guard';
import { processCapturedPhotoOnDevice } from '../../services/photos/expo-photo-pipeline';

jest.mock('../../services/app-start/live-app-start', () => ({
  startLiveApp: jest.fn(),
  liveRepairProblem: jest.fn(() => null),
  showLiveRepairResult: jest.fn(),
}));
jest.mock('../../services/data-access/live-data-access', () => ({ liveDataAccess: jest.fn() }));
jest.mock('../../services/backup/expo-start-cleanup', () => ({
  markFirstScreenShown: jest.fn(),
  onInterruptedRestoreNotice: jest.fn(() => () => undefined),
}));
jest.mock('../../modules/stored-file-stat/self-test-menu', () => ({
  registerStoredFileStatSelfTest: jest.fn(),
}));
jest.mock('expo-router', () => ({ Slot: () => null, router: { push: jest.fn() } }));
jest.mock('expo-image-picker', () => ({
  UIImagePickerPreferredAssetRepresentationMode: { Current: 'current' },
  launchImageLibraryAsync: jest.fn(),
  getPendingResultAsync: jest.fn(),
}));

jest.mock('../../services/photos/expo-photo-pipeline', () => ({
  processCapturedPhotoOnDevice: jest.fn(),
}));

const READY = { kind: 'ready', repositories: {}, newId: () => 'id' } as unknown as DataAccess;
const URI = 'file:///cache/ImagePicker/synthetic.jpeg';
const FOUND: ImagePicker.ImagePickerResult = {
  canceled: false,
  assets: [
    {
      uri: URI,
      width: 12,
      height: 9,
      mimeType: 'image/jpeg',
      exif: { GPSLatitude: 1 },
      fileName: 'IMG_0001.JPG',
    },
  ],
};

const pending = jest.mocked(ImagePicker.getPendingResultAsync);
const push = jest.mocked(router.push);
/** The processing phase, which removes the copy from the cache. */
const process = jest.mocked(processCapturedPhotoOnDevice);
let endCleanup: (outcome: StartCleanupOutcome) => Promise<void>;

beforeEach(() => {
  jest.replaceProperty(Platform, 'OS', 'android');
  jest.mocked(liveDataAccess).mockReturnValue(READY);
  pending.mockReset().mockResolvedValue(FOUND);
  push.mockReset();
  process.mockReset().mockRejectedValue(new Error('synthetic'));
  delete globalThis.__nordbriseHeimroPhotoPicker;
  delete globalThis.__nordbriseHeimroStartCleanup;
  void startCleanupOnce(
    () =>
      new Promise((resolve) => {
        endCleanup = (outcome) => act(async () => resolve(outcome));
      }),
  );
});

afterEach(() => {
  jest.restoreAllMocks();
  takeNewPhotoRequest();
  delete globalThis.__nordbriseHeimroFileSaveGuard;
});

describe('the photo that was picked before Android ended the app', () => {
  it.each(['done', 'skipped-by-guard'] as const)(
    'is asked for once the start cleanup ended (%s), and opens the save step',
    async (outcome) => {
      await render(<RootLayout />);
      expect(pending).not.toHaveBeenCalled();

      await endCleanup(outcome);

      expect(pending).toHaveBeenCalledTimes(1);
      // The route carries nothing of the photo.
      expect(push.mock.calls).toEqual([['/photo/new']]);
      // The screen needs the copy, so nothing else processes it.
      expect(process).not.toHaveBeenCalled();
      expect(takeNewPhotoRequest()).toEqual({
        roomId: null,
        pending: {
          kind: 'picked',
          image: { source: 'gallery', uri: URI, mimeType: 'image/jpeg', exif: { GPSLatitude: 1 } },
        },
        endHold: expect.any(Function),
      });
    },
  );

  // #516, #719: a restore builds the screens anew, and until a screen has the photo only the request does.
  // How the screen takes it over is tested in new-photo-screen.test.tsx.
  it.each([
    ['until the library answered that there is none', null],
    ['until the request with the photo is dropped', FOUND],
  ])('keeps a restore away %s', async (_case, answer) => {
    const refused = { started: false, reason: 'save-open' };
    let answerNow: () => void = () => undefined;
    pending.mockReturnValue(
      new Promise((resolve) => {
        answerNow = () => resolve(answer);
      }),
    );
    await render(<RootLayout />);
    await endCleanup('done');
    expect(appFileSaveGuard().startRestore()).toEqual(refused);

    await act(async () => answerNow());

    if (answer !== null) {
      expect(appFileSaveGuard().startRestore()).toEqual(refused);
      const request = takeNewPhotoRequest();
      // Taken is not yet taken over.
      expect(appFileSaveGuard().startRestore()).toEqual(refused);
      if (request === null) throw new Error('test: no request');
      await dropNewPhotoRequest(request);
    }
    expect(appFileSaveGuard().startRestore()).toEqual({ started: true });
  });

  it('is offered once, also when Android builds the screens anew', async () => {
    const app = await render(<RootLayout />);
    await endCleanup('done');
    await app.unmount();

    await render(<RootLayout />);
    await act(async () => undefined);

    expect(pending).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledTimes(1);
  });

  it('is still found by the next screens when the first go before the cleanup ended', async () => {
    const app = await render(<RootLayout />);
    await app.unmount();
    await render(<RootLayout />);

    await endCleanup('done');

    expect(pending).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledTimes(1);
  });

  it('opens the message, without any text of the library, when it cannot be loaded', async () => {
    pending.mockRejectedValue(new Error('cannot read content://cloud/IMG_0001.JPG'));
    await render(<RootLayout />);

    await endCleanup('done');

    expect(push.mock.calls).toEqual([['/photo/new']]);
    expect(takeNewPhotoRequest()).toEqual({
      roomId: null,
      pending: { kind: 'not-loaded' },
      endHold: expect.any(Function),
    });
  });

  it('leaves no copy and no request when the screen cannot be opened', async () => {
    push.mockImplementation(() => {
      throw new Error('synthetic');
    });
    await render(<RootLayout />);

    await endCleanup('done');

    expect(process.mock.calls).toEqual([
      [{ source: 'gallery', uri: URI, mimeType: 'image/jpeg', exif: { GPSLatitude: 1 } }],
    ]);
    // A link to the route must not find it later, and nothing keeps a restore away any more.
    expect(takeNewPhotoRequest()).toBeNull();
    expect(appFileSaveGuard().startRestore()).toEqual({ started: true });
  });

  it('changes nothing at the start without one', async () => {
    pending.mockResolvedValue(null);
    await render(<RootLayout />);

    await endCleanup('done');

    expect(pending).toHaveBeenCalledTimes(1);
    expect(push).not.toHaveBeenCalled();
    expect(takeNewPhotoRequest()).toBeNull();
  });

  it('is not asked for without data to save it to', async () => {
    jest.mocked(liveDataAccess).mockReturnValue({ kind: 'unavailable', reason: 'unexpected' });
    await render(<RootLayout />);

    await endCleanup('done');

    expect(pending).not.toHaveBeenCalled();
  });

  it('is not asked for on iOS', async () => {
    jest.replaceProperty(Platform, 'OS', 'ios');
    await render(<RootLayout />);

    await endCleanup('done');

    expect(pending).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
  });
});
