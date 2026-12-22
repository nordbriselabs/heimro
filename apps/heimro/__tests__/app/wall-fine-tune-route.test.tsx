// The fine-tune route file (#255) on its own: it hands the three IDs of the route to the screen and
// resolves the stored photo files below the app's document directory. The screen itself is tested
// in fine-tune-screen.test.tsx, the route's place in the stack in navigation.test.tsx. Synthetic
// data only.
import { describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { Paths } from 'expo-file-system';

import FineTuneRoute from '../../app/(tabs)/(home)/wall/fine-tune';
import { STACK_TEST_IDS } from '../../features/overlay/photo-stack';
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

describe('FineTuneRoute', () => {
  it('shows both photos of the route in their roles, from the device', async () => {
    await render(
      <DataAccessProvider
        value={fakeReadAccess({
          walls: [syntheticWall(WALL_ID, '01900000-0000-7000-8000-000000000001', 'Nordwand')],
          photos: [SHELL, FINISHED],
          alignments: [
            {
              id: '01900000-0000-7000-8000-0000000000e0',
              basePhotoId: FINISHED.id,
              overlayPhotoId: SHELL.id,
              transform: { tx: 0, ty: 0, scale: 1, rotation: 0 },
              controlPoints: [
                { base: { x: 0.2, y: 0.5 }, overlay: { x: 0.2, y: 0.5 } },
                { base: { x: 0.8, y: 0.5 }, overlay: { x: 0.8, y: 0.5 } },
              ],
              errorPx: 0,
              createdAt: 1,
              updatedAt: 1,
              deletedAt: null,
            },
          ],
        })}
      >
        <FineTuneRoute />
      </DataAccessProvider>,
    );
    await fireEvent(screen.getByTestId(STACK_TEST_IDS.frame), 'layout', {
      nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 300 } },
    });

    expect(screen.getByTestId(STACK_TEST_IDS.base).props.source).toEqual({
      uri: storedFileUri(Paths.document.uri, FINISHED.filePath),
    });
    expect(screen.getByTestId(STACK_TEST_IDS.overlay).props.source).toEqual({
      uri: storedFileUri(Paths.document.uri, SHELL.filePath),
    });
  });
});
