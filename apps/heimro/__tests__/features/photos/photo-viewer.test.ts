// The pure parts of the photo viewer: the order it pages through and where a step leads. The
// stored file URI is tested with `storedFileUri`. Synthetic data only.
import { describe, expect, it } from '@jest/globals';
import type { Photo, PhotoStage } from '@nordbrise/home-core';

import {
  photoAfterDelete,
  photoViewerHref,
  stepPhoto,
  wallDetailOrder,
} from '../../../features/photos/photo-viewer';
import { syntheticPhoto } from '../../../test-support/fake-read-access';

const WALL_ID = '01900000-0000-7000-8000-000000000002';

function photo(n: number, stage: PhotoStage): Photo {
  return syntheticPhoto(`01900000-0000-7000-8000-0000000000a${n}`, WALL_ID, { stage });
}

describe('wallDetailOrder', () => {
  it('groups by stage in the order of BUILDING_STAGES and keeps the stored order inside a group', () => {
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

describe('photoAfterDelete', () => {
  const photos = [photo(1, 'shell'), photo(2, 'shell'), photo(3, 'finished')];

  it('takes the next photo, else the previous one (#164)', () => {
    expect(photoAfterDelete(photos, 0)).toBe(photos[1]);
    expect(photoAfterDelete(photos, 1)).toBe(photos[2]);
    expect(photoAfterDelete(photos, 2)).toBe(photos[1]);
  });

  it('is null for the only photo of the wall', () => {
    expect(photoAfterDelete([photo(1, 'shell')], 0)).toBeNull();
  });
});
