import { describe, expect, it } from '@jest/globals';

import {
  isCameraFileName,
  isFileUriBelow,
  isImageManipulatorFileName,
  isImagePickerFileName,
  isPipelineFileName,
  isPipelineSourceUri,
  pipelineFileName,
  withoutTrailingSeparator,
} from '../../../domain/photos/pipeline-files';

const UUID = '3b241101-e2bb-4255-8caf-4136c566a962';
const CACHE = 'file:///data/user/0/app/cache/';
const PIPELINE = 'file:///data/user/0/app/cache/photo-pipeline';

describe('isPipelineFileName', () => {
  it.each([
    [`${UUID}.jpg`, true],
    [`${UUID}.jpeg`, true],
    [`${UUID}.png`, true],
    [`${UUID}.heic`, true],
    [`${UUID}.heif`, true],
    [`${UUID}.webp`, true],
    [`${UUID}.gif`, true],
    [`${UUID}.bin`, true],
    [`${UUID.toUpperCase()}.jpg`, false],
    [`${UUID}.JPG`, false],
    [`${UUID}.tiff`, false],
    [`${UUID}`, false],
    [`${UUID}.jpg.bin`, false],
    [`x${UUID}.jpg`, false],
    [`${UUID} .jpg`, false],
    // Version 7 and an invalid variant are no UUID v4.
    ['0190a0f0-0000-7000-8000-000000000000.jpg', false],
    ['3b241101-e2bb-4255-7caf-4136c566a962.jpg', false],
    [`../${UUID}.jpg`, false],
    ['', false],
  ])('%p → %p', (name, expected) => {
    expect(isPipelineFileName(name)).toBe(expected);
  });
});

describe('isImagePickerFileName', () => {
  const IOS_UUID = UUID.toUpperCase();

  it.each([
    // Android: a lowercase UUID and one of the library's five extensions.
    [`${UUID}.jpeg`, true],
    [`${UUID}.png`, true],
    [`${UUID}.gif`, true],
    [`${UUID}.bmp`, true],
    [`${UUID}.webp`, true],
    [`${UUID}.jpg`, false],
    [`${UUID}.heic`, false],
    [`${UUID}.JPEG`, false],
    [`${UUID}.`, false],
    // iOS: an uppercase UUID and the extension of the original, in its own case or empty.
    [`${IOS_UUID}.HEIC`, true],
    [`${IOS_UUID}.heic`, true],
    [`${IOS_UUID}.jpg`, true],
    [`${IOS_UUID}.DNG`, true],
    [`${IOS_UUID}.jp2`, true],
    [`${IOS_UUID}.`, true],
    [`${IOS_UUID}.abcdefghijklmnopq`, false],
    [`${IOS_UUID}.tar.gz`, false],
    [`${IOS_UUID}.he ic`, false],
    [`${IOS_UUID}.jpg\n`, false],
    // Neither form.
    [UUID, false],
    [IOS_UUID, false],
    [`3b241101-E2BB-4255-8caf-4136c566a962.jpeg`, false],
    [`x${UUID}.jpeg`, false],
    [`../${IOS_UUID}.jpg`, false],
    [`${UUID}.jpeg.bak`, false],
    // Version 7 and an invalid variant are no UUID v4.
    ['0190a0f0-0000-7000-8000-000000000000.jpeg', false],
    ['3B241101-E2BB-4255-7CAF-4136C566A962.jpg', false],
    ['IMG_0001.HEIC', false],
    ['.nomedia', false],
    ['', false],
  ])('%p → %p', (name, expected) => {
    expect(isImagePickerFileName(name)).toBe(expected);
  });
});

