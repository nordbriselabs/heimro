// Saving a photo's note and stage (#190) over the in-memory fake of `photo.update`, which checks
// and cleans with home-core's own `checkPhotoPatch`. Synthetic data only.
import { describe, expect, it } from '@jest/globals';
import { DatabaseError } from '@nordbrise/home-core';

import {
  readStoredPhotoEdit,
  recheckPhotoEdit,
  savePhotoEdit,
} from '../../../features/photos/edit-photo';
import { EntryDeletedError } from '../../../services/data-access/entry-deleted';
import { fakePhotoEditStore } from '../../../test-support/fake-photo-edit-store';
import { syntheticPhoto } from '../../../test-support/fake-read-access';

const WALL_ID = '01900000-0000-7000-8000-000000000002';
const PHOTO_ID = '01900000-0000-7000-8000-0000000000a1';
const MISSING_ID = '01900000-0000-7000-8000-0000000000ff';

const WRITE_FAILED = new DatabaseError({
  code: 'write-failed',
  step: 'statement',
  reason: 'error',
  entity: 'photo',
});

function storeWithPhoto(note: string | null = 'Steckdose links') {
  return fakePhotoEditStore([syntheticPhoto(PHOTO_ID, WALL_ID, { note })]);
}

describe('savePhotoEdit', () => {
  it('stores the new note and stage, the note cleaned by home-core', () => {
    const store = storeWithPhoto();

    const outcome = savePhotoEdit(store.access.repositories, {
      photoId: PHOTO_ID,
      note: '  Kabel verputzt\n',
      stage: 'finished',
    });

    expect(outcome).toEqual({ kind: 'saved' });
    expect(store.calls).toEqual([
      { id: PHOTO_ID, patch: { note: '  Kabel verputzt\n', stage: 'finished' } },
    ]);
    expect(store.photos()).toMatchObject([
      { id: PHOTO_ID, note: 'Kabel verputzt', stage: 'finished' },
    ]);
  });

  it.each(['', '   ', '\n\t'])('sends and stores null for an empty note (%j)', (note) => {
    const store = storeWithPhoto();

    const outcome = savePhotoEdit(store.access.repositories, {
      photoId: PHOTO_ID,
      note,
      stage: 'shell',
    });

    expect(outcome).toEqual({ kind: 'saved' });
    expect(store.calls[0]?.patch).toEqual({ note: null, stage: 'shell' });
    expect(store.photos()[0]?.note).toBeNull();
  });

  it('writes nothing when nothing changed, so saving again is safe', () => {
    const store = storeWithPhoto();
    const request = { photoId: PHOTO_ID, note: 'Steckdose links', stage: 'shell' } as const;

    expect(savePhotoEdit(store.access.repositories, request)).toEqual({ kind: 'saved' });
    expect(savePhotoEdit(store.access.repositories, request)).toEqual({ kind: 'saved' });

    expect(store.writes()).toBe(0);
  });

  it('reports a note that is too long and writes nothing', () => {
    const store = storeWithPhoto();

    const outcome = savePhotoEdit(store.access.repositories, {
      photoId: PHOTO_ID,
      note: 'a'.repeat(5_001),
      stage: 'finished',
    });

    expect(outcome).toEqual({
      kind: 'invalid',
      noteIssue: { field: 'note', code: 'tooLong', max: 5_000, actual: 5_001 },
      stageIssue: null,
    });
    expect(store.writes()).toBe(0);
    expect(store.photos()[0]).toMatchObject({ note: 'Steckdose links', stage: 'shell' });
  });

  it('reports a missing stage from an untyped caller', () => {
    const store = storeWithPhoto();

    const outcome = savePhotoEdit(store.access.repositories, {
      photoId: PHOTO_ID,
      note: 'Steckdose links',
      // An untyped caller; the form always has a stage.
      stage: null as unknown as 'shell',
    });

    expect(outcome).toEqual({
      kind: 'invalid',
      noteIssue: null,
      stageIssue: { field: 'stage', code: 'required' },
    });
  });

  it.each([
    ['a failed write', WRITE_FAILED],
    [
      'a photo in the trash',
      new DatabaseError({ code: 'entity-deleted', entity: 'photo', id: PHOTO_ID }),
    ],
  ])('returns %s as failed and stores nothing', (_name, error) => {
    const store = storeWithPhoto();
    store.queueFailure({ kind: 'throw', error });

    const outcome = savePhotoEdit(store.access.repositories, {
      photoId: PHOTO_ID,
      note: 'Neu',
      stage: 'finished',
    });

    expect(outcome).toEqual({ kind: 'failed', error });
    expect(store.photos()[0]).toMatchObject({ note: 'Steckdose links', stage: 'shell' });
  });

  it('returns entity-not-found for a missing photo as failed', () => {
    const store = storeWithPhoto();

    const outcome = savePhotoEdit(store.access.repositories, {
      photoId: MISSING_ID,
      note: '',
      stage: 'shell',
    });

    expect(outcome).toMatchObject({ kind: 'failed' });
  });
});

