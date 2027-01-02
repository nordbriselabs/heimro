// #403: after a `rollback-failed` on one screen, a form that is already open on another one
// writes nothing and asks for a restart. The screen and its fake store are those of
// create-floor-screen.test.tsx; between them sits the guard of the app (`guardRepositories`), as
// `dataAccessFor` puts it there.
import { describe, expect, it, jest } from '@jest/globals';
import { DatabaseError } from '@nordbrise/home-core';
import { fireEvent, render, screen } from '@testing-library/react-native';

import { CreateFloorScreen } from '../../../features/floors/create-floor-screen';
import type { ReadyDataAccess } from '../../../services/data-access/data-access';
import { DataAccessProvider } from '../../../services/data-access/data-access-context';
import { guardRepositories } from '../../../services/data-access/guarded-repositories';
import { fakeFloorStore } from '../../../test-support/fake-floor-store';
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
const SAVE = 'Geschoss anlegen';

function guardedStore() {
  const floors = fakeFloorStore({
    properties: [syntheticProperty(HOUSE_ID, 'Haus Muster')],
    floors: [
      syntheticFloor(GROUND_ID, HOUSE_ID, 'Erdgeschoss', 0),
      syntheticFloor(UPPER_ID, HOUSE_ID, 'Obergeschoss', 1),
    ],
  });
  const onRollbackFailed = jest.fn();
  const access: ReadyDataAccess = {
    ...floors.access,
    repositories: guardRepositories(floors.access.repositories, {
      gate: { writesBlocked: () => false },
      connectionState: () => 'current',
      onRollbackFailed,
    }),
  };
  return { floors, access, onRollbackFailed };
}

describe('a form after a rollback-failed elsewhere in the app', () => {
  it('saves nothing and shows the restart message without a button', async () => {
    const { floors, access, onRollbackFailed } = guardedStore();
    await render(
      <DataAccessProvider value={access}>
        <CreateFloorScreen propertyId={HOUSE_ID} />
      </DataAccessProvider>,
    );
    await fireEvent.changeText(screen.getByLabelText('Name'), 'Keller');

    // Another screen sorts the floors, and its ROLLBACK fails.
    floors.queueFailure({ kind: 'throw', error: new DatabaseError({ code: 'rollback-failed' }) });
    expect(() => access.repositories.floor.reorder(HOUSE_ID, [UPPER_ID, GROUND_ID])).toThrow(
      DatabaseError,
    );
    expect(onRollbackFailed).toHaveBeenCalledTimes(1);

    await fireEvent.press(screen.getByRole('button', { name: SAVE }));

    expect(screen.getByRole('header', { name: 'Bitte Heimro neu starten' })).toBeOnTheScreen();
    expect(screen.getByText(/Heimro ganz schließen/)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: SAVE })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Erneut versuchen' })).toBeNull();
    expect(floors.createCalls).toEqual([]);
    expect(floors.floors.map((floor) => floor.name)).toEqual(['Erdgeschoss', 'Obergeschoss']);
  });
});
