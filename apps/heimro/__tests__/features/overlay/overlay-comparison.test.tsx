// The comparison of the overlay screen (#253), rendered through `OverlayScreen`: the opacity slider
// and the divider by drag, tap and screen reader, the stored alignment applied and read again on
// return, unturned photos without one, a photo without a valid size, an unreadable file, and that
// nothing is written. Gestures are driven with the gesture handler's `fireGestureHandler`.
// Synthetic data only.
import { describe, expect, it, jest } from '@jest/globals';
import type { Photo, PhotoAlignment } from '@nordbrise/home-core';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { StyleSheet, type ViewStyle } from 'react-native';
import { State } from 'react-native-gesture-handler';
import { fireGestureHandler, getByGestureTestId } from 'react-native-gesture-handler/jest-utils';

import { COMPARISON_TEST_IDS } from '../../../features/overlay/overlay-comparison';
import { OverlayScreen } from '../../../features/overlay/overlay-screen';
import type { DataAccess } from '../../../services/data-access/data-access';
import { DataAccessProvider } from '../../../services/data-access/data-access-context';
import type { Repositories } from '../../../services/data-access/guarded-repositories';
import type { ResolveStoredFileUri } from '../../../services/files/stored-file-uri';
import { refocus } from '../../../test-support/fake-focus';
import {
  fakeReadAccess,
  syntheticPhoto,
  syntheticWall,
} from '../../../test-support/fake-read-access';

jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), dismissTo: jest.fn() },
  useFocusEffect: jest.requireActual<typeof import('../../../test-support/fake-focus')>(
    '../../../test-support/fake-focus',
  ).fakeUseFocusEffect,
}));

const WALL_ID = '01900000-0000-7000-8000-000000000002';
const WALL = syntheticWall(WALL_ID, '01900000-0000-7000-8000-000000000001', 'Nordwand');
// 22.11.2025 and 24.11.2025, 12:00 UTC; both 1600 × 1200 px.
const SHELL = syntheticPhoto('01900000-0000-7000-8000-0000000000a1', WALL_ID, {
  takenAt: 1_763_812_800_000,
});
const FINISHED = syntheticPhoto('01900000-0000-7000-8000-0000000000a3', WALL_ID, {
  stage: 'finished',
  takenAt: 1_763_985_600_000,
});

const ALIGNMENT: PhotoAlignment = {
  id: '01900000-0000-7000-8000-0000000000e1',
  basePhotoId: FINISHED.id,
  overlayPhotoId: SHELL.id,
  // No turn and half the size, a quarter in: the overlay lies in the middle of the base photo.
  transform: { tx: 0.25, ty: 0.25, scale: 0.5, rotation: 0 },
  controlPoints: [
    { base: { x: 0.25, y: 0.25 }, overlay: { x: 0, y: 0 } },
    { base: { x: 0.75, y: 0.75 }, overlay: { x: 1, y: 1 } },
  ],
  errorPx: 0,
  createdAt: 1,
  updatedAt: 1,
  deletedAt: null,
};

const FRAME = { width: 400, height: 300 };
const UNALIGNED = { left: 0, top: 0, width: 400, height: 300, transform: [{ rotate: '0deg' }] };

const resolveUri: ResolveStoredFileUri = (filePath) => `file:///document/data/files/${filePath}`;

function accessOver(
  alignments: () => readonly PhotoAlignment[] = () => [],
  photos: readonly Photo[] = [SHELL, FINISHED],
): DataAccess {
  const access = fakeReadAccess({ walls: [WALL], photos });
  if (access.kind !== 'ready') throw new Error('expected a ready access');
  const getByPair: Repositories['photoAlignment']['getByPair'] = (baseId, overlayId) =>
    alignments().find(
      (alignment) => alignment.basePhotoId === baseId && alignment.overlayPhotoId === overlayId,
    ) ?? null;
  return {
    ...access,
    repositories: {
      ...access.repositories,
      photoAlignment: { ...access.repositories.photoAlignment, getByPair },
    },
  };
}

