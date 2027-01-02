// "Raum anlegen" on a floor, without a navigator: the writes go to an in-memory fake of the Room
// repository, and leaving the screen is checked as the call of `router.back`. The way back to the
// overview, which then shows the new room, is tested with the real routes in
// __tests__/app/navigation.test.tsx.
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { DatabaseError } from '@nordbrise/home-core';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';
import { AccessibilityInfo, Platform } from 'react-native';

import { CreateRoomScreen } from '../../../features/rooms/create-room-screen';
import { DataAccessProvider } from '../../../services/data-access/data-access-context';
import { WritesBlockedError } from '../../../services/data-access/guarded-repositories';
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
const MISSING_ID = '01900000-0000-7000-8000-0000000000ff';
const SAVE = 'Raum anlegen';
const NOT_SAVED =
  'Nicht gespeichert. Heimro hat nachgesehen: Der Raum ist noch nicht angelegt. Erneut „Raum anlegen“ tippen.';

const SUGGESTIONS = [
  'Küche',
  'Bad',
  'Wohnzimmer',
  'Schlafzimmer',
  'Kinderzimmer',
  'Flur',
  'Gäste-WC',
  'Arbeitszimmer',
  'Esszimmer',
  'Hauswirtschaftsraum',
  'Abstellraum',
];

function store() {
  return fakeRoomStore({
    properties: [syntheticProperty(HOUSE_ID, 'Haus Muster')],
    floors: [syntheticFloor(GROUND_ID, HOUSE_ID, 'Erdgeschoss', 0)],
    rooms: [syntheticRoom('01900000-0000-7000-8000-0000000000c1', 'Flur', GROUND_ID)],
  });
}

async function renderScreen(rooms: FakeRoomStore, floorId = GROUND_ID) {
  await render(
    <DataAccessProvider value={rooms.access}>
      <CreateRoomScreen floorId={floorId} />
    </DataAccessProvider>,
  );
}

async function typeName(name: string) {
  await fireEvent.changeText(screen.getByLabelText('Eigener Name'), name);
}

async function submitFromKeyboard() {
  await fireEvent(screen.getByLabelText('Eigener Name'), 'submitEditing');
}

async function save() {
  await fireEvent.press(screen.getByRole('button', { name: SAVE }));
}

function names(rooms: FakeRoomStore) {
  return rooms.rooms.map((room) => room.name);
}

function writeFailure(step: 'statement' | 'commit', reason: 'error' | 'storage-full' = 'error') {
  return new DatabaseError({ code: 'write-failed', step, reason, entity: 'room' });
}

