// "Foto bearbeiten" (#190) as its route renders it, over an in-memory fake of `photo.update`. The
// way there from the wall detail and back is tested with the real routes in
// __tests__/app/navigation.test.tsx. Synthetic data only.
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { DatabaseError } from '@nordbrise/home-core';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';

import type { PhotoEditInput } from '../../../features/photos/edit-photo';
import { EditPhotoForm } from '../../../features/photos/edit-photo-form';
import { EditPhotoScreen, editPhotoHref } from '../../../features/photos/edit-photo-screen';
import type { DataAccess } from '../../../services/data-access/data-access';
import { DataAccessProvider } from '../../../services/data-access/data-access-context';
import {
  fakePhotoEditStore,
  type FakePhotoEditStore,
} from '../../../test-support/fake-photo-edit-store';
import { syntheticPhoto } from '../../../test-support/fake-read-access';

jest.mock('expo-router', () => ({
  router: { back: jest.fn(), dismissTo: jest.fn() },
  useFocusEffect: jest.requireActual<typeof import('../../../test-support/fake-focus')>(
    '../../../test-support/fake-focus',
  ).fakeUseFocusEffect,
  // Nothing to hold back without a navigator; leaving-forms.test.tsx tests the question with one.
  usePreventRemove: () => () => undefined,
}));

const WALL_ID = '01900000-0000-7000-8000-000000000002';
const PHOTO_ID = '01900000-0000-7000-8000-0000000000a1';
const MISSING_ID = '01900000-0000-7000-8000-0000000000ff';
const SAVE = 'Speichern';
const CANCEL = 'Abbrechen';
const NOTE = 'Notiz (freiwillig)';
const NOT_SAVED = /^Heimro hat nachgesehen: Hier stehen Eingaben, die noch nicht gespeichert sind/;

const COMMIT_FAILED = new DatabaseError({
  code: 'write-failed',
  step: 'commit',
  reason: 'error',
  entity: null,
});

function storeWithPhoto(note: string | null = 'Steckdose links'): FakePhotoEditStore {
  return fakePhotoEditStore([syntheticPhoto(PHOTO_ID, WALL_ID, { note })]);
}

async function renderScreen(access: DataAccess, photoId: string = PHOTO_ID) {
  await render(
    <DataAccessProvider value={access}>
      <EditPhotoScreen photoId={photoId} />
    </DataAccessProvider>,
  );
}

async function typeNote(text: string) {
  await fireEvent.changeText(screen.getByLabelText(NOTE), text);
}

async function choose(stage: string) {
  await fireEvent.press(screen.getByRole('radio', { name: stage }));
}

async function save() {
  await fireEvent.press(screen.getByRole('button', { name: SAVE }));
}

function noteValue(): unknown {
  return screen.getByLabelText(NOTE).props.value;
}

function checkedStage(): unknown {
  return screen
    .getAllByRole('radio')
    .filter((radio) => radio.props.accessibilityState?.checked === true)
    .map((radio) => radio.props.accessibilityLabel);
}

afterEach(() => {
  jest.mocked(router.back).mockClear();
});

describe('editPhotoHref', () => {
  it('leads to the static edit route with the photo ID as parameter', () => {
    expect(editPhotoHref(PHOTO_ID)).toEqual({
      pathname: '/photo/edit',
      params: { photoId: PHOTO_ID },
    });
  });
});

