// "Geschoss anlegen" for a property, without a navigator: the writes go to an in-memory fake of
// the Floor repository, and leaving the screen is checked as the call of `router.back`. The form
// itself is the rooms' (`room-name-form.tsx`), tested in depth in create-room-screen.test.tsx;
// here the floor's wiring: the suggestions it lacks, the new floor at the end, the same ID on
// every try, its texts, and the locks of an open or broken save. The way back to the overview,
// which then shows the new floor, is tested with the real routes in
// __tests__/app/navigation.test.tsx.
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { DatabaseError } from '@nordbrise/home-core';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';

import { CreateFloorScreen } from '../../../features/floors/create-floor-screen';
import { DataAccessProvider } from '../../../services/data-access/data-access-context';
import { refocus } from '../../../test-support/fake-focus';
import { fakeFloorStore, type FakeFloorStore } from '../../../test-support/fake-floor-store';
import { syntheticFloor, syntheticProperty } from '../../../test-support/fake-read-access';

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
const UPPER_ID = '01900000-0000-7000-8000-0000000000b2';
const MISSING_ID = '01900000-0000-7000-8000-0000000000ff';
const SAVE = 'Geschoss anlegen';
const SUGGESTIONS = ['Keller', 'Erdgeschoss', 'Obergeschoss', 'Dachgeschoss'];

function store() {
  return fakeFloorStore({
    properties: [syntheticProperty(HOUSE_ID, 'Haus Muster')],
    floors: [
      syntheticFloor(GROUND_ID, HOUSE_ID, 'Erdgeschoss', 0),
      syntheticFloor(UPPER_ID, HOUSE_ID, 'Obergeschoss', 1),
    ],
  });
}

async function renderScreen(floors: FakeFloorStore, propertyId = HOUSE_ID) {
  await render(
    <DataAccessProvider value={floors.access}>
      <CreateFloorScreen propertyId={propertyId} />
    </DataAccessProvider>,
  );
}

async function typeName(name: string) {
  await fireEvent.changeText(screen.getByLabelText('Name'), name);
}

async function save() {
  await fireEvent.press(screen.getByRole('button', { name: SAVE }));
}

/** The suggested floor names on the screen, in their order. */
function shownSuggestions() {
  return screen
    .queryAllByText(new RegExp(`^(${SUGGESTIONS.join('|')})$`))
    .map((text) => text.props.children);
}

function names(floors: FakeFloorStore) {
  return floors.floors.map((floor) => floor.name);
}

function commitFailure() {
  return new DatabaseError({
    code: 'write-failed',
    step: 'commit',
    reason: 'error',
    entity: 'floor',
  });
}

