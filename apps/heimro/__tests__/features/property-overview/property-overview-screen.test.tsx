import { describe, expect, it, jest } from '@jest/globals';
import { DatabaseError, type Room } from '@nordbrise/home-core';
import { fireEvent, render, screen, within } from '@testing-library/react-native';
import { router } from 'expo-router';
import { StyleSheet } from 'react-native';

import { takeNewPhotoRequest } from '../../../features/photos/new-photo-request';
import {
  OVERVIEW_SCROLL_TEST_ID,
  PropertyOverviewScreen,
} from '../../../features/property-overview/property-overview-screen';
import { colors } from '../../../features/ui/theme';
import type { DataAccess } from '../../../services/data-access/data-access';
import { DataAccessProvider } from '../../../services/data-access/data-access-context';
import type { Repositories } from '../../../services/data-access/guarded-repositories';
import { refocus } from '../../../test-support/fake-focus';
import { fakePropertyEditStore } from '../../../test-support/fake-property-edit-store';
import {
  fakeReadAccess,
  syntheticFloor,
  syntheticProperty,
  syntheticRoom,
} from '../../../test-support/fake-read-access';

// No navigator in this test: only the calls of the router are checked here; the routes they
// lead to are tested with the real screens in __tests__/app/navigation.test.tsx.
jest.mock('expo-router', () => ({
  router: { push: jest.fn() },
  useFocusEffect: jest.requireActual<typeof import('../../../test-support/fake-focus')>(
    '../../../test-support/fake-focus',
  ).fakeUseFocusEffect,
}));

const HOUSE_ID = '01900000-0000-7000-8000-0000000000a1';
const GROUND_ID = '01900000-0000-7000-8000-0000000000b1';
const UPPER_ID = '01900000-0000-7000-8000-0000000000b2';
const ATTIC_ID = '01900000-0000-7000-8000-0000000000b3';
const KITCHEN_ID = '01900000-0000-7000-8000-0000000000c1';

const house = syntheticProperty(HOUSE_ID, 'Haus Muster');
// Stored order (`sortOrder`), deliberately not alphabetical.
const floors = [
  syntheticFloor(GROUND_ID, HOUSE_ID, 'Erdgeschoss', 0),
  syntheticFloor(UPPER_ID, HOUSE_ID, 'Obergeschoss', 1),
  syntheticFloor(ATTIC_ID, HOUSE_ID, 'Dachgeschoss', 2),
];
const rooms = [
  syntheticRoom(KITCHEN_ID, 'Küche', GROUND_ID),
  syntheticRoom('01900000-0000-7000-8000-0000000000c2', 'Flur', GROUND_ID),
  syntheticRoom('01900000-0000-7000-8000-0000000000c3', 'Schlafzimmer', UPPER_ID),
];

async function renderScreen(access: DataAccess) {
  jest.mocked(router.push).mockClear();
  // No screen takes the request of an earlier test here.
  takeNewPhotoRequest();
  await render(
    <DataAccessProvider value={access}>
      <PropertyOverviewScreen />
    </DataAccessProvider>,
  );
}

/** A ready access over `storedRooms` that counts the reads of the property list. */
function countingAccess(storedRooms: readonly Room[]) {
  const access = fakeReadAccess({ properties: [house], floors, rooms: storedRooms });
  if (access.kind !== 'ready') throw new Error('needs a ready access');
  let reads = 0;
  const property = {
    list: () => {
      reads += 1;
      return access.repositories.property.list();
    },
  };
  const repositories = { ...access.repositories, property } as unknown as Repositories;
  return { access: { ...access, repositories }, reads: () => reads };
}

/** A ready access whose property list throws `error` on the first `failures` reads. */
function failingAccess(error: unknown, failures = Number.POSITIVE_INFINITY) {
  const access = fakeReadAccess({ properties: [house], floors, rooms });
  if (access.kind !== 'ready') throw new Error('needs a ready access');
  let reads = 0;
  const property = {
    list: () => {
      reads += 1;
      if (reads <= failures) throw error;
      return access.repositories.property.list();
    },
  };
  const repositories = { ...access.repositories, property } as unknown as Repositories;
  return { access: { ...access, repositories }, reads: () => reads };
}