describe('EditPhotoScreen', () => {
  it('starts with the stored note and stage, the three stages to choose from', async () => {
    await renderScreen(storeWithPhoto().access);

    expect(noteValue()).toBe('Steckdose links');
    expect(screen.getAllByRole('radio').map((radio) => radio.props.accessibilityLabel)).toEqual([
      'Rohbau',
      'Vor dem Verputzen',
      'Fertig',
    ]);
    expect(checkedStage()).toEqual(['Rohbau']);
  });

  it('offers no form for a label photo, which has no building stage (ADR-0062)', async () => {
    const photo = syntheticPhoto(PHOTO_ID, WALL_ID, { stage: 'label' });
    await renderScreen(fakePhotoEditStore([photo]).access);

    expect(screen.getByText('Foto nicht gefunden')).toBeTruthy();
    expect(screen.queryByRole('radio')).toBeNull();
  });

  it('starts with an empty note field for a photo without note', async () => {
    await renderScreen(storeWithPhoto(null).access);

    expect(noteValue()).toBe('');
  });

  it('saves the changed note and stage and goes back once', async () => {
    const store = storeWithPhoto();
    await renderScreen(store.access);

    await typeNote('Kabel verputzt');
    await choose('Vor dem Verputzen');
    expect(checkedStage()).toEqual(['Vor dem Verputzen']);
    await save();
    // A second tap before the screen is gone saves nothing more.
    await save();

    expect(store.calls).toEqual([
      { id: PHOTO_ID, patch: { note: 'Kabel verputzt', stage: 'before_plaster' } },
    ]);
    expect(store.photos()[0]).toMatchObject({ note: 'Kabel verputzt', stage: 'before_plaster' });
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('saves null when the note is emptied', async () => {
    const store = storeWithPhoto();
    await renderScreen(store.access);

    await typeNote('  ');
    await save();

    expect(store.photos()[0]?.note).toBeNull();
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('writes nothing on "Abbrechen" and goes back', async () => {
    const store = storeWithPhoto();
    await renderScreen(store.access);

    await typeNote('Verworfen');
    await choose('Fertig');
    await fireEvent.press(screen.getByRole('button', { name: CANCEL }));

    expect(store.calls).toEqual([]);
    expect(store.photos()[0]).toMatchObject({ note: 'Steckdose links', stage: 'shell' });
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('marks a too long note at the field, keeps the input and writes nothing', async () => {
    const store = storeWithPhoto();
    await renderScreen(store.access);
    const tooLong = 'x'.repeat(5_001);

    await typeNote(tooLong);
    await choose('Fertig');
    await save();

    expect(screen.getByText(/^Die Notiz ist 5\.001 Zeichen lang/)).toBeOnTheScreen();
    expect(screen.getByLabelText(NOTE).props.accessibilityHint).toMatch(/^Die Notiz ist/);
    expect(noteValue()).toBe(tooLong);
    expect(checkedStage()).toEqual(['Fertig']);
    expect(store.writes()).toBe(0);
    expect(router.back).not.toHaveBeenCalled();

    // Typing clears the issue; it is checked again on the next save.
    await typeNote('Kurz');
    expect(screen.queryByText(/^Die Notiz ist/)).toBeNull();

    await save();
    expect(store.photos()[0]).toMatchObject({ note: 'Kurz', stage: 'finished' });
  });

  it('keeps the input after a failed write and saves it on "Erneut versuchen"', async () => {
    const store = storeWithPhoto();
    store.queueFailure({
      kind: 'throw',
      error: new DatabaseError(
        { code: 'write-failed', step: 'statement', reason: 'error', entity: 'photo' },
        { cause: new Error('SQLITE_IOERR: disk I/O error') },
      ),
    });
    await renderScreen(store.access);

    await typeNote('Neu');
    await choose('Fertig');
    await save();

    expect(screen.getByRole('header', { name: 'Nicht gespeichert' })).toBeOnTheScreen();
    expect(screen.queryByText(/SQLITE_IOERR/)).toBeNull();
    expect(noteValue()).toBe('Neu');
    expect(checkedStage()).toEqual(['Fertig']);
    expect(store.photos()[0]).toMatchObject({ note: 'Steckdose links', stage: 'shell' });

    await fireEvent.press(screen.getByRole('button', { name: 'Erneut versuchen' }));

    expect(store.photos()[0]).toMatchObject({ note: 'Neu', stage: 'finished' });
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('says on "Neu laden" that the photo is deleted, and keeps the input (#756)', async () => {
    const store = storeWithPhoto();
    await renderScreen(store.access);
    // Moved to the trash on another screen while this one was open.
    store.trash(PHOTO_ID);

    await typeNote('Neu');
    await save();

    expect(
      screen.getByText(/^Der Eintrag, zu dem die Änderung gehört, liegt im Papierkorb\./),
    ).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: SAVE })).toBeNull();

    await fireEvent.press(screen.getByRole('button', { name: 'Neu laden' }));

    expect(screen.getByRole('header', { name: 'Eintrag gelöscht' })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: SAVE })).toBeNull();
    expect(noteValue()).toBe('Neu');
    expect(router.back).not.toHaveBeenCalled();
  });

  it('after an uncertain save that landed, goes back on "Neu laden" without a second write', async () => {
    const store = storeWithPhoto();
    store.queueFailure({ kind: 'landThenFail', error: COMMIT_FAILED });
    await renderScreen(store.access);

    await choose('Fertig');
    await save();

    expect(screen.getByRole('header', { name: 'Speichern nicht bestätigt' })).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Neu laden' }));

    expect(store.calls).toHaveLength(1);
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('after an uncertain save that did not land, says so on "Neu laden" and opens saving again', async () => {
    const store = storeWithPhoto();
    store.queueFailure({ kind: 'throw', error: COMMIT_FAILED });
    await renderScreen(store.access);

    await choose('Fertig');
    await save();
    await fireEvent.press(screen.getByRole('button', { name: 'Neu laden' }));

    expect(screen.getByText(NOT_SAVED)).toBeOnTheScreen();
    expect(checkedStage()).toEqual(['Fertig']);

    await save();

    expect(store.photos()[0]?.stage).toBe('finished');
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('never says that nothing is stored after a save that landed, if more was typed (#753)', async () => {
    const store = storeWithPhoto();
    store.queueFailure({ kind: 'landThenFail', error: COMMIT_FAILED });
    await renderScreen(store.access);

    await choose('Fertig');
    await save();
    await typeNote('Neu');
    await fireEvent.press(screen.getByRole('button', { name: 'Neu laden' }));

    expect(store.photos()[0]).toMatchObject({ note: 'Steckdose links', stage: 'finished' });
    expect(screen.getByText(NOT_SAVED)).toBeOnTheScreen();
    expect(screen.queryByText(/^Nicht gespeichert|nicht übernommen/)).toBeNull();
    expect(noteValue()).toBe('Neu');

    await save();

    expect(store.photos()[0]).toMatchObject({ note: 'Neu', stage: 'finished' });
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('keeps the lock when the read of "Neu laden" fails, and its retry reads instead of saving', async () => {
    const store = storeWithPhoto();
    store.queueFailure({ kind: 'throw', error: COMMIT_FAILED });
    await renderScreen(store.access);

    await choose('Fertig');
    await save();
    store.queueReadFailure(new DatabaseError({ code: 'read-failed', entity: 'photo' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Neu laden' }));

    expect(screen.getByRole('header', { name: 'Daten nicht geladen' })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: SAVE })).toBeNull();

    await fireEvent.press(screen.getByRole('button', { name: 'Erneut versuchen' }));

    expect(store.calls).toHaveLength(1);
    expect(screen.getByText(NOT_SAVED)).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: SAVE })).toBeOnTheScreen();
  });

  it('shows that the photo is gone for an unknown ID', async () => {
    await renderScreen(storeWithPhoto().access, MISSING_ID);

    expect(screen.getByRole('header', { name: 'Foto nicht gefunden' })).toBeOnTheScreen();
  });
});

describe('EditPhotoForm', () => {
  it('shows a refused stage at the stage field and clears it when a stage is chosen', async () => {
    const save = jest.fn((_input: PhotoEditInput) => ({
      kind: 'invalid' as const,
      noteIssue: null,
      stageIssue: { field: 'stage' as const, code: 'required' as const },
    }));
    await render(
      <EditPhotoForm
        photo={{ note: null, stage: 'shell' }}
        save={save}
        recheck={() => ({ kind: 'not-saved' })}
        readStored={() => ({ note: '', stage: 'shell' })}
        leave={jest.fn()}
        cancel={jest.fn()}
      />,
    );

    await fireEvent.press(screen.getByRole('button', { name: SAVE }));
    expect(
      screen.getByText('Heimro kann das Foto ohne Stufe nicht speichern. Eine Stufe wählen.'),
    ).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('radio', { name: 'Fertig' }));
    expect(screen.queryByText(/ohne Stufe/)).toBeNull();
    expect(save).toHaveBeenCalledWith({ note: '', stage: 'shell' });
  });
});