describe.each([
  ['isCameraFileName', isCameraFileName],
  ['isImageManipulatorFileName', isImageManipulatorFileName],
])('%s', (_name, isOwnFileName) => {
  const IOS_UUID = UUID.toUpperCase();

  it.each([
    // Android: a lowercase UUID and `.jpg`. iOS: an uppercase UUID and `.jpg`.
    [`${UUID}.jpg`, true],
    [`${IOS_UUID}.jpg`, true],
    // Neither library is asked for another format.
    [`${UUID}.png`, false],
    [`${IOS_UUID}.png`, false],
    [`${UUID}.jpeg`, false],
    [`${UUID}.webp`, false],
    [`${UUID}.heic`, false],
    [`${UUID}.JPG`, false],
    [`${IOS_UUID}.JPG`, false],
    [`${UUID}.`, false],
    [UUID, false],
    [IOS_UUID, false],
    // Mixed case, more text, a path.
    ['3b241101-E2BB-4255-8caf-4136c566a962.jpg', false],
    [`x${UUID}.jpg`, false],
    [`${UUID}.jpg.tmp`, false],
    [`${UUID}.jpg\n`, false],
    [`${UUID} .jpg`, false],
    [`../${UUID}.jpg`, false],
    // Version 7 and an invalid variant are no UUID v4.
    ['0190a0f0-0000-7000-8000-000000000000.jpg', false],
    ['3B241101-E2BB-4255-7CAF-4136C566A962.jpg', false],
    ['IMG_0001.jpg', false],
    ['.nomedia', false],
    ['', false],
  ])('%p → %p', (name, expected) => {
    expect(isOwnFileName(name)).toBe(expected);
  });
});

describe('pipelineFileName', () => {
  it.each([
    ['file:///cache/ImagePicker/A1B2.jpeg', 'jpeg'],
    ['file:///cache/ImagePicker/A1B2.HEIC', 'heic'],
    ['file:///cache/Camera/photo.jpg', 'jpg'],
    ['file:///cache/ImageManipulator/out.png', 'png'],
    ['file:///cache/ImagePicker/no-extension', 'bin'],
    ['file:///cache/ImagePicker/movie.mov', 'bin'],
    ['file:///cache/dir.jpg/file', 'bin'],
  ])('%s gets .%s', (uri, extension) => {
    const name = pipelineFileName(UUID, uri);

    expect(name).toBe(`${UUID}.${extension}`);
    expect(isPipelineFileName(name)).toBe(true);
  });
});

describe('isFileUriBelow', () => {
  it.each([
    [`${CACHE}ImagePicker/a.jpeg`, true],
    [`${CACHE}a.jpg`, true],
    ['file:///data/user/0/app/cache', false],
    ['file:///data/user/0/app/cache2/a.jpg', false],
    ['content://media/external/images/1', false],
    [`${CACHE}ImagePicker/../../files/home.db`, false],
    [`${CACHE}./a.jpg`, false],
    [`${CACHE}ImagePicker//a.jpg`, false],
    [`${CACHE}ImagePicker/`, false],
    [`${CACHE}a%2F..%2Fb.jpg`, false],
    [`${CACHE}a.jpg?x=1`, false],
    [`${CACHE}a.jpg#x`, false],
  ])('%s → %p', (uri, expected) => {
    expect(isFileUriBelow(uri, CACHE)).toBe(expected);
  });

  it('refuses everything below a folder that is no file URI', () => {
    expect(isFileUriBelow('ph://album/a.jpg', 'ph://album')).toBe(false);
  });
});

describe('isPipelineSourceUri', () => {
  it.each([
    [`${PIPELINE}/${UUID}.heic`, true],
    [`${PIPELINE}/${UUID}.bin`, true],
    [`${PIPELINE}/sub/${UUID}.jpg`, false],
    [`${PIPELINE}/other.jpg`, false],
    [`${CACHE}ImagePicker/${UUID}.jpg`, false],
    [`ph://${UUID}`, false],
    [`assets-library://asset/${UUID}.jpg`, false],
    [`content://media/${UUID}.jpg`, false],
    [`data:image/jpeg;base64,AAAA`, false],
    [`https://example.invalid/${UUID}.jpg`, false],
    [`${PIPELINE}/../${UUID}.jpg`, false],
    [`${PIPELINE}/%2E%2E/${UUID}.jpg`, false],
  ])('%s → %p', (uri, expected) => {
    expect(isPipelineSourceUri(uri, PIPELINE)).toBe(expected);
    expect(isPipelineSourceUri(uri, `${PIPELINE}/`)).toBe(expected);
  });
});

describe('withoutTrailingSeparator', () => {
  it('drops one trailing slash and keeps other URIs', () => {
    expect(withoutTrailingSeparator(CACHE)).toBe('file:///data/user/0/app/cache');
    expect(withoutTrailingSeparator(PIPELINE)).toBe(PIPELINE);
  });
});
