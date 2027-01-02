// The photo editor (#219) without a navigator: reads come from the in-memory fake
// (`fakeReadAccess`), closing is checked as the call of `router.back`, gestures are driven with
// the gesture handler's own `fireGestureHandler`. Here: loading a photo with its markings, the
// legend, broken markings, a missing photo or file, a failed read, and that photo and markings
// share one transform at every zoom while sizes follow the zoom. Synthetic data only.
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { DatabaseError, type Annotation } from '@nordbrise/home-core';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';
import { StyleSheet } from 'react-native';
import { State } from 'react-native-gesture-handler';
import { fireGestureHandler, getByGestureTestId } from 'react-native-gesture-handler/jest-utils';

import {
  EDITOR_CONTENT_TEST_ID,
  EDITOR_GESTURE_IDS,
  EDITOR_IMAGE_TEST_ID,
} from '../../../features/photo-editor/photo-editor-canvas';
import {
  findPhotoMarkings,
  photoEditorHref,
  PhotoEditorScreen,
} from '../../../features/photo-editor/photo-editor-screen';
import {
  LINE_WIDTH_PT,
  MARKING_LAYER_TEST_ID,
  markingTestId,
} from '../../../features/photo-editor/marking-layer';
import { UTILITY_COLORS } from '../../../features/photo-editor/utility-colors';
import type { DataAccess } from '../../../services/data-access/data-access';
import { DataAccessProvider } from '../../../services/data-access/data-access-context';
import type { Repositories } from '../../../services/data-access/guarded-repositories';
import {
  fakeReadAccess,
  syntheticAnnotation,
  syntheticPhoto,
  type FakeAnnotationEntry,
} from '../../../test-support/fake-read-access';

jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), dismissTo: jest.fn(), setParams: jest.fn() },
  useFocusEffect: jest.requireActual<typeof import('../../../test-support/fake-focus')>(
    '../../../test-support/fake-focus',
  ).fakeUseFocusEffect,
}));

// The shape elements as plain host elements that keep their props as given, so the test reads the
// coordinates and sizes the layer passes in, not the library's native encoding of them. That the
// real library renders the layer is checked in `marking-layer.test.tsx`.
jest.mock('react-native-svg', () => {
  const { createElement } = jest.requireActual<typeof import('react')>('react');
  const host =
    (name: string) =>
    (props: Record<string, unknown>): unknown =>
      createElement(name, props);
  return {
    Svg: host('Svg'),
    G: host('G'),
    Line: host('Line'),
    Polyline: host('Polyline'),
    Circle: host('Circle'),
  };
});

const WALL_ID = '01900000-0000-7000-8000-000000000002';
const MISSING_ID = '01900000-0000-7000-8000-0000000000ff';

// 22.11.2025, 12:00 UTC.
const DAY_ONE = 1_763_812_800_000;

// 1600 × 1200 px: on the 400 × 800 frame it fills the width, 300 pt high, 250 pt from the top.
const PHOTO = syntheticPhoto('01900000-0000-7000-8000-0000000000a1', WALL_ID, {
  stage: 'before_plaster',
  takenAt: DAY_ONE,
});
const BARE_PHOTO = syntheticPhoto('01900000-0000-7000-8000-0000000000a2', WALL_ID);

const POWER_LINE = syntheticAnnotation('01900000-0000-7000-8000-0000000000b1', PHOTO.id);
const HEATING_PIPE = syntheticAnnotation('01900000-0000-7000-8000-0000000000b2', PHOTO.id, {
  kind: 'polyline',
  utilityType: 'heating',
  points: [
    { x: 0.1, y: 0.9 },
    { x: 0.1, y: 0.2 },
    { x: 0.8, y: 0.2 },
  ],
});
const SOCKET = syntheticAnnotation('01900000-0000-7000-8000-0000000000b3', PHOTO.id, {
  kind: 'point',
  points: [{ x: 0.25, y: 0.75 }],
});
const OTHER_PHOTO_LINE = syntheticAnnotation(
  '01900000-0000-7000-8000-0000000000b4',
  BARE_PHOTO.id,
  {
    utilityType: 'gas',
  },
);

function valid(annotation: Annotation): FakeAnnotationEntry {
  return { status: 'valid', annotation };
}

const BROKEN: FakeAnnotationEntry = {
  status: 'invalid',
  id: '01900000-0000-7000-8000-0000000000b5',
  kind: 'line',
  reason: 'invalid-format',
  photoId: PHOTO.id,
};