describe('PropertyOverviewScreen', () => {
  it('shows the property, its floors as sections and their rooms as tiles in stored order', async () => {
    await renderScreen(fakeReadAccess({ properties: [house], floors, rooms }));

    expect(screen.getAllByRole('header').map((header) => header.props.children)).toEqual([
      'Haus Muster',
      'Erdgeschoss',
      'Obergeschoss',
      'Dachgeschoss',
    ]);
    // Texts come back in screen order: the tiles of the ground floor, then of the upper floor.
    const tileNames = screen
      .getAllByText(/^(Küche|Flur|Schlafzimmer)$/)
      .map((text) => text.props.children);
    expect(tileNames).toEqual(['Küche', 'Flur', 'Schlafzimmer']);
    // The three tiles, one "+ Raum" per floor, "Zuhause bearbeiten", "Geschoss anlegen",
    // "Geschosse bearbeiten" and "Foto aufnehmen".
    expect(screen.getAllByRole('button')).toHaveLength(10);
    for (const name of tileNames) {
      expect(screen.getByRole('button', { name })).toBeOnTheScreen();
    }
  });

  it('keeps the camera button outside the scrolling list, so it covers nothing (#297)', async () => {
    await renderScreen(fakeReadAccess({ properties: [house], floors, rooms }));

    const camera = screen.getByRole('button', { name: 'Foto aufnehmen' });
    expect(camera).toHaveStyle({ minHeight: 48, minWidth: 48 });
    const list = within(screen.getByTestId(OVERVIEW_SCROLL_TEST_ID));
    expect(list.getByRole('button', { name: 'Geschosse bearbeiten' })).toBeOnTheScreen();
    expect(list.queryByRole('button', { name: 'Foto aufnehmen' })).toBeNull();

    await fireEvent.press(camera);
    expect(router.push).toHaveBeenCalledWith('/photo/new');
  });

  it('offers the camera also while the home has no floor yet', async () => {
    await renderScreen(fakeReadAccess({ properties: [house] }));

    expect(screen.getByRole('button', { name: 'Foto aufnehmen' })).toBeOnTheScreen();
  });

  it.each<[string, DataAccess]>([
    ['there is no home', fakeReadAccess({})],
    ['the data did not load', { kind: 'unavailable', reason: 'unexpected' }],
    ['the read failed', failingAccess(new Error('synthetic')).access],
  ])('offers no camera while %s', async (_state, access) => {
    await renderScreen(access);

    expect(screen.queryByRole('button', { name: 'Foto aufnehmen' })).toBeNull();
  });

  it('offers "+ Raum" on every floor, also on one with rooms, named for screen readers', async () => {
    await renderScreen(fakeReadAccess({ properties: [house], floors, rooms }));

    expect(screen.getAllByText('+ Raum')).toHaveLength(3);
    const labels = screen
      .getAllByRole('button', { name: /^Raum anlegen in / })
      .map((button) => button.props.accessibilityLabel);
    expect(labels).toEqual([
      'Raum anlegen in Erdgeschoss',
      'Raum anlegen in Obergeschoss',
      'Raum anlegen in Dachgeschoss',
    ]);
  });

  it('leads "+ Raum" to "Raum anlegen" on its floor', async () => {
    await renderScreen(fakeReadAccess({ properties: [house], floors, rooms }));

    await fireEvent.press(screen.getByRole('button', { name: 'Raum anlegen in Obergeschoss' }));

    expect(router.push).toHaveBeenCalledWith({
      pathname: '/room/new',
      params: { floorId: UPPER_ID },
    });
  });

  it('reads again when the user comes back, so a room created meanwhile shows', async () => {
    // Mutable on purpose: the room created on the screen above lands here.
    const storedRooms = [...rooms];
    const { access, reads } = countingAccess(storedRooms);
    await renderScreen(access);

    // The first focus reads nothing more: the screen read while rendering.
    expect(reads()).toBe(1);
    expect(screen.queryByRole('button', { name: 'Bad' })).toBeNull();

    storedRooms.push(syntheticRoom('01900000-0000-7000-8000-0000000000c4', 'Bad', ATTIC_ID));
    await refocus();

    expect(screen.getByRole('button', { name: 'Bad' })).toBeOnTheScreen();
    expect(reads()).toBe(2);
  });

  it('says in German that a floor has no rooms yet', async () => {
    await renderScreen(fakeReadAccess({ properties: [house], floors, rooms }));

    // Only the attic has no room.
    expect(screen.getAllByText('In diesem Geschoss gibt es noch keine Räume.')).toHaveLength(1);
  });

  it('opens the room detail of a tapped tile', async () => {
    await renderScreen(fakeReadAccess({ properties: [house], floors, rooms }));

    await fireEvent.press(screen.getByRole('button', { name: 'Küche' }));

    expect(router.push).toHaveBeenCalledWith({
      pathname: '/room/[roomId]',
      params: { roomId: KITCHEN_ID },
    });
  });

  it('opens "Zuhause bearbeiten" for the property shown', async () => {
    await renderScreen(fakeReadAccess({ properties: [house], floors, rooms }));

    await fireEvent.press(screen.getByRole('button', { name: 'Zuhause bearbeiten' }));

    expect(router.push).toHaveBeenCalledWith({
      pathname: '/property/edit',
      params: { propertyId: HOUSE_ID },
    });
  });

  it('shows the edited name when the user comes back to the overview, without a restart', async () => {
    const store = fakePropertyEditStore({ properties: [house], floors, rooms });
    await renderScreen(store.access);
    expect(screen.getByRole('header', { name: 'Haus Muster' })).toBeOnTheScreen();

    // Saved on "Zuhause bearbeiten", above the overview.
    store.access.repositories.property.update(HOUSE_ID, { name: 'Haus am See' });
    await refocus();

    expect(screen.getByRole('header', { name: 'Haus am See' })).toBeOnTheScreen();
    expect(screen.queryByRole('header', { name: 'Haus Muster' })).toBeNull();
  });

  it('shows an address saved alone under the name when the user comes back', async () => {
    const store = fakePropertyEditStore({ properties: [house], floors, rooms });
    await renderScreen(store.access);
    // Without an address, nothing but the name stands above the floors.
    expect(screen.queryByText(/Seeweg/)).toBeNull();

    store.access.repositories.property.update(HOUSE_ID, {
      address: 'Seeweg 2\n12345 Musterstadt',
    });
    await refocus();

    expect(screen.getByText('Seeweg 2\n12345 Musterstadt')).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: 'Haus Muster' })).toBeOnTheScreen();
  });

  it('shows the address under the name also while the property has no floor', async () => {
    await renderScreen(fakeReadAccess({ properties: [{ ...house, address: 'Musterweg 1' }] }));

    expect(screen.getByText('Musterweg 1')).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: 'Noch keine Geschosse' })).toBeOnTheScreen();
  });

  it('offers "Geschoss anlegen" while the property has no floor, and leads there', async () => {
    await renderScreen(fakeReadAccess({ properties: [house] }));

    // The property's name and the way to edit it stay above the message.
    expect(screen.getByRole('header', { name: 'Haus Muster' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Zuhause bearbeiten' })).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: 'Noch keine Geschosse' })).toBeOnTheScreen();
    expect(screen.getByText(/Zuerst ein Geschoss anlegen/)).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Geschoss anlegen' }));

    expect(router.push).toHaveBeenCalledWith({
      pathname: '/floor/new',
      params: { propertyId: HOUSE_ID },
    });
  });

  it('offers "Geschoss anlegen" and "Geschosse bearbeiten" below existing floors, for this property', async () => {
    await renderScreen(fakeReadAccess({ properties: [house], floors, rooms }));

    await fireEvent.press(screen.getByRole('button', { name: 'Geschoss anlegen' }));
    await refocus();
    await fireEvent.press(screen.getByRole('button', { name: 'Geschosse bearbeiten' }));

    expect(jest.mocked(router.push).mock.calls).toEqual([
      [{ pathname: '/floor/new', params: { propertyId: HOUSE_ID } }],
      [{ pathname: '/floor/edit', params: { propertyId: HOUSE_ID } }],
    ]);
  });

  const OPENING_BUTTONS = [
    'Zuhause bearbeiten',
    'Küche',
    'Flur',
    'Raum anlegen in Erdgeschoss',
    'Geschoss anlegen',
    'Geschosse bearbeiten',
    'Foto aufnehmen',
  ];

  it.each(OPENING_BUTTONS)(
    'opens only one page on quick taps on "%s" and then the others, until the user is back (#640)',
    async (first) => {
      await renderScreen(fakeReadAccess({ properties: [house], floors, rooms }));
      const press = (name: string) => fireEvent.press(screen.getByRole('button', { name }));

      await press(first);
      for (const other of OPENING_BUTTONS) await press(other);
      expect(router.push).toHaveBeenCalledTimes(1);

      await refocus();
      await press('Küche');
      expect(router.push).toHaveBeenCalledTimes(2);
    },
  );

  it('opens only one page on quick taps while the home has no floor yet (#640)', async () => {
    await renderScreen(fakeReadAccess({ properties: [house] }));

    for (const name of ['Geschoss anlegen', 'Zuhause bearbeiten', 'Foto aufnehmen']) {
      await fireEvent.press(screen.getByRole('button', { name }));
    }

    expect(router.push).toHaveBeenCalledTimes(1);
  });

  it('scrolls the view without a floor, above the camera button (#640)', async () => {
    await renderScreen(fakeReadAccess({ properties: [house] }));

    const list = within(screen.getByTestId(OVERVIEW_SCROLL_TEST_ID));
    expect(list.getByRole('button', { name: 'Zuhause bearbeiten' })).toBeOnTheScreen();
    expect(list.getByRole('button', { name: 'Geschoss anlegen' })).toBeOnTheScreen();
    expect(list.queryByRole('button', { name: 'Foto aufnehmen' })).toBeNull();
  });

  it.each([
    { state: 'with floors', data: { properties: [house], floors, rooms } },
    { state: 'without floors', data: { properties: [house] } },
  ])('makes only the camera button a main action, $state (#640)', async ({ data }) => {
    await renderScreen(fakeReadAccess(data));

    const mainActions = screen
      .getAllByRole('button')
      .filter(({ props }) => StyleSheet.flatten(props.style)?.backgroundColor === colors.primary);
    expect(mainActions).toHaveLength(1);
    expect(mainActions[0]).toHaveTextContent('Foto aufnehmen');
  });

  it('offers the onboarding to create a home while no property exists', async () => {
    await renderScreen(fakeReadAccess({}));

    // The form itself is tested in __tests__/features/onboarding/create-property-form.test.tsx.
    expect(screen.getByRole('header', { name: 'Zuhause anlegen' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Zuhause anlegen' })).toBeOnTheScreen();
    expect(router.push).not.toHaveBeenCalled();
  });

  it('says that the data did not load in safe mode, with a restart as next step', async () => {
    await renderScreen({ kind: 'unavailable', reason: 'unexpected' });

    expect(screen.getByRole('header', { name: 'Daten nicht geladen' })).toBeOnTheScreen();
    expect(screen.getByText(/Heimro wieder öffnen/)).toBeOnTheScreen();
  });

  it('leads to the backups and support data when the data folder looks unexpected (#342)', async () => {
    await renderScreen({ kind: 'unavailable', reason: 'data-folder-unexpected' });

    expect(
      screen.getByRole('header', { name: 'Daten können nicht geöffnet werden' }),
    ).toBeOnTheScreen();
    expect(screen.getByText(/vorhandene Backups teilen/)).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Backups und Support' }));

    expect(router.push).toHaveBeenCalledWith('/more/backup', { withAnchor: true });
  });

  it('shows a failed read without its raw text and reads again on "Erneut versuchen"', async () => {
    const readFailed = new DatabaseError(
      { code: 'read-failed', entity: 'property' },
      { cause: new Error('SQLITE_IOERR') },
    );
    const { access, reads } = failingAccess(readFailed, 1);
    await renderScreen(access);

    expect(screen.getByRole('header', { name: 'Daten nicht geladen' })).toBeOnTheScreen();
    expect(screen.getByText(/Beim Lesen der Daten hat das Gerät einen Fehler/)).toBeOnTheScreen();
    expect(screen.queryByText(/SQLITE_IOERR/)).toBeNull();

    await fireEvent.press(screen.getByRole('button', { name: 'Erneut versuchen' }));

    expect(await screen.findByRole('header', { name: 'Haus Muster' })).toBeOnTheScreen();
    expect(reads()).toBe(2);
  });

  it('offers no button where reading again cannot help', async () => {
    const unreadable = new DatabaseError({
      code: 'unknown-enum-value',
      table: 'room',
      id: KITCHEN_ID,
      column: 'name',
    });
    await renderScreen(failingAccess(unreadable).access);

    expect(screen.getByRole('header', { name: 'Eintrag nicht lesbar' })).toBeOnTheScreen();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('offers no retry for a storage error, which a read never reports', async () => {
    const storageFull = new DatabaseError({
      code: 'write-failed',
      step: 'statement',
      reason: 'storage-full',
      entity: 'property',
    });
    await renderScreen(failingAccess(storageFull).access);

    expect(screen.getByText(/kein Speicher mehr frei/)).toBeOnTheScreen();
    expect(screen.queryByRole('button')).toBeNull();
  });
});