describe('CreateRoomScreen', () => {
  beforeEach(() => {
    jest.mocked(router.back).mockClear();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('names the floor and offers the suggestions in their order and an empty field', async () => {
    await renderScreen(store());

    expect(screen.getByText(/^Neuer Raum in Erdgeschoss\./)).toBeOnTheScreen();
    expect(screen.getByText('Vorschläge')).toBeOnTheScreen();
    const shown = screen
      .getAllByText(new RegExp(`^(${SUGGESTIONS.join('|')})$`))
      .map((text) => text.props.children);
    expect(shown).toEqual(SUGGESTIONS);
    // Each suggestion is a button that says it creates the room at once.
    expect(screen.getAllByHintText('Legt den Raum mit diesem Namen an.')).toHaveLength(
      SUGGESTIONS.length,
    );
    expect(screen.getByRole('button', { name: 'Küche' })).toBeOnTheScreen();
    expect(screen.getByLabelText('Eigener Name').props.value).toBe('');
  });

  it('creates a room with one tap on a suggestion, on this floor, and goes back (A-F1-1)', async () => {
    const rooms = store();
    await renderScreen(rooms);

    await fireEvent.press(screen.getByRole('button', { name: 'Küche' }));

    expect(rooms.createCalls).toEqual([
      { id: rooms.createCalls[0]?.id, input: { floorId: GROUND_ID, name: 'Küche' } },
    ]);
    expect(names(rooms)).toEqual(['Flur', 'Küche']);
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('saves nothing more on a second tap before the screen is gone', async () => {
    const rooms = store();
    await renderScreen(rooms);

    await fireEvent.press(screen.getByRole('button', { name: 'Küche' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Bad' }));

    expect(names(rooms)).toEqual(['Flur', 'Küche']);
    expect(rooms.createCalls).toHaveLength(1);
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('creates a room with a name of its own, cleaned by home-core', async () => {
    const rooms = store();
    await renderScreen(rooms);

    await typeName('  Hobbyraum ');
    await save();

    expect(names(rooms)).toEqual(['Flur', 'Hobbyraum']);
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('saves from the keyboard too', async () => {
    const rooms = store();
    await renderScreen(rooms);

    await typeName('Sauna');
    await submitFromKeyboard();

    expect(names(rooms)).toEqual(['Flur', 'Sauna']);
  });

  it('marks a missing name next to the field, saves nothing and stays', async () => {
    const rooms = store();
    await renderScreen(rooms);

    await save();

    const issue = 'Der Name fehlt. Einen Namen eingeben, zum Beispiel „Küche“.';
    expect(screen.getByText(issue)).toBeOnTheScreen();
    expect(screen.getByLabelText('Eigener Name').props.accessibilityHint).toBe(issue);
    expect(names(rooms)).toEqual(['Flur']);
    expect(router.back).not.toHaveBeenCalled();

    // Typing again takes the old issue away; the next save checks again.
    await typeName('B');
    expect(screen.queryByText(issue)).toBeNull();
  });

  it('names the lengths of a too long name, formatted', async () => {
    await renderScreen(store());

    await typeName('B'.repeat(1234));
    await save();

    expect(
      screen.getByText(
        'Der Name ist 1.234 Zeichen lang, erlaubt sind höchstens 120. Den Namen kürzen.',
      ),
    ).toBeOnTheScreen();
  });

  it('keeps a picked suggestion after a failed write and saves it on "Erneut versuchen" with the same ID', async () => {
    const rooms = store();
    rooms.queueFailure({ kind: 'throw', error: writeFailure('statement') });
    await renderScreen(rooms);

    await fireEvent.press(screen.getByRole('button', { name: 'Bad' }));

    expect(screen.getByRole('header', { name: 'Nicht gespeichert' })).toBeOnTheScreen();
    expect(screen.getByLabelText('Eigener Name').props.value).toBe('Bad');
    expect(names(rooms)).toEqual(['Flur']);
    expect(router.back).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByRole('button', { name: 'Erneut versuchen' }));

    const [first, second] = rooms.createCalls;
    expect(second?.id).toBe(first?.id);
    expect(second?.input).toEqual(first?.input);
    expect(names(rooms)).toEqual(['Flur', 'Bad']);
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('after an uncertain commit, offers only "Neu laden": a corrected name is not saved over the landed one', async () => {
    const rooms = store();
    rooms.queueFailure({ kind: 'landThenFail', error: writeFailure('commit') });
    await renderScreen(rooms);

    await typeName('Bda');
    await save();
    expect(screen.getByRole('header', { name: 'Speichern nicht bestätigt' })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: SAVE })).toBeNull();
    expect(screen.queryByText('Vorschläge')).toBeNull();

    // The typo is corrected, but no path saves it: under the same ID the store would answer
    // "Bereits gespeichert" although "Bad" was never stored.
    await typeName('Bad');
    await submitFromKeyboard();

    expect(rooms.createCalls).toHaveLength(1);
    expect(screen.queryByRole('header', { name: 'Bereits gespeichert' })).toBeNull();

    await fireEvent.press(screen.getByRole('button', { name: 'Neu laden' }));

    // The room landed under the old name: the form says so, and the button now renames it (#760).
    expect(router.back).not.toHaveBeenCalled();
    expect(
      screen.getByText(
        'Heimro hat nachgesehen: Der vorige Versuch hat geklappt, angelegt ist „Bda“. „Umbenennen“ tippen, um stattdessen den eingegebenen Namen zu speichern.',
      ),
    ).toBeOnTheScreen();
    expect(screen.getByLabelText('Eigener Name').props.value).toBe('Bad');
    // A suggestion creates a room; here it would rename the one just created.
    expect(screen.queryByText('Vorschläge')).toBeNull();
    expect(screen.queryByRole('button', { name: SAVE })).toBeNull();

    await fireEvent.press(screen.getByRole('button', { name: 'Umbenennen' }));

    expect(names(rooms)).toEqual(['Flur', 'Bad']);
    expect(rooms.createCalls).toHaveLength(1);
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('keeps renaming the room that landed after a refused name and failed tries (#760)', async () => {
    const rooms = store();
    rooms.queueFailure({ kind: 'landThenFail', error: writeFailure('commit') });
    await renderScreen(rooms);
    await typeName('Bda');
    await save();
    await typeName(' ');
    await fireEvent.press(screen.getByRole('button', { name: 'Neu laden' }));

    await fireEvent.press(screen.getByRole('button', { name: 'Umbenennen' }));
    expect(screen.getByText(/^Der Name fehlt/)).toBeOnTheScreen();

    rooms.queueFailure({ kind: 'throw', error: writeFailure('statement') });
    await typeName('Bad');
    await submitFromKeyboard();
    await fireEvent.press(screen.getByRole('button', { name: 'Erneut versuchen' }));

    expect(names(rooms)).toEqual(['Flur', 'Bad']);
    expect(rooms.createCalls).toHaveLength(1);
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('goes back on "Neu laden" when the unconfirmed renaming landed (#760)', async () => {
    const rooms = store();
    rooms.queueFailure({ kind: 'landThenFail', error: writeFailure('commit') });
    rooms.queueFailure({ kind: 'landThenFail', error: writeFailure('commit') });
    await renderScreen(rooms);
    await typeName('Bda');
    await save();
    await typeName('Bad');
    await fireEvent.press(screen.getByRole('button', { name: 'Neu laden' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Umbenennen' }));
    expect(router.back).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByRole('button', { name: 'Neu laden' }));

    expect(names(rooms)).toEqual(['Flur', 'Bad']);
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('says "Nicht gespeichert" and stays with the input when "Neu laden" finds that nothing was saved', async () => {
    const rooms = store();
    rooms.queueFailure({ kind: 'throw', error: writeFailure('commit') });
    await renderScreen(rooms);

    await typeName('Bad');
    await save();
    // Another name under the same ID could be refused as "Bereits gespeichert" although it was
    // never stored; "Neu laden" comes first.
    expect(screen.queryByText('Vorschläge')).toBeNull();

    await fireEvent.press(screen.getByRole('button', { name: 'Neu laden' }));

    expect(router.back).not.toHaveBeenCalled();
    expect(screen.queryByRole('header', { name: 'Speichern nicht bestätigt' })).toBeNull();
    expect(screen.getByText(NOT_SAVED)).toBeOnTheScreen();
    expect(screen.getByLabelText('Eigener Name').props.value).toBe('Bad');
    expect(screen.getByRole('button', { name: 'Küche' })).toBeOnTheScreen();

    await save();

    expect(rooms.createCalls[1]?.id).toBe(rooms.createCalls[0]?.id);
    expect(names(rooms)).toEqual(['Flur', 'Bad']);
  });

  it('says on "Neu laden" that the floor is deleted, and keeps the name (#760)', async () => {
    const rooms = store();
    await renderScreen(rooms);
    rooms.removeFloor(GROUND_ID);

    await fireEvent.press(screen.getByRole('button', { name: 'Bad' }));

    expect(screen.getByText(/Der Eintrag ist nicht mehr vorhanden/)).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Neu laden' }));

    expect(screen.getByRole('header', { name: 'Geschoss gelöscht' })).toBeOnTheScreen();
    expect(screen.getByLabelText('Eigener Name').props.value).toBe('Bad');
    expect(router.back).not.toHaveBeenCalled();
  });

  it('shows a failed read of "Neu laden" without a way to save, and reads again on "Erneut versuchen"', async () => {
    const rooms = store();
    rooms.queueFailure({ kind: 'throw', error: writeFailure('commit') });
    await renderScreen(rooms);

    await typeName('Bad');
    await save();
    rooms.queueReadFailure(new DatabaseError({ code: 'read-failed', entity: 'room' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Neu laden' }));

    expect(screen.getByRole('header', { name: 'Daten nicht geladen' })).toBeOnTheScreen();
    expect(screen.getByLabelText('Eigener Name').props.value).toBe('Bad');
    // What is stored is still open: no save until a read says so.
    expect(screen.queryByRole('button', { name: SAVE })).toBeNull();
    await submitFromKeyboard();
    expect(rooms.createCalls).toHaveLength(1);

    await fireEvent.press(screen.getByRole('button', { name: 'Erneut versuchen' }));

    // The read found nothing stored: the form is back with the input, and saving works again.
    expect(rooms.createCalls).toHaveLength(1);
    expect(router.back).not.toHaveBeenCalled();
    expect(screen.queryByRole('header', { name: 'Daten nicht geladen' })).toBeNull();
    expect(screen.getByText(NOT_SAVED)).toBeOnTheScreen();
    expect(screen.getByLabelText('Eigener Name').props.value).toBe('Bad');

    await save();

    expect(rooms.createCalls[1]?.id).toBe(rooms.createCalls[0]?.id);
    expect(names(rooms)).toEqual(['Flur', 'Bad']);
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('keeps input and Room ID when the user comes back and the floor would no longer read', async () => {
    const rooms = store();
    rooms.queueFailure({ kind: 'throw', error: writeFailure('statement') });
    await renderScreen(rooms);
    await typeName('Bad');
    await save();
    const findFloor = jest.spyOn(rooms.access.repositories.floor, 'findById');
    findFloor.mockImplementation(() => {
      throw new DatabaseError({ code: 'read-failed', entity: 'floor' });
    });

    // E.g. back from another tab: the form is not read again, so no error view replaces it.
    await refocus();

    expect(findFloor).not.toHaveBeenCalled();
    expect(screen.getByRole('header', { name: 'Nicht gespeichert' })).toBeOnTheScreen();
    expect(screen.getByLabelText('Eigener Name').props.value).toBe('Bad');

    await fireEvent.press(screen.getByRole('button', { name: 'Erneut versuchen' }));

    expect(rooms.createCalls.map((call) => call.id)).toEqual([
      rooms.createCalls[0]?.id,
      rooms.createCalls[0]?.id,
    ]);
    expect(names(rooms)).toEqual(['Flur', 'Bad']);
  });

  it('keeps the lock of an uncertain commit when the user comes back', async () => {
    const rooms = store();
    rooms.queueFailure({ kind: 'landThenFail', error: writeFailure('commit') });
    await renderScreen(rooms);
    await typeName('Bda');
    await save();

    await refocus();
    await typeName('Bad');
    await submitFromKeyboard();

    expect(screen.getByRole('header', { name: 'Speichern nicht bestätigt' })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: SAVE })).toBeNull();
    expect(rooms.createCalls).toHaveLength(1);
    expect(names(rooms)).toEqual(['Flur', 'Bda']);
  });

  it('says to wait while a restore blocks writes', async () => {
    const rooms = store();
    rooms.queueFailure({ kind: 'throw', error: new WritesBlockedError() });
    await renderScreen(rooms);

    await fireEvent.press(screen.getByRole('button', { name: 'Bad' }));

    expect(screen.getByText(/Warten, bis der Vorgang abgeschlossen ist/)).toBeOnTheScreen();
    // Nothing was written, so a suggestion is still a way to try again.
    expect(screen.getByRole('button', { name: 'Küche' })).toBeOnTheScreen();
  });

  it('names the fix for a full storage, and the save button stays the way to try again', async () => {
    const rooms = store();
    rooms.queueFailure({ kind: 'throw', error: writeFailure('statement', 'storage-full') });
    await renderScreen(rooms);

    await typeName('Bad');
    await save();

    expect(screen.getByText(/kein Speicher mehr frei/)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Speicher verwalten' })).toBeNull();

    await save();

    expect(names(rooms)).toEqual(['Flur', 'Bad']);
  });

  it('after a failed rollback asks for a restart and offers no way to save again', async () => {
    const rooms = store();
    rooms.queueFailure({
      kind: 'throw',
      error: new DatabaseError({ code: 'rollback-failed' }),
    });
    await renderScreen(rooms);

    await typeName('Bad');
    await save();

    expect(screen.getByRole('header', { name: 'Bitte Heimro neu starten' })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: SAVE })).toBeNull();
    expect(screen.queryByText('Vorschläge')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Küche' })).toBeNull();
    expect(screen.getByLabelText('Eigener Name').props.value).toBe('Bad');

    // The keyboard writes nothing on the connection that may still be inside the transaction.
    await submitFromKeyboard();

    expect(rooms.createCalls).toHaveLength(1);
    expect(names(rooms)).toEqual(['Flur']);
    expect(screen.getByRole('header', { name: 'Bitte Heimro neu starten' })).toBeOnTheScreen();
  });

  it('after a failed rollback on a tapped suggestion, nothing saves again', async () => {
    const rooms = store();
    rooms.queueFailure({
      kind: 'throw',
      error: new DatabaseError({ code: 'rollback-failed' }),
    });
    await renderScreen(rooms);

    await fireEvent.press(screen.getByRole('button', { name: 'Küche' }));

    expect(screen.queryByRole('button', { name: 'Bad' })).toBeNull();
    await submitFromKeyboard();

    expect(rooms.createCalls).toHaveLength(1);
    expect(names(rooms)).toEqual(['Flur']);
  });

  it('says that the floor is gone for an unknown floor ID, with the way back to Home', async () => {
    await renderScreen(store(), MISSING_ID);

    expect(screen.getByRole('header', { name: 'Geschoss nicht gefunden' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Zu Home' })).toBeOnTheScreen();
  });

  it('announces a name issue and a failed save to VoiceOver on iOS', async () => {
    const announce = jest
      .spyOn(AccessibilityInfo, 'announceForAccessibility')
      .mockImplementation(() => {});
    announce.mockClear();
    jest.replaceProperty(Platform, 'OS', 'ios');
    const rooms = store();
    rooms.queueFailure({ kind: 'throw', error: writeFailure('statement') });
    await renderScreen(rooms);

    await save();
    await typeName('Bad');
    await save();

    expect(announce.mock.calls).toEqual([
      ['Der Name fehlt. Einen Namen eingeben, zum Beispiel „Küche“.'],
      [
        'Nicht gespeichert. Beim Speichern hat das Gerät einen Fehler gemeldet. Es wurde nichts geändert. Erneut versuchen. Klappt es wieder nicht, kann ein Neustart von Heimro helfen. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann Heimro ganz schließen und wieder öffnen.',
      ],
    ]);
  });

  it('announces to VoiceOver that "Neu laden" found nothing saved', async () => {
    const announce = jest
      .spyOn(AccessibilityInfo, 'announceForAccessibility')
      .mockImplementation(() => {});
    jest.replaceProperty(Platform, 'OS', 'ios');
    const rooms = store();
    rooms.queueFailure({ kind: 'throw', error: writeFailure('commit') });
    await renderScreen(rooms);
    await typeName('Bad');
    await save();
    announce.mockClear();

    await fireEvent.press(screen.getByRole('button', { name: 'Neu laden' }));

    expect(announce.mock.calls).toEqual([[NOT_SAVED]]);
  });

  it('leaves the announcing to the live regions on Android', async () => {
    const announce = jest
      .spyOn(AccessibilityInfo, 'announceForAccessibility')
      .mockImplementation(() => {});
    announce.mockClear();
    jest.replaceProperty(Platform, 'OS', 'android');
    await renderScreen(store());

    await save();

    expect(announce).not.toHaveBeenCalled();
  });
});
