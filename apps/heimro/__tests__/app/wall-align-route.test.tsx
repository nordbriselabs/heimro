// The align route file (#254) on its own: it hands the three IDs of the route to the screen and
// resolves the stored photo files below the app's document directory. The screen itself is tested
// in align-screen.test.tsx, the route's place in the stack in navigation.test.tsx. Synthetic data
// only.
import { describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { Paths } from 'expo-file-system';

import AlignRoute from '../../app/(tabs)/(home)/wall/align';
import {
  EDITOR_CONTENT_TEST_ID,
  EDITOR_IMAGE_TEST_ID,
} from '../../features/photo-editor/photo-editor-canvas';
import { DataAccessProvider } from '../../services/data-access/data-access-context';
import { storedFileUri } from '../../services/files/stored-file-uri';
import { fakeReadAccess, syntheticPhoto, syntheticWall } from '../../test-support/fake-read-access';

jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), dismissTo: jest.fn() },
  useLocalSearchParams: () => ({
    wallId: '01900000-0000-7000-8000-000000000002',
    baseId: '01900000-0000-7000-8000-0000000000a2',
    overlayId: '01900000-0000-7000-8000-0000000000a1',
  }),
  useFocusEffect: jest.requireActual<typeof import('../../test-support/fake-focus')>(
    '../../test-support/fake-focus',
  ).fakeUseFocusEffect,
}));

const WALL_ID = '01900000-0000-7000-8000-000000000002';
const SHELL = syntheticPhoto('01900000-0000-7000-8000-0000000000a1', WALL_ID);
const FINISHED = syntheticPhoto('01900000-0000-7000-8000-0000000000a2', WALL_ID, {
  stage: 'finished',
});

describe('AlignRoute', () => {
  it('shows the base photo of the route first, from the device', async () => {
    await render(
      <DataAccessProvider
        value={fakeReadAccess({
          walls: [syntheticWall(WALL_ID, '01900000-0000-7000-8000-000000000001', 'Nordwand')],
          photos: [SHELL, FINISHED],
        })}
      >
        <AlignRoute />
      </DataAccessProvider>,
    );
    await fireEvent(screen.getByTestId(EDITOR_CONTENT_TEST_ID).parent as never, 'layout', {
      nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 800 } },
    });

    expect(screen.getByTestId(EDITOR_IMAGE_TEST_ID).props.source).toEqual({
      uri: storedFileUri(Paths.document.uri, FINISHED.filePath),
    });
  });
});
