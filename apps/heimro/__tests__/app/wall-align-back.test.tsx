// Android's back button on the align screen (#254), in Expo Router's real native stack with the
// home stack's options for the route: the press takes the screen out of the tree at once. What
// still slides away is only its native view, whose touches reach no handler any more, so no save
// can follow. This is why the screen needs no lock of its own for it; the test fails should a
// router update keep the screen mounted. Synthetic data only.
import { describe, expect, it, jest } from '@jest/globals';
import { Stack, router } from 'expo-router';
import { act, renderRouter, screen } from 'expo-router/testing-library';
import { Text } from 'react-native';

import AlignRoute from '../../app/(tabs)/(home)/wall/align';
import { DataAccessProvider } from '../../services/data-access/data-access-context';
import { fakeReadAccess, syntheticPhoto, syntheticWall } from '../../test-support/fake-read-access';

/** The listeners of the back button; the newest is asked first, as on Android. */
const mockBackListeners: (() => boolean | null | undefined)[] = [];

// The tests run as iOS, where React Native's own `BackHandler` does nothing.
jest.mock('react-native/Libraries/Utilities/BackHandler', () => ({
  __esModule: true,
  default: {
    exitApp: () => undefined,
    addEventListener: (_event: string, listener: () => boolean | null | undefined) => {
      mockBackListeners.push(listener);
      return {
        remove: () => {
          mockBackListeners.splice(mockBackListeners.indexOf(listener), 1);
        },
      };
    },
  },
}));

// Expo Router's test library replaces Reanimated, which the gestures of the canvas need.
jest.mock('../../features/photo-editor/photo-editor-canvas', () => ({
  PhotoEditorCanvas: () => null,
}));

const WALL_ID = '01900000-0000-7000-8000-000000000002';
const SHELL = syntheticPhoto('01900000-0000-7000-8000-0000000000a1', WALL_ID);
const FINISHED = syntheticPhoto('01900000-0000-7000-8000-0000000000a2', WALL_ID, {
  stage: 'finished',
});
const ACCESS = fakeReadAccess({
  walls: [syntheticWall(WALL_ID, '01900000-0000-7000-8000-000000000001', 'Nordwand')],
  photos: [SHELL, FINISHED],
});

function Layout() {
  return (
    <DataAccessProvider value={ACCESS}>
      <Stack>
        <Stack.Screen
          name="wall/align"
          options={{ headerShown: false, presentation: 'fullScreenModal' }}
        />
      </Stack>
    </DataAccessProvider>
  );
}

describe('the back button on the align screen', () => {
  it('removes the screen with its save button at once and goes back one step', async () => {
    const renderedRouter = await renderRouter({
      _layout: Layout,
      index: () => <Text>Wand</Text>,
      'wall/overlay': () => <Text>Überlagerung</Text>,
      'wall/align': AlignRoute,
    });
    await act(() => router.push('/wall/overlay'));
    await act(() =>
      router.push(`/wall/align?wallId=${WALL_ID}&baseId=${FINISHED.id}&overlayId=${SHELL.id}`),
    );
    expect(screen.getByRole('button', { name: 'Ausrichtung speichern' })).toBeOnTheScreen();

    await act(() => {
      expect([...mockBackListeners].reverse().some((listener) => listener() === true)).toBe(true);
    });

    expect(
      screen.queryByRole('button', {
        name: 'Ausrichtung speichern',
        includeHiddenElements: true,
      }),
    ).toBeNull();
    expect(renderedRouter.getPathname()).toBe('/wall/overlay');
  });
});