async function renderScreen(access: DataAccess = accessOver(), resolve = resolveUri) {
  await render(
    <DataAccessProvider value={access}>
      <OverlayScreen wallId={WALL_ID} resolveUri={resolve} />
    </DataAccessProvider>,
  );
}

async function layOut(testID: string, layout: { width: number; height: number }) {
  await fireEvent(screen.getByTestId(testID), 'layout', {
    nativeEvent: { layout: { x: 0, y: 0, ...layout } },
  });
}

/** Renders and lays out the frame, and the slider with its 200 points between the insets. */
async function renderLaidOut(access?: DataAccess) {
  await renderScreen(access);
  await layOut(COMPARISON_TEST_IDS.frame, FRAME);
  await layOut(COMPARISON_TEST_IDS.opacity, { width: 228, height: 48 });
}

async function chooseSwipe() {
  await fireEvent.press(screen.getByRole('tab', { name: 'Wischvergleich' }));
  await layOut(COMPARISON_TEST_IDS.divider, FRAME);
}

async function drag(testID: string, from: number, to: number) {
  await act(() => {
    fireGestureHandler(getByGestureTestId(`${testID}-pan`), [
      { state: State.BEGAN, x: from },
      { state: State.ACTIVE, x: from },
      { state: State.ACTIVE, x: to },
      { state: State.END, x: to },
    ]);
  });
}

async function tapAt(testID: string, x: number) {
  await act(() => {
    fireGestureHandler(getByGestureTestId(`${testID}-tap`), [
      { state: State.BEGAN, x },
      { state: State.ACTIVE, x },
      { state: State.END, x },
    ]);
  });
}

async function readerAction(testID: string, actionName: string) {
  await fireEvent(screen.getByTestId(testID), 'accessibilityAction', {
    nativeEvent: { actionName },
  });
}

function styleOf(testID: string): ViewStyle {
  return StyleSheet.flatten(screen.getByTestId(testID).props.style as ViewStyle) ?? {};
}

function percentOf(testID: string): unknown {
  return screen.getByTestId(testID).props.accessibilityValue;
}

describe('opacity', () => {
  it('starts half transparent and follows the finger from 0 to 100 percent', async () => {
    await renderLaidOut();

    expect(styleOf(COMPARISON_TEST_IDS.overlay).opacity).toBe(0.5);
    expect(styleOf(COMPARISON_TEST_IDS.base).opacity).toBe(1);

    await drag(COMPARISON_TEST_IDS.opacity, 114, 64);
    expect(styleOf(COMPARISON_TEST_IDS.overlay).opacity).toBe(0.25);
    expect(screen.getByText('Deckkraft des Überlagerungsfotos: 25 %')).toBeOnTheScreen();

    await drag(COMPARISON_TEST_IDS.opacity, 64, -40);
    expect(styleOf(COMPARISON_TEST_IDS.overlay).opacity).toBe(0);

    await tapAt(COMPARISON_TEST_IDS.opacity, 228);
    expect(styleOf(COMPARISON_TEST_IDS.overlay).opacity).toBe(1);
    // The base photo below is never faded, and the overlay is not cut off.
    expect(styleOf(COMPARISON_TEST_IDS.base).opacity).toBe(1);
    expect(styleOf(COMPARISON_TEST_IDS.clip).width).toBe(400);
  });

  it('is an adjustable control for a screen reader, in steps within 0 and 100', async () => {
    await renderLaidOut();
    const slider = screen.getByRole('adjustable', { name: 'Deckkraft des Überlagerungsfotos' });
    expect(slider.props.accessibilityValue).toEqual({ min: 0, max: 100, now: 50, text: '50 %' });

    await readerAction(COMPARISON_TEST_IDS.opacity, 'increment');
    expect(styleOf(COMPARISON_TEST_IDS.overlay).opacity).toBe(0.6);
    for (let press = 0; press < 7; press += 1) {
      await readerAction(COMPARISON_TEST_IDS.opacity, 'decrement');
    }
    expect(percentOf(COMPARISON_TEST_IDS.opacity)).toMatchObject({ now: 0, text: '0 %' });
  });

  it('ignores a touch before the layout', async () => {
    await renderScreen();
    await tapAt(COMPARISON_TEST_IDS.opacity, 100);
    expect(percentOf(COMPARISON_TEST_IDS.opacity)).toMatchObject({ now: 50 });
  });
});

