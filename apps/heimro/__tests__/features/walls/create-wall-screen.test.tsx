// "Wand anlegen" for a room, without a navigator: the writes go to an in-memory fake of the Wall
// repository, and leaving the screen is checked as the call of `router.back`. The form itself is
// the rooms' (`room-name-form.tsx`), tested in depth in create-room-screen.test.tsx; here the
// wall's wiring: the suggestions it lacks, a free name, equal names as the repository allows them,
// the same ID on every try, its texts, and the locks of an open or broken save. The way back to
// the room detail, which then shows the new wall, is tested with the real routes in
// __tests__/app/navigation.test.tsx.
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { DatabaseError } from '@nordbrise/home-core';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';

import { CreateWallScreen } from '../../../features/walls/create-wall-screen';
import { DataAccessProvider } from '../../../services/data-access/data-access-context';
import { refocus } from '../../../test-support/fake-focus';
import { syntheticRoom, syntheticWall } from '../../../test-support/fake-read-access';
import { fakeWallStore, type FakeWallStore } from '../../../test-support/fake-wall-store';

jest.mock('expo-router', () => ({
  router: { back: jest.fn(), dismissTo: jest.fn() },
  useFocusEffect: jest.requireActual<typeof import('../../../test-support/fake-focus')>(
    '../../../test-support/fake-focus',
  ).fakeUseFocusEffect,
  // Nothing to hold back without a navigator; leaving-forms.test.tsx tests the question with one.
  usePreventRemove: () => () => undefined,
}));

const KITCHEN_ID = '01900000-0000-7000-8000-000000000001';
const NORTH_WALL_ID = '01900000-0000-7000-8000-000000000002';
const MISSING_ID = '01900000-0000-7000-8000-0000000000ff';
const SAVE = 'Wand anlegen';
const SUGGESTIONS = ['Nordwand', 'Ostwand', 'Südwand', 'Westwand'];

function store(walls = [syntheticWall(NORTH_WALL_ID, KITCHEN_ID, 'Nordwand')]) {
  return fakeWallStore({ rooms: [syntheticRoom(KITCHEN_ID, 'Küche')], walls });
}

async function renderScreen(walls: FakeWallStore, roomId = KITCHEN_ID) {
  await render(
    <DataAccessProvider value={walls.access}>
      <CreateWallScreen roomId={roomId} />
    </DataAccessProvider>,
  );
}

async function typeName(name: string) {
  await fireEvent.changeText(screen.getByLabelText('Name'), name);
}

async function save() {
  await fireEvent.press(screen.getByRole('button', { name: SAVE }));
}

/** The suggested wall names on the screen, in their order. */
function shownSuggestions() {
  return screen
    .queryAllByText(new RegExp(`^(${SUGGESTIONS.join('|')})$`))
    .map((text) => text.props.children);
}

function names(walls: FakeWallStore) {
  return walls.walls.map((wall) => wall.name);
}

function commitFailure() {
  return new DatabaseError({
    code: 'write-failed',
    step: 'commit',
    reason: 'error',
    entity: 'wall',
  });
}