describe('readStoredPhotoEdit', () => {
  it('reads note and stage as the form shows them, an empty note for none', () => {
    const read = (note: string | null) =>
      readStoredPhotoEdit(storeWithPhoto(note).access.repositories, PHOTO_ID);

    expect(read('Steckdose links')).toEqual({ note: 'Steckdose links', stage: 'shell' });
    expect(read(null)).toEqual({ note: '', stage: 'shell' });
  });

  it('answers null if the photo is gone or cannot be read', () => {
    const store = storeWithPhoto();
    expect(readStoredPhotoEdit(store.access.repositories, MISSING_ID)).toBeNull();

    store.queueReadFailure(new DatabaseError({ code: 'read-failed', entity: 'photo' }));
    expect(readStoredPhotoEdit(store.access.repositories, PHOTO_ID)).toBeNull();
  });
});

describe('recheckPhotoEdit', () => {
  const request = { photoId: PHOTO_ID, note: ' Kabel verputzt ', stage: 'finished' } as const;

  it('finds the input saved when the earlier try landed', () => {
    const store = storeWithPhoto();
    store.queueFailure({ kind: 'landThenFail', error: WRITE_FAILED });
    savePhotoEdit(store.access.repositories, request);

    expect(recheckPhotoEdit(store.access.repositories, request)).toEqual({ kind: 'saved' });
  });

  it('finds a cleared note saved as null', () => {
    const store = storeWithPhoto(null);

    expect(
      recheckPhotoEdit(store.access.repositories, { photoId: PHOTO_ID, note: ' ', stage: 'shell' }),
    ).toEqual({ kind: 'saved' });
  });

  it.each([
    ['the note', { note: 'Anders', stage: 'shell' }],
    ['the stage', { note: 'Steckdose links', stage: 'finished' }],
  ] as const)('finds the input not saved when %s differs', (_name, fields) => {
    const store = storeWithPhoto();

    expect(recheckPhotoEdit(store.access.repositories, { photoId: PHOTO_ID, ...fields })).toEqual({
      kind: 'not-saved',
    });
  });

  it('finds input that home-core refuses not saved', () => {
    const store = storeWithPhoto();

    expect(
      recheckPhotoEdit(store.access.repositories, {
        photoId: PHOTO_ID,
        note: 'a'.repeat(5_001),
        stage: 'shell',
      }),
    ).toEqual({ kind: 'not-saved' });
  });

  it('says that the photo is deleted, not that it can be left (#756)', () => {
    const store = storeWithPhoto();
    store.trash(PHOTO_ID);

    expect(recheckPhotoEdit(store.access.repositories, request)).toEqual({
      kind: 'failed',
      error: new EntryDeletedError(),
    });
  });

  it('returns a failed read as failed', () => {
    const store = storeWithPhoto();
    const error = new DatabaseError({ code: 'read-failed', entity: 'photo' });
    store.queueReadFailure(error);

    expect(recheckPhotoEdit(store.access.repositories, request)).toEqual({
      kind: 'failed',
      error,
    });
  });
});