describe('swipe comparison', () => {
  it('shows the full overlay left of a divider the user drags', async () => {
    await renderLaidOut();
    expect(screen.queryByTestId(COMPARISON_TEST_IDS.divider)).toBeNull();
    expect(screen.getByRole('tab', { name: 'Deckkraft' })).toBeSelected();

    await chooseSwipe();

    expect(screen.getByRole('tab', { name: 'Wischvergleich' })).toBeSelected();
    expect(screen.queryByTestId(COMPARISON_TEST_IDS.opacity)).toBeNull();
    expect(styleOf(COMPARISON_TEST_IDS.overlay).opacity).toBe(1);
    expect(styleOf(COMPARISON_TEST_IDS.clip).width).toBe(200);

    await drag(COMPARISON_TEST_IDS.divider, 200, 100);
    expect(styleOf(COMPARISON_TEST_IDS.clip).width).toBe(100);
    // The overlay photo stays in its place; only the part that shows changes.
    expect(styleOf(COMPARISON_TEST_IDS.overlay)).toMatchObject(UNALIGNED);
  });

  it('moves the divider with a screen reader', async () => {
    await renderLaidOut();
    await chooseSwipe();
    expect(
      screen.getByRole('adjustable', {
        name: 'Trennlinie: links das Überlagerungsfoto, rechts das Basisfoto',
      }),
    ).toBeOnTheScreen();

    await readerAction(COMPARISON_TEST_IDS.divider, 'decrement');
    expect(percentOf(COMPARISON_TEST_IDS.divider)).toMatchObject({ now: 40, text: '40 %' });
    expect(styleOf(COMPARISON_TEST_IDS.clip).width).toBe(160);
  });

  it('keeps opacity and divider when switching and when swapping the photos', async () => {
    await renderLaidOut();
    await tapAt(COMPARISON_TEST_IDS.opacity, 54);
    await chooseSwipe();
    await tapAt(COMPARISON_TEST_IDS.divider, 300);

    await fireEvent.press(screen.getByRole('button', { name: 'Fotos tauschen' }));
    expect(percentOf(COMPARISON_TEST_IDS.divider)).toMatchObject({ now: 75 });

    await fireEvent.press(screen.getByRole('tab', { name: 'Deckkraft' }));
    expect(percentOf(COMPARISON_TEST_IDS.opacity)).toMatchObject({ now: 20 });
  });
});

describe('alignment', () => {
  it('shows the photos unturned on each other without a stored alignment', async () => {
    await renderLaidOut();

    expect(styleOf(COMPARISON_TEST_IDS.base)).toMatchObject(UNALIGNED);
    expect(styleOf(COMPARISON_TEST_IDS.overlay)).toMatchObject(UNALIGNED);
    expect(
      screen.getByRole('image', {
        name: 'Basisfoto: Foto vom 24.11.2025, Fertig. Darüber das Überlagerungsfoto: Foto vom 22.11.2025, Rohbau.',
      }),
    ).toBeOnTheScreen();
  });

  it('puts the overlay where the stored alignment says, only for that order of the pair', async () => {
    const turned = { ...ALIGNMENT, transform: { ...ALIGNMENT.transform, rotation: -30 } };
    await renderLaidOut(accessOver(() => [turned]));

    expect(styleOf(COMPARISON_TEST_IDS.base)).toMatchObject(UNALIGNED);
    expect(styleOf(COMPARISON_TEST_IDS.overlay)).toMatchObject({
      width: 200,
      height: 150,
      transform: [{ rotate: '-30deg' }],
    });

    await fireEvent.press(screen.getByRole('button', { name: 'Fotos tauschen' }));
    await layOut(COMPARISON_TEST_IDS.frame, FRAME);
    expect(styleOf(COMPARISON_TEST_IDS.overlay)).toMatchObject(UNALIGNED);
  });

  it('shows an alignment saved on another screen when the user comes back', async () => {
    let alignments: readonly PhotoAlignment[] = [];
    await renderLaidOut(accessOver(() => alignments));
    expect(styleOf(COMPARISON_TEST_IDS.overlay)).toMatchObject(UNALIGNED);

    alignments = [ALIGNMENT];
    await refocus();

    expect(styleOf(COMPARISON_TEST_IDS.overlay)).toMatchObject({
      left: 100,
      top: 75,
      width: 200,
      height: 150,
    });
    expect(
      screen.getByText('Für diese beiden Fotos ist eine Ausrichtung gespeichert und geladen.'),
    ).toBeOnTheScreen();
  });

  it('does not use the alignment when a photo has no valid size, and says so', async () => {
    await renderLaidOut(accessOver(() => [ALIGNMENT], [{ ...SHELL, widthPx: 0 }, FINISHED]));

    expect(styleOf(COMPARISON_TEST_IDS.overlay)).toMatchObject(UNALIGNED);
    expect(
      screen.getByText(
        'Heimro kann die gespeicherte Ausrichtung nicht verwenden, weil zu einem der beiden Fotos keine gültige Größe gespeichert ist. Die Fotos liegen deshalb ohne Ausrichtung übereinander. Ein anderes Foto wählen.',
      ),
    ).toBeOnTheScreen();
  });
});