const ENTRIES: readonly FakeAnnotationEntry[] = [
  valid(POWER_LINE),
  valid(HEATING_PIPE),
  valid(SOCKET),
  valid(OTHER_PHOTO_LINE),
];

/** The drawing layer is hidden from screen readers (the legend names it), so queries include it. */
const HIDDEN = { includeHiddenElements: true } as const;

/** A URI per stored path, as the device would give one. */
const resolveUri = (filePath: string): string | null => `file:///document/data/files/${filePath}`;

async function renderEditor(
  photoId: string,
  options: {
    access?: DataAccess;
    annotations?: readonly FakeAnnotationEntry[];
    resolve?: (filePath: string) => string | null;
  } = {},
) {
  const access =
    options.access ??
    fakeReadAccess({ photos: [PHOTO, BARE_PHOTO], annotations: options.annotations ?? ENTRIES });
  await render(
    <DataAccessProvider value={access}>
      <PhotoEditorScreen photoId={photoId} resolveUri={options.resolve ?? resolveUri} />
    </DataAccessProvider>,
  );
}

/** Lays the photo's frame out at 400 × 800, as the device would. */
async function layOut() {
  await fireEvent(screen.getByTestId(EDITOR_CONTENT_TEST_ID).parent as never, 'layout', {
    nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 800 } },
  });
}

/** The scale and offsets of the view that photo and markings share, as rendered now. */
function sharedTransform(): { scale: number; x: number; y: number } {
  const style = StyleSheet.flatten(screen.getByTestId(EDITOR_CONTENT_TEST_ID).props.style) as {
    transform?: readonly Record<string, number>[];
  };
  const entries = Object.assign({}, ...(style.transform ?? [])) as Record<string, number>;
  return { scale: entries.scale ?? 1, x: entries.translateX ?? 0, y: entries.translateY ?? 0 };
}

/** Where the element `testID` is laid out inside the shared view. */
function placement(testID: string) {
  const element = screen.getByTestId(testID, HIDDEN);
  const style = StyleSheet.flatten(element.props.style) as Record<string, unknown>;
  const width: unknown = element.props.width ?? style.width;
  const height: unknown = element.props.height ?? style.height;
  return { left: style.left, top: style.top, width, height };
}

/** A rendered element as far as these tests walk it. */
interface Node {
  readonly props: Record<string, unknown>;
  readonly children: readonly (Node | string)[];
}

/** Every element below `node`, depth first. */
function descendants(node: Node): Node[] {
  return node.children.flatMap((child) =>
    typeof child === 'string' ? [] : [child, ...descendants(child)],
  );
}

/** The props of every element below the marking `id` that has `name` as a prop. */
function shapeProps(id: string, name: string): Record<string, unknown>[] {
  const group = screen.getByTestId(markingTestId(id), HIDDEN) as unknown as Node;
  return descendants(group)
    .filter((node) => name in node.props)
    .map((node) => node.props);
}

/** The stroke widths of the visible (coloured) part of marking `id`. */
function strokeWidthOf(id: string, color: string): number {
  const coloured = shapeProps(id, 'stroke').find((props) => props.stroke === color);
  return Number(coloured?.strokeWidth);
}

async function pinch(scale: number) {
  await act(() => {
    fireGestureHandler(getByGestureTestId(EDITOR_GESTURE_IDS.pinch), [
      { state: State.BEGAN, scale: 1 },
      { state: State.ACTIVE, scale: 1 },
      { state: State.ACTIVE, scale },
      { state: State.END, scale },
    ]);
  });
}

async function pan(translationX: number, translationY: number) {
  await act(() => {
    fireGestureHandler(getByGestureTestId(EDITOR_GESTURE_IDS.pan), [
      { state: State.BEGAN, translationX: 0, translationY: 0 },
      { state: State.ACTIVE, translationX: 0, translationY: 0 },
      { state: State.ACTIVE, translationX, translationY },
      { state: State.END, translationX, translationY },
    ]);
  });
}

async function doubleTap() {
  await act(() => {
    fireGestureHandler(getByGestureTestId(EDITOR_GESTURE_IDS.doubleTap), [
      { state: State.BEGAN },
      { state: State.ACTIVE },
      { state: State.END },
    ]);
  });
}

describe('photoEditorHref', () => {
  it('leads to the editor route with the photo ID', () => {
    expect(photoEditorHref(PHOTO.id)).toEqual({
      pathname: '/photo/markings',
      params: { photoId: PHOTO.id },
    });
  });
});

