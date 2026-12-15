// The pure parts of the photo viewer: the order it pages through, where a step leads and how a
// stored file path becomes the URI of the image. Synthetic data only.
import { describe, expect, it } from '@jest/globals';
import type { Photo, PhotoStage } from '@nordbrise/home-core';

import {
  photoViewerHref,
  stepPhoto,
  storedPhotoUri,
  wallDetailOrder,
} from '../../../features/photos/photo-viewer';
import { syntheticPhoto } from '../../../test-support/fake-read-access';

const WALL_ID = '01900000-0000-7000-8000-000000000002';

function photo(n: number, stage: PhotoStage): Photo {
  return syntheticPhoto(`01900000-0000-7000-8000-0000000000a${n}`, WALL_ID, { stage });
}

describe('wallDetailOrder', () => {
  it('groups by stage in the order of PHOTO_STAGES and keeps the stored order inside a group', () => {
    const finishedEarly = photo(1, 'finished');
    const shellEarly = photo(2, 'shell');
    const plaster = photo(3, 'before_plaster');
    const shellLate = photo(4, 'shell');

    const ordered = wallDetailOrder([finishedEarly, shellEarly, plaster, shellLate]);

    expect(ordered.map((entry) => entry.id)).toEqual([
      shellEarly.id,
      shellLate.id,
      plaster.id,
      finishedEarly.id,
    ]);
  });

  it('leaves the given list unchanged', () => {
    const photos = [photo(1, 'finished'), photo(2, 'shell')];
    const before = [...photos];

    wallDetailOrder(photos);

    expect(photos).toEqual(before);
  });
});

describe('photoViewerHref', () => {
  it('leads to the full view of the photo', () => {
    expect(photoViewerHref('01900000-0000-7000-8000-0000000000a1')).toEqual({
      pathname: '/photo/[photoId]',
      params: { photoId: '01900000-0000-7000-8000-0000000000a1' },
    });
  });
});

describe('stepPhoto', () => {
  it('moves one photo forward or back', () => {
    expect(stepPhoto(1, 3, 'next')).toBe(2);
    expect(stepPhoto(1, 3, 'previous')).toBe(0);
  });

  it('stops at the first and the last photo instead of wrapping around', () => {
    expect(stepPhoto(0, 3, 'previous')).toBeNull();
    expect(stepPhoto(2, 3, 'next')).toBeNull();
  });
});

describe('storedPhotoUri', () => {
  const DOCUMENT_URI = 'file:///data/user/0/app/files/';

  it('points into data/files below the document directory', () => {
    expect(storedPhotoUri(DOCUMENT_URI, 'photo/0194f3a2-7c1e-7abc-8def-0123456789ab.jpg')).toBe(
      'file:///data/user/0/app/files/data/files/photo/0194f3a2-7c1e-7abc-8def-0123456789ab.jpg',
    );
  });

  it('encodes characters of the document directory that a URI must escape', () => {
    expect(storedPhotoUri('file:///var/mobile/My%20Docs', 'photo/a.jpg')).toBe(
      'file:///var/mobile/My%20Docs/data/files/photo/a.jpg',
    );
  });

  it('gives no URI for a stored path that breaks the path rule, so nothing outside files/ is read', () => {
    expect(storedPhotoUri(DOCUMENT_URI, 'photo/../home.db')).toBeNull();
    expect(storedPhotoUri(DOCUMENT_URI, '/etc/passwd')).toBeNull();
  });

  it('gives no URI for a document directory that is no file URI', () => {
    expect(storedPhotoUri('content://media/external', 'photo/a.jpg')).toBeNull();
  });
});
