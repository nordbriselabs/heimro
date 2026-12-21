// The overlay route file (#252) on its own: it hands the route's `wallId` to the screen and
// resolves the stored photo files below the app's document directory. The screen itself is
// tested in overlay-screen.test.tsx, the route's place in the stack in navigation.test.tsx.
// Synthetic data only.
import { describe, expect, it, jest } from '@jest/globals';
import { Paths } from 'expo-file-system';
import { render, screen } from '@testing-library/react-native';

import OverlayRoute from '../../app/(tabs)/(home)/wall/overlay';
import { WALL_PHOTO_PREVIEW_TEST_ID } from '../../features/walls/wall-detail-screen';
import { DataAccessProvider } from '../../services/data-access/data-access-context';
import { storedFileUri } from '../../services/files/stored-file-uri';
import { fakeReadAccess, syntheticPhoto, syntheticWall } from '../../test-support/fake-read-access';

const WALL_ID = '01900000-0000-7000-8000-000000000002';

jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), dismissTo: jest.fn() },
  useLocalSearchParams: () => ({ wallId: '01900000-0000-7000-8000-000000000002' }),
  useFocusEffect: jest.requireActual<typeof import('../../test-support/fake-focus')>(
    '../../test-support/fake-focus',
  ).fakeUseFocusEffect,
}));

const SHELL = syntheticPhoto('01900000-0000-7000-8000-0000000000a1', WALL_ID);
const FINISHED = syntheticPhoto('01900000-0000-7000-8000-0000000000a2', WALL_ID, {
  stage: 'finished',
});

describe('OverlayRoute', () => {
  it('shows the photos of the wall from the device', async () => {
    await render(
      <DataAccessProvider
        value={fakeReadAccess({
          walls: [syntheticWall(WALL_ID, '01900000-0000-7000-8000-000000000001', 'Nordwand')],
          photos: [SHELL, FINISHED],
        })}
      >
        <OverlayRoute />
      </DataAccessProvider>,
    );

    expect(screen.getByRole('header', { name: 'Nordwand' })).toBeOnTheScreen();
    const uris = screen
      .getAllByTestId(WALL_PHOTO_PREVIEW_TEST_ID)
      .map((preview) => (preview.props.source as { uri: string }).uri);
    expect(uris).toContain(storedFileUri(Paths.document.uri, SHELL.filePath));
    expect(uris).toContain(storedFileUri(Paths.document.uri, FINISHED.filePath));
  });
});