describe('CreateFloorScreen', () => {
  beforeEach(() => {
    jest.mocked(router.back).mockClear();
  });

  it('names the property, says the floor goes to the end, and offers the floors it lacks', async () => {
    await renderScreen(store());

    expect(
      screen.getByText(
        'Neues Geschoss in Haus Muster. Einen Vorschlag antippen, um das Geschoss gleich anzulegen, oder einen eigenen Namen eingeben. Es kommt ans Ende; die Reihenfolge lässt sich unter „Geschosse bearbeiten“ ändern.',
      ),
    ).toBeOnTheScreen();
    expect(screen.getByText('Vorschläge')).toBeOnTheScreen();
    // "Erdgeschoss" and "Obergeschoss" exist already; the rest keeps its order.
    expect(shownSuggestions()).toEqual(['Keller', 'Dachgeschoss']);
    expect(screen.getAllByHintText('Legt das Geschoss mit diesem Namen an.')).toHaveLength(2);
    expect(screen.getByLabelText('Name').props.value).toBe('');
  });

  it('offers all four suggestions to a home without floors', async () => {
    await renderScreen(
      fakeFloorStore({ properties: [syntheticProperty(HOUSE_ID, 'Haus Muster')] }),
    );

    expect(shownSuggestions()).toEqual(SUGGESTIONS);
  });

  it('leaves out a suggestion the home has in other case', async () => {
    await renderScreen(
      fakeFloorStore({
        properties: [syntheticProperty(HOUSE_ID, 'Haus Muster')],
        floors: [syntheticFloor(GROUND_ID, HOUSE_ID, 'KELLER', 0)],
      }),
    );

    expect(shownSuggestions()).toEqual(['Erdgeschoss', 'Obergeschoss', 'Dachgeschoss']);
  });

  it('shows no suggestions and no word of them once the home has every suggested floor', async () => {
    await renderScreen(
      fakeFloorStore({
        properties: [syntheticProperty(HOUSE_ID, 'Haus Muster')],
        floors: SUGGESTIONS.map((name, index) =>
          syntheticFloor(`01900000-0000-7000-8000-0000000000c${index}`, HOUSE_ID, name, index),
        ),
      }),
    );

    expect(
      screen.getByText(
        'Neues Geschoss in Haus Muster. Es kommt ans Ende; die Reihenfolge lässt sich unter „Geschosse bearbeiten“ ändern.',
      ),
    ).toBeOnTheScreen();
    expect(screen.queryByText('Vorschläge')).toBeNull();
  });

  it('offers every suggestion when the floors cannot be read, and saving still works', async () => {
    const floors = store();
    floors.queueReadFailure(new DatabaseError({ code: 'read-failed', entity: 'floor' }));
    await renderScreen(floors);

    expect(shownSuggestions()).toEqual(SUGGESTIONS);

    await fireEvent.press(screen.getByRole('button', { name: 'Keller' }));

    expect(names(floors)).toEqual(['Erdgeschoss', 'Obergeschoss', 'Keller']);
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('creates the floor with one tap on a suggestion, at the end, and goes back', async () => {
    const floors = store();
    await renderScreen(floors);

    await fireEvent.press(screen.getByRole('button', { name: 'Dachgeschoss' }));

    expect(floors.createCalls).toEqual([
      { id: floors.createCalls[0]?.id, input: { propertyId: HOUSE_ID, name: 'Dachgeschoss' } },
    ]);
    expect(floors.floors.map((floor) => [floor.name, floor.sortOrder])).toEqual([
      ['Erdgeschoss', 0],
      ['Obergeschoss', 1],
      ['Dachgeschoss', 2],
    ]);
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('hides the suggestions while saving is locked, and shows them again once "Neu laden" finds nothing', async () => {
    const floors = store();
    floors.queueFailure({ kind: 'throw', error: commitFailure() });
    await renderScreen(floors);

    await fireEvent.press(screen.getByRole('button', { name: 'Keller' }));
    expect(screen.getByRole('header', { name: 'Speichern nicht bestätigt' })).toBeOnTheScreen();
    expect(screen.queryByText('Vorschläge')).toBeNull();
    expect(screen.getByLabelText('Name').props.value).toBe('Keller');

    await fireEvent.press(screen.getByRole('button', { name: 'Neu laden' }));
    expect(shownSuggestions()).toEqual(['Keller', 'Dachgeschoss']);
    await fireEvent.press(screen.getByRole('button', { name: 'Keller' }));

    expect(floors.createCalls.map((call) => call.id)).toEqual([
      floors.createCalls[0]?.id,
      floors.createCalls[0]?.id,
    ]);
    expect(names(floors)).toEqual(['Erdgeschoss', 'Obergeschoss', 'Keller']);
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('after a failed rollback on a tapped suggestion offers no suggestion again', async () => {
    const floors = store();
    floors.queueFailure({ kind: 'throw', error: new DatabaseError({ code: 'rollback-failed' }) });
    await renderScreen(floors);

    await fireEvent.press(screen.getByRole('button', { name: 'Keller' }));
    await refocus();

    expect(screen.getByRole('header', { name: 'Bitte Heimro neu starten' })).toBeOnTheScreen();
    expect(screen.queryByText('Vorschläge')).toBeNull();
    expect(floors.createCalls).toHaveLength(1);
  });

  it('creates the floor at the end of the property and goes back (acceptance 1)', async () => {
    const floors = store();
    await renderScreen(floors);

    await typeName(' Keller ');
    await save();

    expect(floors.createCalls).toEqual([
      { id: floors.createCalls[0]?.id, input: { propertyId: HOUSE_ID, name: ' Keller ' } },
    ]);
    expect(floors.floors.map((floor) => [floor.name, floor.sortOrder])).toEqual([
      ['Erdgeschoss', 0],
      ['Obergeschoss', 1],
      ['Keller', 2],
    ]);
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('marks a missing name next to the field with a floor as example, and saves nothing (acceptance 3)', async () => {
    const floors = store();
    await renderScreen(floors);

    await save();

    const issue = 'Der Name fehlt. Einen Namen eingeben, zum Beispiel „Erdgeschoss“.';
    expect(screen.getByText(issue)).toBeOnTheScreen();
    expect(screen.getByLabelText('Name').props.accessibilityHint).toBe(issue);
    expect(names(floors)).toEqual(['Erdgeschoss', 'Obergeschoss']);
    expect(router.back).not.toHaveBeenCalled();
  });

  it('names the lengths of a too long name next to the field and keeps the input (acceptance 3)', async () => {
    const floors = store();
    await renderScreen(floors);

    await typeName('K'.repeat(121));
    await save();

    expect(
      screen.getByText(
        'Der Name ist 121 Zeichen lang, erlaubt sind höchstens 120. Den Namen kürzen.',
      ),
    ).toBeOnTheScreen();
    expect(screen.getByLabelText('Name').props.value).toBe('K'.repeat(121));
    expect(names(floors)).toEqual(['Erdgeschoss', 'Obergeschoss']);
  });

  it('saves again under the same ID after a failed write, so no floor is created twice', async () => {
    const floors = store();
    floors.queueFailure({
      kind: 'throw',
      error: new DatabaseError({
        code: 'write-failed',
        step: 'statement',
        reason: 'error',
        entity: 'floor',
      }),
    });
    await renderScreen(floors);

    await typeName('Keller');
    await save();
    expect(screen.getByRole('header', { name: 'Nicht gespeichert' })).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Erneut versuchen' }));

    const [first, second] = floors.createCalls;
    expect(second?.id).toBe(first?.id);
    expect(names(floors)).toEqual(['Erdgeschoss', 'Obergeschoss', 'Keller']);
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('after an uncertain commit saves nothing until "Neu laden" finds the floor, then renames it', async () => {
    const floors = store();
    floors.queueFailure({ kind: 'landThenFail', error: commitFailure() });
    await renderScreen(floors);

    await typeName('Kelelr');
    await save();
    expect(screen.getByRole('header', { name: 'Speichern nicht bestätigt' })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: SAVE })).toBeNull();

    await typeName('Keller');
    await fireEvent(screen.getByLabelText('Name'), 'submitEditing');
    expect(floors.createCalls).toHaveLength(1);

    await fireEvent.press(screen.getByRole('button', { name: 'Neu laden' }));

    // It landed under the old name: the form says so, and the button renames it (#760).
    expect(screen.getByText(/angelegt ist „Kelelr“/)).toBeOnTheScreen();
    expect(router.back).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('button', { name: 'Umbenennen' }));

    expect(names(floors)).toEqual(['Erdgeschoss', 'Obergeschoss', 'Keller']);
    expect(floors.createCalls).toHaveLength(1);
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('keeps the lock when "Neu laden" cannot read, and saves under the same ID once a read finds nothing', async () => {
    const floors = store();
    floors.queueFailure({ kind: 'throw', error: commitFailure() });
    await renderScreen(floors);
    await typeName('Keller');
    await save();

    floors.queueReadFailure(new DatabaseError({ code: 'read-failed', entity: 'floor' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Neu laden' }));
    expect(screen.getByRole('header', { name: 'Daten nicht geladen' })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: SAVE })).toBeNull();

    await fireEvent.press(screen.getByRole('button', { name: 'Erneut versuchen' }));
    expect(screen.getByLabelText('Name').props.value).toBe('Keller');
    await save();

    expect(floors.createCalls.map((call) => call.id)).toEqual([
      floors.createCalls[0]?.id,
      floors.createCalls[0]?.id,
    ]);
    expect(names(floors)).toEqual(['Erdgeschoss', 'Obergeschoss', 'Keller']);
  });

  it('says on "Neu laden" that the home is deleted, and keeps the name (#760)', async () => {
    const floors = store();
    await renderScreen(floors);
    floors.removeProperty(HOUSE_ID);

    await typeName('Keller');
    await save();
    await fireEvent.press(screen.getByRole('button', { name: 'Neu laden' }));

    expect(screen.getByRole('header', { name: 'Zuhause gelöscht' })).toBeOnTheScreen();
    expect(screen.getByLabelText('Name').props.value).toBe('Keller');
    expect(router.back).not.toHaveBeenCalled();
  });

  it('after a failed rollback offers no way to save again, also not from the keyboard', async () => {
    const floors = store();
    floors.queueFailure({ kind: 'throw', error: new DatabaseError({ code: 'rollback-failed' }) });
    await renderScreen(floors);

    await typeName('Keller');
    await save();
    await refocus();
    await fireEvent(screen.getByLabelText('Name'), 'submitEditing');

    expect(screen.getByRole('header', { name: 'Bitte Heimro neu starten' })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: SAVE })).toBeNull();
    expect(screen.getByLabelText('Name').props.value).toBe('Keller');
    expect(floors.createCalls).toHaveLength(1);
  });

  it('says that the home is gone for an unknown property ID, with the way back to Home', async () => {
    await renderScreen(store(), MISSING_ID);

    expect(screen.getByRole('header', { name: 'Zuhause nicht gefunden' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Zu Home' })).toBeOnTheScreen();
  });
});
