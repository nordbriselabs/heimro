// Two quick taps on the overlay's buttons that change the alignment of the pair (#587), in Expo
// Router's real stack: they open one screen. A second one below would hold the old alignment, and
// saving there would undo the change. "Neu ausrichten" and "Von Hand feinjustieren" change the same
// alignment, so a tap on each counts as a double tap, too. Synthetic data only.
import { describe, expect, it, jest } from '@jest/globals';
import { Stack, router } from 'expo-router';
import { act, fireEvent, renderRouter, screen } from 'expo-router/testing-library';
import { Text } from 'react-native';

import AlignRoute from '../../app/(tabs)/(home)/wall/align';
import OverlayRoute from '../../app/(tabs)/(home)/wall/overlay';
import { DataAccessProvider } from '../../services/data-access/data-access-context';
import { fakeReadAccess, syntheticPhoto, syntheticWall } from '../../test-support/fake-read-access';

// Expo Router's test library replaces Reanimated, which the gestures of these views need.
jest.mock('../../features/photo-editor/photo-editor-canvas', () => ({
  PhotoEditorCanvas: () => null,
}));
jest.mock('../../features/overlay/overlay-comparison', () => ({
  OverlayComparison: () => null,
}));

const WALL_ID = '01900000-0000-7000-8000-000000000002';
const SHELL = syntheticPhoto('01900000-0000-7000-8000-0000000000a1', WALL_ID);
const FINISHED = syntheticPhoto('01900000-0000-7000-8000-0000000000a2', WALL_ID, {
  stage: 'finished',
});
const ACCESS = fakeReadAccess({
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
});

const ALIGN = 'Neu ausrichten';
const FINE_TUNE = 'Von Hand feinjustieren';

function Layout() {
  return (
    <DataAccessProvider value={ACCESS}>
      <Stack />
    </DataAccessProvider>
  );
}

describe('the buttons of the overlay that change the alignment', () => {
  it.each([
    [ALIGN, ALIGN, '/wall/align'],
    [FINE_TUNE, FINE_TUNE, '/wall/fine-tune'],
    [ALIGN, FINE_TUNE, '/wall/align'],
    [FINE_TUNE, ALIGN, '/wall/fine-tune'],
  ])('open one screen for "%s" then "%s", and another one later', async (first, second, opened) => {
    const renderedRouter = await renderRouter(
      {
        _layout: Layout,
        index: () => <Text>Wand</Text>,
        'wall/overlay': OverlayRoute,
        'wall/align': AlignRoute,
        // Its photo stack needs Reanimated as well; only the route matters here.
        'wall/fine-tune': () => <Text>Feinjustieren</Text>,
      },
      { initialUrl: `/wall/overlay?wallId=${WALL_ID}` },
    );
    const firstButton = screen.getByRole('button', { name: first });
    const secondButton = screen.getByRole('button', { name: second });
    // Both taps before the next render.
    await act(() => {
      firstButton.props.onClick({ stopPropagation: () => undefined });
      secondButton.props.onClick({ stopPropagation: () => undefined });
    });
    expect(renderedRouter.getPathname()).toBe(opened);

    // One step back: no second screen below the first one.
    await act(() => router.back());
    expect(renderedRouter.getPathname()).toBe('/wall/overlay');

    await fireEvent.press(screen.getByRole('button', { name: first }));
    expect(renderedRouter.getPathname()).toBe(opened);
  });
});