describe('CreateWallScreen', () => {
  beforeEach(() => {
    jest.mocked(router.back).mockClear();
  });

  it('names the room and offers the walls it lacks', async () => {
    await renderScreen(store());

    expect(
      screen.getByText(
        'Neue Wand in Küche. Einen Vorschlag antippen, um die Wand gleich anzulegen, oder einen eigenen Namen eingeben, zum Beispiel „Wand mit Tür“.',
      ),
    ).toBeOnTheScreen();
    // "Nordwand" exists already; the rest keeps its order.
    expect(shownSuggestions()).toEqual(['Ostwand', 'Südwand', 'Westwand']);
    expect(screen.getAllByHintText('Legt die Wand mit diesem Namen an.')).toHaveLength(3);
    expect(screen.getByLabelText('Name').props.value).toBe('');
  });

  it('offers all four suggestions to a room without walls', async () => {
    await renderScreen(store([]));

    expect(shownSuggestions()).toEqual(SUGGESTIONS);
  });

  it('shows no suggestions once the room has every suggested wall', async () => {
    await renderScreen(
      store(
        SUGGESTIONS.map((name, index) =>
          syntheticWall(`01900000-0000-7000-8000-0000000000d${index}`, KITCHEN_ID, name),
        ),
      ),
    );

    expect(
      screen.getByText('Neue Wand in Küche. Einen Namen eingeben, zum Beispiel „Wand mit Tür“.'),
    ).toBeOnTheScreen();
    expect(screen.queryByText('Vorschläge')).toBeNull();
  });

  it('offers every suggestion when the walls cannot be read, and saving still works', async () => {
    const walls = store();
    walls.queueReadFailure(new DatabaseError({ code: 'read-failed', entity: 'wall' }));
    await renderScreen(walls);

    expect(shownSuggestions()).toEqual(SUGGESTIONS);

    await fireEvent.press(screen.getByRole('button', { name: 'Ostwand' }));

    expect(names(walls)).toEqual(['Nordwand', 'Ostwand']);
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('creates the wall with one tap on a suggestion and goes back', async () => {
    const walls = store([]);
    await renderScreen(walls);

    await fireEvent.press(screen.getByRole('button', { name: 'Nordwand' }));

    expect(walls.createCalls).toEqual([
      { id: walls.createCalls[0]?.id, input: { roomId: KITCHEN_ID, name: 'Nordwand' } },
    ]);
    expect(names(walls)).toEqual(['Nordwand']);
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('creates a wall with a free name and goes back', async () => {
    const walls = store();
    await renderScreen(walls);

    await typeName(' Wand mit Tür ');
    await save();

    expect(walls.createCalls).toEqual([
      { id: walls.createCalls[0]?.id, input: { roomId: KITCHEN_ID, name: ' Wand mit Tür ' } },
    ]);
    expect(names(walls)).toEqual(['Nordwand', 'Wand mit Tür']);
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('saves a name the room has already, as the repository allows it (acceptance 2)', async () => {
    const walls = store();
    await renderScreen(walls);

    await typeName('Nordwand');
    await save();

    expect(names(walls)).toEqual(['Nordwand', 'Nordwand']);
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('marks a missing name next to the field with a wall as example, and saves nothing', async () => {
    const walls = store();
    await renderScreen(walls);

    await save();

    const issue = 'Der Name fehlt. Einen Namen eingeben, zum Beispiel „Nordwand“.';
    expect(screen.getByText(issue)).toBeOnTheScreen();
    expect(screen.getByLabelText('Name').props.accessibilityHint).toBe(issue);
    expect(names(walls)).toEqual(['Nordwand']);
    expect(router.back).not.toHaveBeenCalled();
  });

  it('saves again under the same ID after a failed write, so no wall is created twice', async () => {
    const walls = store();
    walls.queueFailure({
      kind: 'throw',
      error: new DatabaseError({
        code: 'write-failed',
        step: 'statement',
        reason: 'error',
        entity: 'wall',
      }),
    });
    await renderScreen(walls);

    await typeName('Ostwand');
    await save();
    expect(screen.getByRole('header', { name: 'Nicht gespeichert' })).toBeOnTheScreen();
    expect(screen.getByLabelText('Name').props.value).toBe('Ostwand');

    await fireEvent.press(screen.getByRole('button', { name: 'Erneut versuchen' }));

    const [first, second] = walls.createCalls;
    expect(second?.id).toBe(first?.id);
    expect(names(walls)).toEqual(['Nordwand', 'Ostwand']);
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('after an uncertain commit saves nothing until "Neu laden" finds the wall, then renames it', async () => {
    const walls = store();
    walls.queueFailure({ kind: 'landThenFail', error: commitFailure() });
    await renderScreen(walls);

    await typeName('Ostwnad');
    await save();
    expect(screen.getByRole('header', { name: 'Speichern nicht bestätigt' })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: SAVE })).toBeNull();
    expect(screen.queryByText('Vorschläge')).toBeNull();

    await typeName('Ostwand');
    await fireEvent(screen.getByLabelText('Name'), 'submitEditing');
    expect(walls.createCalls).toHaveLength(1);

    await fireEvent.press(screen.getByRole('button', { name: 'Neu laden' }));

    // It landed under the old name: the form says so, and the button renames it (#760).
    expect(screen.getByText(/angelegt ist „Ostwnad“/)).toBeOnTheScreen();
    expect(router.back).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('button', { name: 'Umbenennen' }));

    expect(names(walls)).toEqual(['Nordwand', 'Ostwand']);
    expect(walls.createCalls).toHaveLength(1);
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('keeps the lock when "Neu laden" cannot read, and saves under the same ID once a read finds nothing', async () => {
    const walls = store();
    walls.queueFailure({ kind: 'throw', error: commitFailure() });
    await renderScreen(walls);
    await typeName('Ostwand');
    await save();

    walls.queueReadFailure(new DatabaseError({ code: 'read-failed', entity: 'wall' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Neu laden' }));
    expect(screen.getByRole('header', { name: 'Daten nicht geladen' })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: SAVE })).toBeNull();

    await fireEvent.press(screen.getByRole('button', { name: 'Erneut versuchen' }));
    expect(screen.getByLabelText('Name').props.value).toBe('Ostwand');
    await save();

    expect(walls.createCalls.map((call) => call.id)).toEqual([
      walls.createCalls[0]?.id,
      walls.createCalls[0]?.id,
    ]);
    expect(names(walls)).toEqual(['Nordwand', 'Ostwand']);
  });

  it('keeps the lock after entity-exists until "Neu laden" has read what is stored', async () => {
    const walls = store();
    walls.queueFailure({
      kind: 'throw',
      error: new DatabaseError({ code: 'entity-exists', entity: 'wall', id: MISSING_ID }),
    });
    await renderScreen(walls);

    await typeName('Ostwand');
    await save();
    expect(screen.queryByRole('button', { name: SAVE })).toBeNull();

    await fireEvent.press(screen.getByRole('button', { name: 'Neu laden' }));

    // Nothing was stored, so the form stays, unlocked, with the input.
    expect(router.back).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Name').props.value).toBe('Ostwand');
    await save();
    expect(names(walls)).toEqual(['Nordwand', 'Ostwand']);
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('says on "Neu laden" that the room is deleted, and keeps the name (#760)', async () => {
    const walls = store();
    await renderScreen(walls);
    walls.removeRoom(KITCHEN_ID);

    await typeName('Ostwand');
    await save();
    await fireEvent.press(screen.getByRole('button', { name: 'Neu laden' }));

    expect(screen.getByRole('header', { name: 'Raum gelöscht' })).toBeOnTheScreen();
    expect(screen.getByLabelText('Name').props.value).toBe('Ostwand');
    expect(router.back).not.toHaveBeenCalled();
  });

  it('after a failed rollback offers no way to save again: no button, suggestion or keyboard', async () => {
    const walls = store();
    walls.queueFailure({ kind: 'throw', error: new DatabaseError({ code: 'rollback-failed' }) });
    await renderScreen(walls);

    await typeName('Ostwand');
    await save();
    await refocus();
    await fireEvent(screen.getByLabelText('Name'), 'submitEditing');

    expect(screen.getByRole('header', { name: 'Bitte Heimro neu starten' })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: SAVE })).toBeNull();
    expect(screen.queryByText('Vorschläge')).toBeNull();
    expect(screen.getByLabelText('Name').props.value).toBe('Ostwand');
    expect(walls.createCalls).toHaveLength(1);
  });

  it('says that the room is gone for an unknown room ID, with the way back to Home', async () => {
    await renderScreen(store(), MISSING_ID);

    expect(screen.getByRole('header', { name: 'Raum nicht gefunden' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Zu Home' })).toBeOnTheScreen();
  });
});