describe('findPhotoMarkings', () => {
  it('reads the photo with its valid markings in stored order and counts broken ones', () => {
    const access = fakeReadAccess({
      photos: [PHOTO],
      annotations: [valid(POWER_LINE), BROKEN, valid(SOCKET)],
    });
    if (access.kind !== 'ready') throw new Error('expected a ready access');

    const found = findPhotoMarkings(access.repositories, PHOTO.id);

    expect(found?.photo).toBe(PHOTO);
    expect(found?.markings).toEqual([POWER_LINE, SOCKET]);
    expect(found?.invalidCount).toBe(1);
  });

  it('finds nothing for a photo that is missing or in the trash, and reads no markings', () => {
    const listByPhoto = jest.fn(() => []);
    const repositories = {
      photo: { findById: () => null },
      annotation: { listByPhoto },
    } as unknown as Repositories;

    expect(findPhotoMarkings(repositories, MISSING_ID)).toBeNull();
    expect(listByPhoto).not.toHaveBeenCalled();
  });

  it('finds nothing for a label photo, which gets no markings (ADR-0062)', () => {
    const access = fakeReadAccess({ photos: [{ ...PHOTO, stage: 'label' }] });
    if (access.kind !== 'ready') throw new Error('expected a ready access');

    expect(findPhotoMarkings(access.repositories, PHOTO.id)).toBeNull();
  });
});

