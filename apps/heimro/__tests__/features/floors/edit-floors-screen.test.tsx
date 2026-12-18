// "Geschosse bearbeiten", without a navigator: the writes go to an in-memory fake of the Floor
// repository, which checks a new order as home-core does (every floor exactly once), and the ways
// to other screens are checked as calls of `router.push`. Renaming and creating there, and the
// overview showing the new order, are tested with the real routes in
// __tests__/app/navigation.test.tsx.
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { DatabaseError } from '@nordbrise/home-core';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';
import { AccessibilityInfo, Platform } from 'react-native';

import { EditFloorsScreen } from '../../../features/floors/edit-floors-screen';
import { DataAccessProvider } from '../../../services/data-access/data-access-context';
import { WritesBlockedError } from '../../../services/data-access/guarded-repositories';
import { spyOnAlert } from '../../../test-support/alert-spy';
import { refocus } from '../../../test-support/fake-focus';
import { fakeFloorStore, type FakeFloorStore } from '../../../test-support/fake-floor-store';
import { fakeTrash, withTrash, type FakeTrash } from '../../../test-support/fake-trash';
import { syntheticFloor, syntheticProperty } from '../../../test-support/fake-read-access';

jest.mock('expo-router', () => ({
  router: { push: jest.fn(), dismissTo: jest.fn() },
  useFocusEffect: jest.requireActual<typeof import('../../../test-support/fake-focus')>(
    '../../../test-support/fake-focus',
  ).fakeUseFocusEffect,
}));

const HOUSE_ID = '01900000-0000-7000-8000-0000000000a1';
const GROUND_ID = '01900000-0000-7000-8000-0000000000b1';
const UPPER_ID = '01900000-0000-7000-8000-0000000000b2';
const BASEMENT_ID = '01900000-0000-7000-8000-0000000000b3';
const ATTIC_ID = '01900000-0000-7000-8000-0000000000b4';
const MISSING_ID = '01900000-0000-7000-8000-0000000000ff';

function store() {
  return fakeFloorStore({
    properties: [syntheticProperty(HOUSE_ID, 'Haus Muster')],
    floors: [
      syntheticFloor(GROUND_ID, HOUSE_ID, 'Erdgeschoss', 0),
      syntheticFloor(UPPER_ID, HOUSE_ID, 'Obergeschoss', 1),
      syntheticFloor(BASEMENT_ID, HOUSE_ID, 'Keller', 2),
    ],
  });
}

async function renderScreen(floors: FakeFloorStore, propertyId = HOUSE_ID) {
  await render(
    <DataAccessProvider value={floors.access}>
      <EditFloorsScreen propertyId={propertyId} />
    </DataAccessProvider>,
  );
}

/** The floor names as the screen shows them, top to bottom. */
function shownFloors() {
  return screen
    .getAllByRole('header')
    .map((header) => header.props.children)
    .filter((text) => ['Erdgeschoss', 'Obergeschoss', 'Keller', 'Dachgeschoss'].includes(text));
}

function storedFloors(floors: FakeFloorStore) {
  return floors.floors.map((floor) => floor.name);
}

async function moveUp(floor: string) {
  await fireEvent.press(screen.getByRole('button', { name: `${floor} nach oben verschieben` }));
}

async function moveDown(floor: string) {
  await fireEvent.press(screen.getByRole('button', { name: `${floor} nach unten verschieben` }));
}

function moveButtons() {
  return screen.queryAllByRole('button', { name: /verschieben$/ });
}

function writeFailure(step: 'statement' | 'commit', reason: 'error' | 'storage-full' = 'error') {
  return new DatabaseError({ code: 'write-failed', step, reason, entity: 'floor' });
}

