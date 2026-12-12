import { describe, expect, it, jest } from '@jest/globals';
import { DatabaseError, type Room } from '@nordbrise/home-core';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';
import { Text } from 'react-native';

import type { FindEntity, RouteParam } from '../../../features/objects/route-entity';
import { RouteEntityScreen } from '../../../features/objects/route-entity-screen';
import type { DataAccess } from '../../../services/data-access/data-access';
import { DataAccessProvider } from '../../../services/data-access/data-access-context';
import { refocus } from '../../../test-support/fake-focus';
import { fakeReadAccess, syntheticRoom } from '../../../test-support/fake-read-access';

// No navigator in this test: only the call of "Zu Home" is checked here; the navigation itself
// is tested with the real routes in __tests__/app/navigation.test.tsx.
jest.mock('expo-router', () => ({
  router: { dismissTo: jest.fn() },
  useFocusEffect: jest.requireActual<typeof import('../../../test-support/fake-focus')>(
    '../../../test-support/fake-focus',
  ).fakeUseFocusEffect,
}));

const KITCHEN_ID = '01900000-0000-7000-8000-000000000001';
const MISSING_ID = '01900000-0000-7000-8000-0000000000ff';
const kitchen = syntheticRoom(KITCHEN_ID, 'Küche');

const findRoom: FindEntity<Room> = (repositories, id) => repositories.room.findById(id);

async function renderScreen(access: DataAccess, param: RouteParam, find = findRoom) {
  await render(
    <DataAccessProvider value={access}>
      <RouteEntityScreen
        param={param}
        find={find}
        notFound={{ title: 'routeEntity.room.notFoundTitle', message: 'routeEntity.room.notFound' }}
      >
        {(room) => <Text>{`Raum: ${room.name}`}</Text>}
      </RouteEntityScreen>
    </DataAccessProvider>,
  );
}

async function expectWayHome() {
  jest.mocked(router.dismissTo).mockClear();
  await fireEvent.press(screen.getByRole('button', { name: 'Zu Home' }));
  expect(router.dismissTo).toHaveBeenCalledWith('/');
}

describe('RouteEntityScreen', () => {
  it('reads the entity again when the user comes back, so a change saved above shows', async () => {
    // Mutable on purpose: the rename on the screen above lands here.
    const rooms = [kitchen];
    await renderScreen(fakeReadAccess({ rooms }), KITCHEN_ID);
    expect(screen.getByText('Raum: Küche')).toBeOnTheScreen();

    rooms[0] = { ...kitchen, name: 'Wohnküche' };
    await refocus();

    expect(screen.getByText('Raum: Wohnküche')).toBeOnTheScreen();
  });

  it('reads nothing again on return where a form switched it off', async () => {
    const rooms = [kitchen];
    await render(
      <DataAccessProvider value={fakeReadAccess({ rooms })}>
        <RouteEntityScreen
          param={KITCHEN_ID}
          find={findRoom}
          notFound={{
            title: 'routeEntity.room.notFoundTitle',
            message: 'routeEntity.room.notFound',
          }}
          reloadOnReturn={false}
        >
          {(room) => <Text>{`Raum: ${room.name}`}</Text>}
        </RouteEntityScreen>
      </DataAccessProvider>,
    );

    // Gone meanwhile: a read on return would replace the content with "Raum nicht gefunden".
    rooms.splice(0, 1);
    await refocus();

    expect(screen.getByText('Raum: Küche')).toBeOnTheScreen();
  });

  it('hands the found entity the data access it was read from', async () => {
    const access = fakeReadAccess({ rooms: [kitchen] });
    await render(
      <DataAccessProvider value={access}>
        <RouteEntityScreen
          param={KITCHEN_ID}
          find={findRoom}
          notFound={{
            title: 'routeEntity.room.notFoundTitle',
            message: 'routeEntity.room.notFound',
          }}
        >
          {(room, foundIn) => <Text>{foundIn === access ? `Gleich: ${room.name}` : 'Anders'}</Text>}
        </RouteEntityScreen>
      </DataAccessProvider>,
    );

    expect(screen.getByText('Gleich: Küche')).toBeOnTheScreen();
  });

  it('renders the entity the route names', async () => {
    await renderScreen(fakeReadAccess({ rooms: [kitchen] }), KITCHEN_ID);

    expect(screen.getByText('Raum: Küche')).toBeOnTheScreen();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('says in German that the room is gone and offers the way back to Home', async () => {
    await renderScreen(fakeReadAccess({ rooms: [kitchen] }), MISSING_ID);

    expect(screen.getByRole('header', { name: 'Raum nicht gefunden' })).toBeOnTheScreen();
    expect(screen.getByText(/Diesen Raum gibt es nicht mehr/)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Erneut versuchen' })).toBeNull();
    await expectWayHome();
  });

  it('treats a route without an ID like an unknown one', async () => {
    await renderScreen(fakeReadAccess({ rooms: [kitchen] }), undefined);

    expect(screen.getByRole('header', { name: 'Raum nicht gefunden' })).toBeOnTheScreen();
  });

  it('says that the data did not load in safe mode, with a restart as next step', async () => {
    await renderScreen({ kind: 'unavailable', reason: 'unexpected' }, KITCHEN_ID);

    expect(screen.getByRole('header', { name: 'Daten nicht geladen' })).toBeOnTheScreen();
    expect(screen.getByText(/Heimro wieder öffnen/)).toBeOnTheScreen();
    await expectWayHome();
  });

  it('shows a failed read without its raw text and finds the room on "Erneut versuchen"', async () => {
    let calls = 0;
    const flakyFind: FindEntity<Room> = () => {
      calls += 1;
      if (calls === 1) {
        throw new DatabaseError(
          { code: 'read-failed', entity: 'room' },
          { cause: new Error('SQLITE_IOERR') },
        );
      }
      return kitchen;
    };
    await renderScreen(fakeReadAccess({}), KITCHEN_ID, flakyFind);

    expect(screen.getByRole('header', { name: 'Daten nicht geladen' })).toBeOnTheScreen();
    expect(screen.getByText(/Beim Lesen der Daten hat das Gerät einen Fehler/)).toBeOnTheScreen();
    expect(screen.queryByText(/SQLITE_IOERR/)).toBeNull();
    await expectWayHome();

    await fireEvent.press(screen.getByRole('button', { name: 'Erneut versuchen' }));

    expect(await screen.findByText('Raum: Küche')).toBeOnTheScreen();
    expect(calls).toBe(2);
  });

  it('offers no retry where reading again cannot help, only the way back to Home', async () => {
    const unreadable: FindEntity<Room> = () => {
      throw new DatabaseError({
        code: 'unknown-enum-value',
        table: 'room',
        id: KITCHEN_ID,
        column: 'name',
      });
    };
    await renderScreen(fakeReadAccess({}), KITCHEN_ID, unreadable);

    expect(screen.getByRole('header', { name: 'Eintrag nicht lesbar' })).toBeOnTheScreen();
    expect(screen.getAllByRole('button')).toHaveLength(1);
    await expectWayHome();
  });

  it('offers no retry for a storage error, which a read never reports', async () => {
    const storageFull: FindEntity<Room> = () => {
      throw new DatabaseError({
        code: 'write-failed',
        step: 'statement',
        reason: 'storage-full',
        entity: 'room',
      });
    };
    await renderScreen(fakeReadAccess({}), KITCHEN_ID, storageFull);

    expect(screen.getByText(/kein Speicher mehr frei/)).toBeOnTheScreen();
    expect(screen.getAllByRole('button')).toHaveLength(1);
  });
});