describe('PhotoEditorScreen', () => {
  beforeEach(() => {
    jest.mocked(router.back).mockClear();
  });

  it('loads the photo file and draws its markings over exactly the photo', async () => {
    await renderEditor(PHOTO.id);
    await layOut();

    const image = screen.getByTestId(EDITOR_IMAGE_TEST_ID);
    expect(image.props.source).toEqual({ uri: `file:///document/data/files/${PHOTO.filePath}` });
    expect(
      screen.getByRole('image', {
        name: 'Foto vom 22.11.2025, Vor dem Verputzen, mit seinen Markierungen',
      }),
    ).toBeOnTheScreen();

    // The layer covers the photo's box and spans the file in pixels.
    const box = { left: 0, top: 250, width: 400, height: 300 };
    expect(placement(EDITOR_IMAGE_TEST_ID)).toEqual(box);
    expect(placement(MARKING_LAYER_TEST_ID)).toEqual(box);
    expect(screen.getByTestId(MARKING_LAYER_TEST_ID, HIDDEN).props.viewBox).toBe('0 0 1600 1200');

    // Only the markings of this photo, each in photo pixels.
    expect(screen.queryByTestId(markingTestId(OTHER_PHOTO_LINE.id), HIDDEN)).toBeNull();
    expect(shapeProps(POWER_LINE.id, 'x1')).toContainEqual(
      expect.objectContaining({ x1: 0, y1: 600, x2: 1600, y2: 600, stroke: UTILITY_COLORS.power }),
    );
    expect(shapeProps(HEATING_PIPE.id, 'points')).toContainEqual(
      expect.objectContaining({
        points: '160,1080 160,240 1280,240',
        stroke: UTILITY_COLORS.heating,
      }),
    );
    expect(shapeProps(SOCKET.id, 'cx')).toContainEqual(
      expect.objectContaining({ cx: 400, cy: 900, fill: UTILITY_COLORS.power }),
    );
  });

  it('names every utility drawn with its label and number, not by colour alone', async () => {
    await renderEditor(PHOTO.id);

    expect(screen.getByText('Leitungen auf diesem Foto')).toBeOnTheScreen();
    expect(screen.getByText('Strom: 2 Markierungen')).toBeOnTheScreen();
    expect(screen.getByText('Heizung: 1 Markierung')).toBeOnTheScreen();
    // "Gas" alone is an option of the drawing tools (#220), not a legend entry.
    expect(screen.queryByText(/Gas:/)).toBeNull();
  });

  it('says so when nothing is drawn on the photo', async () => {
    await renderEditor(BARE_PHOTO.id, { annotations: [] });
    await layOut();

    expect(screen.getByText('Auf diesem Foto ist noch nichts eingezeichnet.')).toBeOnTheScreen();
    expect(screen.getByTestId(EDITOR_IMAGE_TEST_ID)).toBeOnTheScreen();
  });

  it('draws no broken marking and says how many there are', async () => {
    await renderEditor(PHOTO.id, {
      annotations: [valid(POWER_LINE), BROKEN, { ...BROKEN, id: MISSING_ID }],
    });
    await layOut();

    expect(screen.getByTestId(markingTestId(POWER_LINE.id), HIDDEN)).toBeOnTheScreen();
    expect(screen.queryByTestId(markingTestId(BROKEN.id), HIDDEN)).toBeNull();
    expect(
      screen.getByText(
        '2 Markierungen auf diesem Foto sind beschädigt und werden nicht angezeigt. Das Foto und die anderen Markierungen sind unverändert. Ein Neustart von Heimro kann helfen. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann Heimro ganz schließen und wieder öffnen. Bleibt der Hinweis, den Support kontaktieren.',
      ),
    ).toBeOnTheScreen();
  });

  it('keeps photo and markings in one view that pinch, pan and double tap move together', async () => {
    await renderEditor(PHOTO.id);
    await layOut();
    const content = screen.getByTestId(EDITOR_CONTENT_TEST_ID);
    // Both are children of the transformed view; neither has a transform of its own.
    expect(screen.getByTestId(EDITOR_IMAGE_TEST_ID).parent).toBe(content);
    expect(screen.getByTestId(MARKING_LAYER_TEST_ID, HIDDEN).parent).toBe(content);

    await pinch(3);
    expect(sharedTransform()).toEqual({ scale: 3, x: 0, y: 0 });

    await pan(500, -2000);
    // At 3× the 400 × 800 frame lets the photo move 400 pt sideways and 800 pt up or down.
    expect(sharedTransform()).toEqual({ scale: 3, x: 400, y: -800 });

    await doubleTap();
    expect(sharedTransform()).toEqual({ scale: 1, x: 0, y: 0 });
  });

  it('zooms at most five times', async () => {
    await renderEditor(PHOTO.id);
    await layOut();

    await pinch(9);

    expect(sharedTransform().scale).toBe(5);
  });

  it('keeps lines as wide on screen when a zoom ends', async () => {
    await renderEditor(PHOTO.id);
    await layOut();
    // 1600 px shown 400 pt wide: 4 px per point.
    expect(strokeWidthOf(POWER_LINE.id, UTILITY_COLORS.power)).toBe(LINE_WIDTH_PT * 4);

    await pinch(4);
    expect(strokeWidthOf(POWER_LINE.id, UTILITY_COLORS.power)).toBe(LINE_WIDTH_PT);

    await doubleTap();
    expect(strokeWidthOf(POWER_LINE.id, UTILITY_COLORS.power)).toBe(LINE_WIDTH_PT * 4);
  });

  it('draws nothing before the frame is laid out', async () => {
    await renderEditor(PHOTO.id);

    expect(screen.queryByTestId(EDITOR_IMAGE_TEST_ID)).toBeNull();
    expect(screen.queryByTestId(MARKING_LAYER_TEST_ID, HIDDEN)).toBeNull();
  });

  it('closes with "Schließen"', async () => {
    await renderEditor(PHOTO.id);

    await fireEvent.press(screen.getByRole('button', { name: 'Schließen' }));

    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('explains a photo file that fails to load and loads it again on retry', async () => {
    await renderEditor(PHOTO.id);
    await layOut();

    await fireEvent(screen.getByTestId(EDITOR_IMAGE_TEST_ID), 'error');

    expect(screen.getByText('Foto kann nicht angezeigt werden')).toBeOnTheScreen();
    expect(screen.queryByTestId(MARKING_LAYER_TEST_ID, HIDDEN)).toBeNull();
    // The legend stays: the markings are still stored.
    expect(screen.getByText('Strom: 2 Markierungen')).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Erneut versuchen' }));
    await layOut();

    expect(screen.getByTestId(EDITOR_IMAGE_TEST_ID)).toBeOnTheScreen();
  });

  it('offers no retry when the stored path names no file', async () => {
    await renderEditor(PHOTO.id, { resolve: () => null });

    expect(screen.getByText('Foto kann nicht angezeigt werden')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Erneut versuchen' })).toBeNull();
  });

  it('shows "Foto nicht gefunden" for a photo that is gone', async () => {
    await renderEditor(MISSING_ID);

    expect(screen.getByText('Foto nicht gefunden')).toBeOnTheScreen();
  });

  it('explains a failed read of the markings instead of showing the photo without them', async () => {
    const access = fakeReadAccess({ photos: [PHOTO] });
    if (access.kind !== 'ready') throw new Error('expected a ready access');
    const failing: DataAccess = {
      ...access,
      repositories: {
        ...access.repositories,
        annotation: {
          listByPhoto: () => {
            throw new DatabaseError({ code: 'read-failed', entity: 'annotation' });
          },
        },
      } as unknown as Repositories,
    };

    await renderEditor(PHOTO.id, { access: failing });

    expect(screen.queryByTestId(EDITOR_CONTENT_TEST_ID)).toBeNull();
    expect(screen.getByRole('button', { name: 'Zu Home' })).toBeOnTheScreen();
  });
});