describe('unreadable files', () => {
  it.each([
    [COMPARISON_TEST_IDS.base, 'Basisfoto kann nicht angezeigt werden'],
    [COMPARISON_TEST_IDS.overlay, 'Überlagerungsfoto kann nicht angezeigt werden'],
  ])('explains a file that does not load and loads it again (%s)', async (testID, title) => {
    await renderLaidOut();
    await fireEvent(screen.getByTestId(testID), 'error');

    expect(screen.getByText(title)).toBeOnTheScreen();
    expect(screen.queryByTestId(COMPARISON_TEST_IDS.frame)).toBeNull();

    await fireEvent.press(screen.getByRole('button', { name: 'Erneut versuchen' }));
    expect(screen.getByTestId(testID)).toBeOnTheScreen();
    expect(screen.queryByText(title)).toBeNull();
  });

  it.each([
    [FINISHED, 'Basisfoto kann nicht angezeigt werden'],
    [SHELL, 'Überlagerungsfoto kann nicht angezeigt werden'],
  ])('offers no retry for a photo without a valid path', async (photo, title) => {
    await renderScreen(accessOver(), (path) => (path === photo.filePath ? null : resolveUri(path)));

    expect(screen.getByText(title)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Erneut versuchen' })).toBeNull();
  });
});

describe('data', () => {
  it('only reads, whatever the user does in the comparison', async () => {
    const access = accessOver(() => [ALIGNMENT]);
    if (access.kind !== 'ready') throw new Error('expected a ready access');
    const called = new Set<string>();
    // Every access to a repository method is recorded, also one the fake does not have.
    const recorded = Object.fromEntries(
      Object.entries(access.repositories).map(([name, repository]) => [
        name,
        new Proxy(repository as object, {
          get(target, method, receiver) {
            called.add(`${name}.${String(method)}`);
            return Reflect.get(target, method, receiver) as unknown;
          },
        }),
      ]),
    ) as unknown as Repositories;
    const newId = jest.fn(access.newId);
    await renderLaidOut({ ...access, repositories: recorded, newId });

    await drag(COMPARISON_TEST_IDS.opacity, 114, 20);
    await readerAction(COMPARISON_TEST_IDS.opacity, 'increment');
    await chooseSwipe();
    await drag(COMPARISON_TEST_IDS.divider, 200, 390);
    await readerAction(COMPARISON_TEST_IDS.divider, 'decrement');
    await fireEvent.press(screen.getByRole('button', { name: 'Fotos tauschen' }));
    await refocus();

    expect([...called].sort()).toEqual([
      'hint.isSeen',
      'photo.listByWall',
      'photoAlignment.getByPair',
      'wall.findById',
    ]);
    expect(newId).not.toHaveBeenCalled();
  });
});