describe('EditFloorsScreen', () => {
  beforeEach(() => {
    jest.mocked(router.push).mockClear();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('lists the floors in their stored order, each with buttons a screen reader can use', async () => {
    await renderScreen(store());

    expect(shownFloors()).toEqual(['Erdgeschoss', 'Obergeschoss', 'Keller']);
    expect(screen.getAllByText('Nach oben')).toHaveLength(3);
    expect(screen.getAllByText('Nach unten')).toHaveLength(3);
    expect(screen.getAllByText('Umbenennen')).toHaveLength(3);
    // The ends stay in place but say that they cannot be used.
    expect(
      screen.getByRole('button', { name: 'Erdgeschoss nach oben verschieben' }),
    ).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Keller nach unten verschieben' })).toBeDisabled();
    expect(
      screen.getByRole('button', { name: 'Erdgeschoss nach unten verschieben' }),
    ).toBeEnabled();
  });

  it('stores the new order in one call per move, and a new screen reads it again (acceptance 2)', async () => {
    const floors = store();
    await renderScreen(floors);

    await moveUp('Keller');
    await moveUp('Keller');

    expect(floors.reorderCalls).toEqual([
      { propertyId: HOUSE_ID, floorIds: [GROUND_ID, BASEMENT_ID, UPPER_ID] },
      { propertyId: HOUSE_ID, floorIds: [BASEMENT_ID, GROUND_ID, UPPER_ID] },
    ]);
    expect(shownFloors()).toEqual(['Keller', 'Erdgeschoss', 'Obergeschoss']);
    expect(floors.floors.map((floor) => floor.sortOrder)).toEqual([0, 1, 2]);
    expect(screen.getByText('Keller steht jetzt an Stelle 1 von 3.')).toBeOnTheScreen();

    // As after a restart: a fresh screen reads the order from the store.
    await renderScreen(floors);
    expect(shownFloors()).toEqual(['Keller', 'Erdgeschoss', 'Obergeschoss']);
  });

  it('moves a floor down', async () => {
    const floors = store();
    await renderScreen(floors);

    await moveDown('Erdgeschoss');

    expect(storedFloors(floors)).toEqual(['Obergeschoss', 'Erdgeschoss', 'Keller']);
    expect(screen.getByText('Erdgeschoss steht jetzt an Stelle 2 von 3.')).toBeOnTheScreen();
  });

  it('does nothing on a disabled button at the end of the list', async () => {
    const floors = store();
    await renderScreen(floors);

    await moveUp('Erdgeschoss');

    expect(floors.reorderCalls).toEqual([]);
  });

  it('leads to renaming a floor and to creating one for this property', async () => {
    await renderScreen(store());

    await fireEvent.press(screen.getByRole('button', { name: 'Obergeschoss umbenennen' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Geschoss anlegen' }));

    expect(jest.mocked(router.push).mock.calls).toEqual([
      [{ pathname: '/floor/rename', params: { floorId: UPPER_ID } }],
      [{ pathname: '/floor/new', params: { propertyId: HOUSE_ID } }],
    ]);
  });

  it('reads the floors again when the user comes back, so a new floor shows', async () => {
    const floors = store();
    await renderScreen(floors);

    floors.addFloor(syntheticFloor(ATTIC_ID, HOUSE_ID, 'Dachgeschoss', 3));
    await refocus();

    expect(shownFloors()).toEqual(['Erdgeschoss', 'Obergeschoss', 'Keller', 'Dachgeschoss']);
  });

  it('drops the announced place when it reads again, as a new floor may have changed it', async () => {
    const floors = store();
    await renderScreen(floors);
    await moveDown('Erdgeschoss');
    expect(screen.getByText('Erdgeschoss steht jetzt an Stelle 2 von 3.')).toBeOnTheScreen();

    floors.addFloor(syntheticFloor(ATTIC_ID, HOUSE_ID, 'Dachgeschoss', 3));
    await refocus();

    expect(shownFloors()).toEqual(['Obergeschoss', 'Erdgeschoss', 'Keller', 'Dachgeschoss']);
    expect(screen.queryByText(/steht jetzt an Stelle/)).toBeNull();
  });

  it('offers to create the first floor when there is none', async () => {
    await renderScreen(fakeFloorStore({ properties: [syntheticProperty(HOUSE_ID, 'Haus')] }));

    expect(
      screen.getByText('Noch keine Geschosse. Mit „Geschoss anlegen“ das erste anlegen.'),
    ).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Geschoss anlegen' })).toBeOnTheScreen();
  });

  it('stores the same order again on "Erneut versuchen" after a failed write', async () => {
    const floors = store();
    floors.queueFailure({ kind: 'throw', error: writeFailure('statement') });
    await renderScreen(floors);

    await moveUp('Keller');

    expect(screen.getByRole('header', { name: 'Nicht gespeichert' })).toBeOnTheScreen();
    expect(shownFloors()).toEqual(['Erdgeschoss', 'Obergeschoss', 'Keller']);
    expect(screen.queryByText(/steht jetzt an Stelle/)).toBeNull();

    await fireEvent.press(screen.getByRole('button', { name: 'Erneut versuchen' }));

    expect(floors.reorderCalls.map((call) => call.floorIds)).toEqual([
      [GROUND_ID, BASEMENT_ID, UPPER_ID],
      [GROUND_ID, BASEMENT_ID, UPPER_ID],
    ]);
    expect(shownFloors()).toEqual(['Erdgeschoss', 'Keller', 'Obergeschoss']);
    expect(screen.queryByRole('header', { name: 'Nicht gespeichert' })).toBeNull();
  });

  it('after an uncertain commit moves nothing until "Neu laden" shows what is stored', async () => {
    const floors = store();
    floors.queueFailure({ kind: 'landThenFail', error: writeFailure('commit') });
    await renderScreen(floors);

    await moveUp('Keller');

    expect(screen.getByRole('header', { name: 'Speichern nicht bestätigt' })).toBeOnTheScreen();
    expect(moveButtons()).toEqual([]);
    expect(screen.queryByRole('button', { name: /umbenennen$/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Geschoss anlegen' })).toBeNull();

    await fireEvent.press(screen.getByRole('button', { name: 'Neu laden' }));

    // The move had landed: the list shows it, and moving works again.
    expect(shownFloors()).toEqual(['Erdgeschoss', 'Keller', 'Obergeschoss']);
    expect(screen.queryByRole('header', { name: 'Speichern nicht bestätigt' })).toBeNull();
    await moveUp('Keller');
    expect(storedFloors(floors)).toEqual(['Keller', 'Erdgeschoss', 'Obergeschoss']);
  });

  it('writes nothing on a second tap that comes before the buttons are hidden', async () => {
    const floors = store();
    floors.queueFailure({ kind: 'landThenFail', error: writeFailure('commit') });
    await renderScreen(floors);
    const button = screen.getByRole('button', { name: 'Keller nach oben verschieben' });
    // A click as a screen reader's activation sends it; both before React renders again.
    const click = { nativeEvent: {}, isDefaultPrevented: () => false, stopPropagation() {} };

    await act(() => {
      button.props.onClick(click);
      button.props.onClick(click);
    });

    expect(floors.reorderCalls).toHaveLength(1);
    expect(screen.getByRole('header', { name: 'Speichern nicht bestätigt' })).toBeOnTheScreen();
  });

  it('keeps the lock while "Neu laden" cannot read, and lifts it with the next read that works', async () => {
    const floors = store();
    floors.queueFailure({ kind: 'throw', error: writeFailure('commit') });
    await renderScreen(floors);
    await moveUp('Keller');

    floors.queueReadFailure(new DatabaseError({ code: 'read-failed', entity: 'floor' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Neu laden' }));

    expect(screen.getByRole('header', { name: 'Daten nicht geladen' })).toBeOnTheScreen();
    expect(moveButtons()).toEqual([]);

    await fireEvent.press(screen.getByRole('button', { name: 'Erneut versuchen' }));

    expect(shownFloors()).toEqual(['Erdgeschoss', 'Obergeschoss', 'Keller']);
    expect(moveButtons()).toHaveLength(6);
    expect(floors.reorderCalls).toHaveLength(1);
  });

  it('reads again when the list was stale, and the new floor is part of the next move', async () => {
    const floors = store();
    await renderScreen(floors);
    floors.addFloor(syntheticFloor(ATTIC_ID, HOUSE_ID, 'Dachgeschoss', 3));

    await moveUp('Keller');

    expect(screen.getByText(/Die Liste hat sich inzwischen geändert/)).toBeOnTheScreen();
    expect(storedFloors(floors)).toEqual(['Erdgeschoss', 'Obergeschoss', 'Keller', 'Dachgeschoss']);

    await fireEvent.press(screen.getByRole('button', { name: 'Neu laden' }));
    await moveUp('Dachgeschoss');

    expect(storedFloors(floors)).toEqual(['Erdgeschoss', 'Obergeschoss', 'Dachgeschoss', 'Keller']);
  });

  it('after a failed rollback offers no way to write, also after coming back', async () => {
    const floors = store();
    floors.queueFailure({ kind: 'throw', error: new DatabaseError({ code: 'rollback-failed' }) });
    await renderScreen(floors);

    await moveUp('Keller');
    await refocus();

    expect(screen.getByRole('header', { name: 'Bitte Heimro neu starten' })).toBeOnTheScreen();
    expect(moveButtons()).toEqual([]);
    expect(screen.queryByRole('button', { name: /umbenennen$/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Geschoss anlegen' })).toBeNull();
    expect(floors.reorderCalls).toHaveLength(1);
  });

  it('names the fix for a full storage and keeps the moves', async () => {
    const floors = store();
    floors.queueFailure({ kind: 'throw', error: writeFailure('statement', 'storage-full') });
    await renderScreen(floors);

    await moveUp('Keller');

    expect(screen.getByText(/kein Speicher mehr frei/)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Speicher verwalten' })).toBeNull();

    await moveUp('Keller');

    expect(storedFloors(floors)).toEqual(['Erdgeschoss', 'Keller', 'Obergeschoss']);
    expect(screen.queryByText(/kein Speicher mehr frei/)).toBeNull();
  });

  it('says to wait while a restore blocks writes, and the same move works afterwards', async () => {
    const floors = store();
    floors.queueFailure({ kind: 'throw', error: new WritesBlockedError() });
    await renderScreen(floors);

    await moveUp('Keller');

    expect(screen.getByText(/Warten, bis der Vorgang abgeschlossen ist/)).toBeOnTheScreen();
    await moveUp('Keller');
    expect(storedFloors(floors)).toEqual(['Erdgeschoss', 'Keller', 'Obergeschoss']);
  });

  it('shows a failed first read with "Erneut versuchen", which reads again', async () => {
    const floors = store();
    floors.queueReadFailure(new DatabaseError({ code: 'read-failed', entity: 'floor' }));
    await renderScreen(floors);

    expect(screen.getByRole('header', { name: 'Daten nicht geladen' })).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Erneut versuchen' }));

    expect(shownFloors()).toEqual(['Erdgeschoss', 'Obergeschoss', 'Keller']);
  });

  it('offers no retry for a read that reading again cannot fix', async () => {
    const floors = store();
    floors.queueReadFailure(
      new DatabaseError({
        code: 'unknown-enum-value',
        table: 'floor',
        id: GROUND_ID,
        column: 'name',
      }),
    );
    await renderScreen(floors);

    expect(screen.getByRole('header', { name: 'Eintrag nicht lesbar' })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Erneut versuchen' })).toBeNull();
  });

  it('says that the home is gone for an unknown property ID', async () => {
    await renderScreen(store(), MISSING_ID);

    expect(screen.getByRole('header', { name: 'Zuhause nicht gefunden' })).toBeOnTheScreen();
  });

  it('announces each move to VoiceOver on iOS', async () => {
    const announce = jest
      .spyOn(AccessibilityInfo, 'announceForAccessibility')
      .mockImplementation(() => {});
    announce.mockClear();
    jest.replaceProperty(Platform, 'OS', 'ios');
    await renderScreen(store());

    await moveDown('Erdgeschoss');
    await moveDown('Erdgeschoss');

    expect(announce.mock.calls).toEqual([
      ['Erdgeschoss steht jetzt an Stelle 2 von 3.'],
      ['Erdgeschoss steht jetzt an Stelle 3 von 3.'],
    ]);
  });

  it('leaves the announcing to the live region on Android', async () => {
    const announce = jest
      .spyOn(AccessibilityInfo, 'announceForAccessibility')
      .mockImplementation(() => {});
    announce.mockClear();
    jest.replaceProperty(Platform, 'OS', 'android');
    await renderScreen(store());

    await moveDown('Erdgeschoss');

    expect(announce).not.toHaveBeenCalled();
    expect(screen.getByText('Erdgeschoss steht jetzt an Stelle 2 von 3.').props).toHaveProperty(
      'accessibilityLiveRegion',
      'polite',
    );
  });
});

describe('EditFloorsScreen: "Löschen" (#37)', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  async function renderWithTrash(floors: FakeFloorStore, trash: FakeTrash) {
    await render(
      <DataAccessProvider value={withTrash(floors.access, trash)}>
        <EditFloorsScreen propertyId={HOUSE_ID} />
      </DataAccessProvider>,
    );
  }

  it('names what goes along, and after "Löschen" moves the floor and lists the rest', async () => {
    const floors = store();
    const trash = fakeTrash({ room: 3, wall: 8, photo: 1 }, ({ id }) => floors.removeFloor(id));
    const alert = spyOnAlert();
    await renderWithTrash(floors, trash);

    await fireEvent.press(screen.getByRole('button', { name: 'Obergeschoss löschen' }));

    expect(alert.last().title).toBe('„Obergeschoss“ löschen?');
    expect(alert.last().message).toContain('in den Papierkorb: 3 Räume, 8 Wände, 1 Foto.');
    await alert.press('Löschen');

    expect(trash.moved).toEqual([{ entity: 'floor', id: UPPER_ID }]);
    expect(shownFloors()).toEqual(['Erdgeschoss', 'Keller']);
  });

  it('writes nothing after "Abbrechen"', async () => {
    const trash = fakeTrash({});
    const alert = spyOnAlert();
    await renderWithTrash(store(), trash);

    await fireEvent.press(screen.getByRole('button', { name: 'Keller löschen' }));
    expect(alert.last().message).toBe(
      'Das Geschoss kommt in den Papierkorb. Von dort lässt es sich wiederherstellen.',
    );
    await alert.press('Abbrechen');

    expect(trash.moved).toEqual([]);
    expect(shownFloors()).toEqual(['Erdgeschoss', 'Obergeschoss', 'Keller']);
  });

  it('keeps every floor after a failed delete and deletes on "Erneut versuchen"', async () => {
    const floors = store();
    const trash = fakeTrash({ room: 1 }, ({ id }) => floors.removeFloor(id));
    trash.queueMoveFailure(new WritesBlockedError());
    const alert = spyOnAlert();
    await renderWithTrash(floors, trash);

    await fireEvent.press(screen.getByRole('button', { name: 'Keller löschen' }));
    await alert.press('Löschen');

    expect(alert.last().title).toBe('Nicht gelöscht');
    expect(shownFloors()).toEqual(['Erdgeschoss', 'Obergeschoss', 'Keller']);
    await alert.press('Erneut versuchen');
    await alert.press('Löschen');

    expect(trash.moved).toEqual([{ entity: 'floor', id: BASEMENT_ID }]);
    expect(shownFloors()).toEqual(['Erdgeschoss', 'Obergeschoss']);
  });

  it('shows no delete button while a failed save leaves what is stored open', async () => {
    const floors = store();
    floors.queueFailure({ kind: 'throw', error: writeFailure('commit') });
    await renderWithTrash(floors, fakeTrash({}));

    expect(screen.getByRole('button', { name: 'Keller löschen' })).toBeOnTheScreen();
    await moveDown('Erdgeschoss');

    expect(screen.queryByRole('button', { name: 'Keller löschen' })).toBeNull();
  });
});
