// "Raum umbenennen", without a navigator: the writes go to an in-memory fake of the Room
// repository, and leaving the screen is checked as the call of `router.back`. The way back to the
// room detail, which then shows the new name, is tested with the real routes in
// __tests__/app/navigation.test.tsx. The form's error handling is the one of "Raum anlegen"
// (create-room-screen.test.tsx); here only what renaming does differently.
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { DatabaseError } from '@nordbrise/home-core';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';

import { RenameRoomScreen } from '../../../features/rooms/rename-room-screen';
import { DataAccessProvider } from '../../../services/data-access/data-access-context';
import {
  syntheticFloor,
  syntheticProperty,
  syntheticRoom,
} from '../../../test-support/fake-read-access';
import { refocus } from '../../../test-support/fake-focus';
import { fakeRoomStore, type FakeRoomStore } from '../../../test-support/fake-room-store';

jest.mock('expo-router', () => ({
  router: { back: jest.fn(), dismissTo: jest.fn() },
  useFocusEffect: jest.requireActual<typeof import('../../../test-support/fake-focus')>(
    '../../../test-support/fake-focus',
  ).fakeUseFocusEffect,
  // Nothing to hold back without a navigator; leaving-forms.test.tsx tests the question with one.
  usePreventRemove: () => () => undefined,
}));

const HOUSE_ID = '01900000-0000-7000-8000-0000000000a1';
const GROUND_ID = '01900000-0000-7000-8000-0000000000b1';
const KITCHEN_ID = '01900000-0000-7000-8000-0000000000c1';
const MISSING_ID = '01900000-0000-7000-8000-0000000000ff';
const SAVE = 'Speichern';
const NOT_SAVED =
  'Heimro hat nachgesehen: Hier stehen Eingaben, die noch nicht gespeichert sind. Erneut „Speichern“ tippen.';

function store() {
  return fakeRoomStore({
    properties: [syntheticProperty(HOUSE_ID, 'Haus Muster')],
    floors: [syntheticFloor(GROUND_ID, HOUSE_ID, 'Erdgeschoss', 0)],
    rooms: [syntheticRoom(KITCHEN_ID, 'Küche', GROUND_ID)],
  });
}

async function renderScreen(rooms: FakeRoomStore, roomId = KITCHEN_ID) {
  await render(
    <DataAccessProvider value={rooms.access}>
      <RenameRoomScreen roomId={roomId} />
    </DataAccessProvider>,
  );
}

async function typeName(name: string) {
  await fireEvent.changeText(screen.getByLabelText('Name'), name);
}

async function save() {
  await fireEvent.press(screen.getByRole('button', { name: SAVE }));
}

function names(rooms: FakeRoomStore) {
  return rooms.rooms.map((room) => room.name);
}

const uncertainCommit = new DatabaseError({
  code: 'write-failed',
  step: 'commit',
  reason: 'error',
  entity: null,
});

