// "Geschoss umbenennen", without a navigator: the writes go to an in-memory fake of the Floor
// repository, and leaving the screen is checked as the call of `router.back`. The form is the
// rooms' (`room-name-form.tsx`), tested in depth in create-room-screen.test.tsx.
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { DatabaseError } from '@nordbrise/home-core';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';

import { RenameFloorScreen } from '../../../features/floors/rename-floor-screen';
import { DataAccessProvider } from '../../../services/data-access/data-access-context';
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
const MISSING_ID = '01900000-0000-7000-8000-0000000000ff';
const SAVE = 'Speichern';

function store() {
  return fakeFloorStore({
    properties: [syntheticProperty(HOUSE_ID, 'Haus Muster')],
    floors: [syntheticFloor(GROUND_ID, HOUSE_ID, 'Erdgeschoss', 0)],
  });
}

async function renderScreen(floors: FakeFloorStore, floorId = GROUND_ID) {
  await render(
    <DataAccessProvider value={floors.access}>
      <RenameFloorScreen floorId={floorId} />
    </DataAccessProvider>,
  );
}

async function typeName(name: string) {
  await fireEvent.changeText(screen.getByLabelText('Name'), name);
}

async function save() {
  await fireEvent.press(screen.getByRole('button', { name: SAVE }));
}

describe('RenameFloorScreen', () => {
  beforeEach(() => {
    jest.mocked(router.back).mockClear();
  });

  it('names the floor, starts with its stored name and stores the new one, then goes back', async () => {
    const floors = store();
    await renderScreen(floors);
    expect(screen.getByText('Neuer Name für „Erdgeschoss“.')).toBeOnTheScreen();
    expect(screen.queryByText('Vorschläge')).toBeNull();
    expect(screen.getByLabelText('Name').props.value).toBe('Erdgeschoss');

    await typeName('EG');
    await save();

    expect(floors.updateCalls).toEqual([{ id: GROUND_ID, patch: { name: 'EG' } }]);
    expect(floors.floors.map((floor) => floor.name)).toEqual(['EG']);
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('marks an emptied name next to the field and keeps the stored one (acceptance 3)', async () => {
    const floors = store();
    await renderScreen(floors);

    await typeName('');
    await save();

    expect(
      screen.getByText('Der Name fehlt. Einen Namen eingeben, zum Beispiel „Erdgeschoss“.'),
    ).toBeOnTheScreen();
    expect(floors.floors.map((floor) => floor.name)).toEqual(['Erdgeschoss']);
    expect(router.back).not.toHaveBeenCalled();
  });

  it('after an uncertain commit stays locked until "Neu laden", then saves the input again', async () => {
    const floors = store();
    floors.queueFailure({
      kind: 'throw',
      error: new DatabaseError({
        code: 'write-failed',
        step: 'commit',
        reason: 'error',
        entity: 'floor',
      }),
    });
    await renderScreen(floors);

    await typeName('EG');
    await save();
    expect(screen.queryByRole('button', { name: SAVE })).toBeNull();

    await fireEvent.press(screen.getByRole('button', { name: 'Neu laden' }));
    expect(screen.getByLabelText('Name').props.value).toBe('EG');
    await save();

    expect(floors.floors.map((floor) => floor.name)).toEqual(['EG']);
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('goes back on "Neu laden" once the name landed, typed with a space at its end (#760)', async () => {
    const floors = store();
    floors.queueFailure({
      kind: 'landThenFail',
      error: new DatabaseError({
        code: 'write-failed',
        step: 'commit',
        reason: 'error',
        entity: 'floor',
      }),
    });
    await renderScreen(floors);

    await typeName('EG ');
    await save();
    await fireEvent.press(screen.getByRole('button', { name: 'Neu laden' }));

    expect(floors.floors.map((floor) => floor.name)).toEqual(['EG']);
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('says on "Neu laden" that the floor is deleted, and keeps the input (#756)', async () => {
    const floors = store();
    await renderScreen(floors);
    floors.removeFloor(GROUND_ID);

    await typeName('EG');
    await save();
    expect(screen.getByText(/Der Eintrag ist nicht mehr vorhanden/)).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Neu laden' }));

    expect(screen.getByRole('header', { name: 'Eintrag gelöscht' })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: SAVE })).toBeNull();
    expect(screen.getByLabelText('Name').props.value).toBe('EG');
    expect(router.back).not.toHaveBeenCalled();
  });

  it('says that the floor is gone for an unknown floor ID', async () => {
    await renderScreen(store(), MISSING_ID);

    expect(screen.getByRole('header', { name: 'Geschoss nicht gefunden' })).toBeOnTheScreen();
  });
});
