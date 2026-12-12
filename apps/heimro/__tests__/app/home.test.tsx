// Lives outside `app/` on purpose: Expo Router treats every file in `app/` as a route.
import { describe, expect, it, jest } from '@jest/globals';
import { render, screen } from '@testing-library/react-native';

import HomeScreen from '../../app/(tabs)/(home)/index';
import { DataAccessProvider } from '../../services/data-access/data-access-context';
import {
  fakeReadAccess,
  syntheticFloor,
  syntheticProperty,
  syntheticRoom,
} from '../../test-support/fake-read-access';

// No navigator in this test: the overview's focus is played by a fake; the real one is tested
// with the routes in navigation.test.tsx.
jest.mock('expo-router', () => ({
  router: { push: jest.fn() },
  useFocusEffect: jest.requireActual<typeof import('../../test-support/fake-focus')>(
    '../../test-support/fake-focus',
  ).fakeUseFocusEffect,
}));

const HOUSE_ID = '01900000-0000-7000-8000-0000000000a1';
const GROUND_ID = '01900000-0000-7000-8000-0000000000b1';

describe('HomeScreen', () => {
  it('shows the property overview of the data access', async () => {
    const access = fakeReadAccess({
      properties: [syntheticProperty(HOUSE_ID, 'Haus Muster')],
      floors: [syntheticFloor(GROUND_ID, HOUSE_ID, 'Erdgeschoss', 0)],
      rooms: [syntheticRoom('01900000-0000-7000-8000-0000000000c1', 'Küche', GROUND_ID)],
    });

    await render(
      <DataAccessProvider value={access}>
        <HomeScreen />
      </DataAccessProvider>,
    );

    expect(screen.getByRole('header', { name: 'Haus Muster' })).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: 'Erdgeschoss' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Küche' })).toBeOnTheScreen();
  });
});