describe('RenameRoomScreen', () => {
  beforeEach(() => {
    jest.mocked(router.back).mockClear();
  });

  it('starts with the stored name and offers no suggestions', async () => {
    await renderScreen(store());

    expect(screen.getByText('Einen neuen Namen für den Raum eingeben.')).toBeOnTheScreen();
    expect(screen.getByLabelText('Name').props.value).toBe('Küche');
    expect(screen.queryByText('Vorschläge')).toBeNull();
    expect(screen.getAllByRole('button').map((button) => button.props.accessibilityRole)).toEqual([
      'button',
    ]);
  });

  it('renames the room and goes back', async () => {
    const rooms = store();
    await renderScreen(rooms);

    await typeName('Wohnküche');
    await save();

    expect(rooms.updateCalls).toEqual([{ id: KITCHEN_ID, patch: { name: 'Wohnküche' } }]);
    expect(names(rooms)).toEqual(['Wohnküche']);
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('marks an emptied name next to the field and keeps the stored one', async () => {
    const rooms = store();
    await renderScreen(rooms);

    await typeName('');
    await save();

    expect(
      screen.getByText('Der Name fehlt. Einen Namen eingeben, zum Beispiel „Küche“.'),
    ).toBeOnTheScreen();
    expect(names(rooms)).toEqual(['Küche']);
    expect(router.back).not.toHaveBeenCalled();
  });

  it('after an uncertain commit that landed, "Neu laden" finds the name stored and goes back', async () => {
    const rooms = store();
    rooms.queueFailure({ kind: 'landThenFail', error: uncertainCommit });
    await renderScreen(rooms);

    await typeName('Wohnküche ');
    await save();
    expect(screen.getByRole('header', { name: 'Speichern nicht bestätigt' })).toBeOnTheScreen();
    // "Neu laden" comes first, from the button and the keyboard alike.
    expect(screen.queryByRole('button', { name: SAVE })).toBeNull();
    await fireEvent(screen.getByLabelText('Name'), 'submitEditing');
    expect(rooms.updateCalls).toHaveLength(1);

    await fireEvent.press(screen.getByRole('button', { name: 'Neu laden' }));

    // Stored as typed, after home-core's cleaning: nothing is saved again.
    expect(rooms.updateCalls).toHaveLength(1);
    expect(names(rooms)).toEqual(['Wohnküche']);
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('after an uncertain commit that did not land, "Neu laden" says so, keeps the input and saves again', async () => {
    const rooms = store();
    rooms.queueFailure({ kind: 'throw', error: uncertainCommit });
    await renderScreen(rooms);

    await typeName('Wohnküche');
    await save();
    await fireEvent.press(screen.getByRole('button', { name: 'Neu laden' }));

    expect(router.back).not.toHaveBeenCalled();
    expect(screen.queryByRole('header', { name: 'Speichern nicht bestätigt' })).toBeNull();
    expect(screen.getByText(NOT_SAVED)).toBeOnTheScreen();
    expect(screen.getByLabelText('Name').props.value).toBe('Wohnküche');

    await save();

    expect(names(rooms)).toEqual(['Wohnküche']);
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('never says that nothing is stored after a save that landed, if more was typed (#753)', async () => {
    const rooms = store();
    rooms.queueFailure({ kind: 'landThenFail', error: uncertainCommit });
    await renderScreen(rooms);

    await typeName('Wohnküche');
    await save();
    await typeName('Wohnküche Süd');
    await fireEvent.press(screen.getByRole('button', { name: 'Neu laden' }));

    expect(names(rooms)).toEqual(['Wohnküche']);
    expect(screen.getByText(NOT_SAVED)).toBeOnTheScreen();
    expect(screen.queryByText(/^Nicht gespeichert|nicht übernommen/)).toBeNull();
    expect(screen.getByLabelText('Name').props.value).toBe('Wohnküche Süd');

    await save();

    expect(names(rooms)).toEqual(['Wohnküche Süd']);
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('after a failed rollback, saves nothing from the keyboard either', async () => {
    const rooms = store();
    rooms.queueFailure({ kind: 'throw', error: new DatabaseError({ code: 'rollback-failed' }) });
    await renderScreen(rooms);

    await typeName('Wohnküche');
    await save();
    expect(screen.getByRole('header', { name: 'Bitte Heimro neu starten' })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: SAVE })).toBeNull();

    await fireEvent(screen.getByLabelText('Name'), 'submitEditing');

    expect(rooms.updateCalls).toHaveLength(1);
    expect(names(rooms)).toEqual(['Küche']);
    expect(router.back).not.toHaveBeenCalled();
  });

  it('keeps the typed name when the user comes back and the room would no longer read', async () => {
    const rooms = store();
    await renderScreen(rooms);
    await typeName('Wohnküche');
    const findRoom = jest.spyOn(rooms.access.repositories.room, 'findById');
    findRoom.mockImplementation(() => {
      throw new DatabaseError({ code: 'read-failed', entity: 'room' });
    });

    await refocus();

    expect(findRoom).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Name').props.value).toBe('Wohnküche');
    findRoom.mockRestore();

    await save();

    expect(names(rooms)).toEqual(['Wohnküche']);
  });

  it('says on "Neu laden" that the room is deleted, and keeps the input (#756)', async () => {
    const rooms = store();
    await renderScreen(rooms);
    rooms.removeRoom(KITCHEN_ID);

    await typeName('Wohnküche');
    await save();
    expect(screen.getByText(/Der Eintrag ist nicht mehr vorhanden/)).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Neu laden' }));

    expect(screen.getByRole('header', { name: 'Eintrag gelöscht' })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: SAVE })).toBeNull();
    expect(screen.getByLabelText('Name').props.value).toBe('Wohnküche');
    expect(router.back).not.toHaveBeenCalled();
  });

  it('says that the room is gone for an unknown room ID', async () => {
    await renderScreen(store(), MISSING_ID);

    expect(screen.getByRole('header', { name: 'Raum nicht gefunden' })).toBeOnTheScreen();
  });
});
