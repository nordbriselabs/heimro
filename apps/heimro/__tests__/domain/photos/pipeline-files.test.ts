import { describe, expect, it } from '@jest/globals';

import {
  isFileUriBelow,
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
