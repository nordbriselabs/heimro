// The system's picker behind `pickPhotoFromGallery` (#294): the options of ADR-0027 §1, no
// permission request, and that no error or extra field of the library gets through.
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import * as ImagePicker from 'expo-image-picker';

import { startCleanupOnce, type StartCleanupOutcome } from '../../../services/backup/start-cleanup';
import { pickPhotoFromGallery } from '../../../services/photos/pick-photo';

jest.mock('expo-image-picker', () => ({
  UIImagePickerPreferredAssetRepresentationMode: { Current: 'current' },
  launchImageLibraryAsync: jest.fn(),
  requestMediaLibraryPermissionsAsync: jest.fn(),
  requestCameraPermissionsAsync: jest.fn(),
}));

const launch = jest.mocked(ImagePicker.launchImageLibraryAsync);

const ASSET: ImagePicker.ImagePickerAsset = {
  uri: 'file:///cache/ImagePicker/synthetic.heic',
  width: 12,
  height: 9,
  mimeType: 'image/heic',
  exif: { Orientation: 6 },
  fileName: 'IMG_0001.HEIC',
  assetId: 'asset',
};

beforeEach(() => {
  jest.clearAllMocks();
  delete globalThis.__nordbriseHeimroStartCleanup;
});

describe('pickPhotoFromGallery', () => {
  it('opens the picker with the options of ADR-0027 and asks for no permission', async () => {
    launch.mockResolvedValue({ canceled: true, assets: null });

    await pickPhotoFromGallery();

    expect(launch.mock.calls).toEqual([
      [
        {
          mediaTypes: ['images'],
          allowsEditing: false,
          quality: 1,
          exif: true,
          legacy: false,
          preferredAssetRepresentationMode: 'current',
        },
      ],
    ]);
    expect(ImagePicker.requestMediaLibraryPermissionsAsync).not.toHaveBeenCalled();
    expect(ImagePicker.requestCameraPermissionsAsync).not.toHaveBeenCalled();
  });

  it('opens the picker only after the start cleanup has ended (#536)', async () => {
    launch.mockResolvedValue({ canceled: true, assets: null });
    let endCleanup: (outcome: StartCleanupOutcome) => void = () => undefined;
    void startCleanupOnce(
      () =>
        new Promise<StartCleanupOutcome>((resolve) => {
          endCleanup = resolve;
        }),
    );

    const picked = pickPhotoFromGallery();
    for (let round = 0; round < 10; round += 1) await Promise.resolve();
    expect(launch).not.toHaveBeenCalled();

    endCleanup('skipped-by-guard');

    await expect(picked).resolves.toEqual({ kind: 'canceled' });
    expect(launch).toHaveBeenCalledTimes(1);
  });

  it('hands over only what the pipeline reads', async () => {
    launch.mockResolvedValue({ canceled: false, assets: [ASSET] });

    await expect(pickPhotoFromGallery()).resolves.toEqual({
      kind: 'picked',
      image: {
        source: 'gallery',
        uri: ASSET.uri,
        mimeType: 'image/heic',
        exif: { Orientation: 6 },
      },
    });
  });

  it('tells a closed picker from a photo that was not loaded', async () => {
    launch.mockResolvedValueOnce({ canceled: true, assets: null });
    await expect(pickPhotoFromGallery()).resolves.toEqual({ kind: 'canceled' });

    launch.mockResolvedValueOnce({ canceled: false, assets: [] });
    await expect(pickPhotoFromGallery()).resolves.toEqual({ kind: 'not-loaded' });

    launch.mockRejectedValueOnce(new Error('cannot read content://cloud/IMG_0001.HEIC'));
    await expect(pickPhotoFromGallery()).resolves.toEqual({ kind: 'not-loaded' });
  });
});
