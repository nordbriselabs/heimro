// Showing and hiding the layers of the photo editor (#225) without a navigator: the repositories are
// an in-memory store that records every call made to it, taps and drags are driven with the gesture
// handler's own `fireGestureHandler`. Here: one switch per utility, a hidden marking neither drawn
// nor selectable, a switch that writes nothing to the database, the switches waiting while a move
// or a distance waits, and a stroke saved in a hidden utility showing its layer again. Synthetic
// data only.
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  DatabaseError,
  type Annotation,
  type AnnotationInput,
  type AnnotationPatch,
  type EntityId,
} from '@nordbrise/home-core';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { State } from 'react-native-gesture-handler';
import { fireGestureHandler, getByGestureTestId } from 'react-native-gesture-handler/jest-utils';

import {
  SELECTED_OUTLINE_COLOR,
  markingTestId,
} from '../../../features/photo-editor/marking-layer';
import {
  EDITOR_CONTENT_TEST_ID,
  EDITOR_GESTURE_IDS,
} from '../../../features/photo-editor/photo-editor-canvas';
import { PhotoEditorScreen } from '../../../features/photo-editor/photo-editor-screen';
import type { ReadyDataAccess } from '../../../services/data-access/data-access';
import { DataAccessProvider } from '../../../services/data-access/data-access-context';
import type { Repositories } from '../../../services/data-access/guarded-repositories';
import { syntheticAnnotation, syntheticPhoto } from '../../../test-support/fake-read-access';

jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), dismissTo: jest.fn(), setParams: jest.fn() },
  useFocusEffect: jest.requireActual<typeof import('../../../test-support/fake-focus')>(
    '../../../test-support/fake-focus',
  ).fakeUseFocusEffect,
}));

// The shape elements as plain host elements that keep their props, as in
// `photo-editor-screen.test.tsx`.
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

// 1600 × 1200 px: on the 400 × 800 frame it fills the width, 300 pt high, 250 pt from the top.
const PHOTO = syntheticPhoto('01900000-0000-7000-8000-0000000000a1', WALL_ID);
// Across the middle of the photo: y = 400 pt on the screen.
const POWER_LINE = syntheticAnnotation('01900000-0000-7000-8000-0000000000b1', PHOTO.id);
// At (200, 325) pt.
const GAS_VALVE = syntheticAnnotation('01900000-0000-7000-8000-0000000000b2', PHOTO.id, {
  kind: 'point',
  utilityType: 'gas',
  points: [{ x: 0.5, y: 0.25 }],
  label: 'Ventil',
});

const UTILITY_LABELS = [
  'Strom',
  'Kaltwasser',
  'Warmwasser',
  'Heizung',
  'Abwasser',
  'Netzwerk',
  'Gas',
  'Sonstige',
] as const;

/** The drawing layer is hidden from screen readers, so queries include it. */
const HIDDEN = { includeHiddenElements: true } as const;

const resolveUri = (filePath: string): string | null => `file:///document/data/files/${filePath}`;

const WRITE_FAILED = new DatabaseError({
  code: 'write-failed',
  entity: 'annotation',
  step: 'statement',
  reason: 'error',
});
const MEASUREMENT_WRITE_FAILED = new DatabaseError({
  code: 'write-failed',
  entity: 'measurement',
  step: 'statement',
  reason: 'error',
});

/**
 * A store of markings over `PHOTO` that records every repository call as `entity.method`, so a
 * test sees any read or write the editor makes.
 */
function fakeRecordingStore(initial: readonly Annotation[]) {
  const stored: Annotation[] = [...initial];
  const calls: string[] = [];
  const failUpdates: unknown[] = [];
  const failCreates: unknown[] = [];
  let nextId = 0;

  const record =
    <A extends unknown[], R>(name: string, method: (...args: A) => R) =>
    (...args: A): R => {
      calls.push(name);
      return method(...args);
    };

  const repositories = {
    photo: {
      findById: record('photo.findById', (id: EntityId) => (id === PHOTO.id ? PHOTO : null)),
    },
    annotation: {
      listByPhoto: record('annotation.listByPhoto', (photoId: EntityId) =>
        stored
          .filter((marking) => marking.photoId === photoId)
          .map((annotation) => ({ status: 'valid' as const, annotation })),
      ),
      create: record('annotation.create', (id: EntityId, input: AnnotationInput) => {
        const annotation = syntheticAnnotation(id, input.photoId, {
          kind: input.kind,
          utilityType: input.utilityType,
          points: input.points,
          label: input.label ?? null,
        });
        stored.push(annotation);
        return { ok: true, value: annotation };
      }),
      update: record('annotation.update', (id: EntityId, patch: AnnotationPatch) => {
        const failure = failUpdates.shift();
        if (failure !== undefined) throw failure;
        const index = stored.findIndex((marking) => marking.id === id);
        const current = stored[index] as Annotation;
        const changed: Annotation = { ...current, points: patch.points ?? current.points };
        stored[index] = changed;
        return { ok: true, value: changed };
      }),
    },
    calibration: { getByPhoto: record('calibration.getByPhoto', () => null) },
    // The notice before the first drawing was confirmed (#286, first-drawing-notice.test.tsx).
    hint: { isSeen: record('hint.isSeen', () => true) },
    // No marking has distances here (#224, photo-editor-distances tests); a new one only fails.
    measurement: {
      listByAnnotation: record('measurement.listByAnnotation', () => []),
      create: record('measurement.create', () => {
        throw failCreates.shift() ?? new Error('only failing distance saves are faked here');
      }),
    },
  };
  const access: ReadyDataAccess = {
    kind: 'ready',
    // Only the listed methods exist; the cast is the point of a partial fake.
    repositories: repositories as unknown as Repositories,
    newId: () => {
      nextId += 1;
      return `01900000-0000-7000-8000-0000000c${String(nextId).padStart(4, '0')}`;
    },
  };
  return {
    access,
    calls,
    stored: () => [...stored],
    failNextUpdate: (error: unknown) => failUpdates.push(error),
    failNextMeasurementCreate: (error: unknown) => failCreates.push(error),
  };
}

let store: ReturnType<typeof fakeRecordingStore>;

async function renderEditor(initial: readonly Annotation[] = [POWER_LINE, GAS_VALVE]) {
  store = fakeRecordingStore(initial);
  await render(
    <DataAccessProvider value={store.access}>
      <PhotoEditorScreen photoId={PHOTO.id} resolveUri={resolveUri} />
    </DataAccessProvider>,
  );
  await fireEvent(screen.getByTestId(EDITOR_CONTENT_TEST_ID).parent as never, 'layout', {
    nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 800 } },
  });
}

/** A single tap at `x`/`y` in the frame. */
async function tap(x: number, y: number) {
  await act(() => {
    fireGestureHandler(getByGestureTestId(EDITOR_GESTURE_IDS.tap), [
      { state: State.BEGAN, x, y },
      { state: State.ACTIVE, x, y },
      { state: State.END, x, y },
    ]);
  });
}

/** A one-finger drag from `x`/`y` by `dx`/`dy`. */
async function drag(x: number, y: number, dx: number, dy: number) {
  await act(() => {
    fireGestureHandler(getByGestureTestId(EDITOR_GESTURE_IDS.pan), [
      { state: State.BEGAN, x, y, translationX: 0, translationY: 0 },
      { state: State.ACTIVE, x, y, translationX: 0, translationY: 0 },
      { state: State.ACTIVE, x: x + dx, y: y + dy, translationX: dx, translationY: dy },
      { state: State.END, x: x + dx, y: y + dy, translationX: dx, translationY: dy },
    ]);
  });
}

async function choose(name: string) {
  await fireEvent.press(screen.getByRole('radio', { name }));
}

/** The layer switch of the utility labelled `name`. */
function layer(name: string) {
  return screen.getByRole('switch', { name });
}

async function toggle(name: string) {
  await fireEvent.press(layer(name));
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

/** Whether the marking `id` is drawn. */
function drawn(id: string): boolean {
  return screen.queryByTestId(markingTestId(id), HIDDEN) !== null;
}

/** Whether the marking `id` is drawn with the white outline of the selection. */
function outlined(id: string): boolean {
  const group = screen.queryByTestId(markingTestId(id), HIDDEN) as unknown as Node | null;
  return group !== null && descendants(group)[0]?.props.stroke === SELECTED_OUTLINE_COLOR;
}

describe('layers in the photo editor', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('offers one switch per utility, named by its label, all shown when the editor opens', async () => {
    await renderEditor();

    expect(screen.getByRole('header', { name: 'Ebenen' })).toBeOnTheScreen();
    expect(screen.getAllByRole('switch')).toHaveLength(UTILITY_LABELS.length);
    for (const name of UTILITY_LABELS) {
      expect(layer(name)).toBeChecked();
      expect(screen.getByText(`${name} (sichtbar)`)).toBeOnTheScreen();
    }
  });

  it('hides and shows the markings of one utility only', async () => {
    await renderEditor();

    await toggle('Strom');

    expect(layer('Strom')).not.toBeChecked();
    expect(screen.getByText('Strom (ausgeblendet)')).toBeOnTheScreen();
    expect(drawn(POWER_LINE.id)).toBe(false);
    expect(drawn(GAS_VALVE.id)).toBe(true);

    await toggle('Gas');
    expect(drawn(GAS_VALVE.id)).toBe(false);

    await toggle('Strom');
    expect(layer('Strom')).toBeChecked();
    expect(drawn(POWER_LINE.id)).toBe(true);
    expect(drawn(GAS_VALVE.id)).toBe(false);
  });

  it('writes nothing and reads nothing anew when a layer switches', async () => {
    await renderEditor();
    const callsBefore = [...store.calls];

    for (const name of UTILITY_LABELS) await toggle(name);
    for (const name of UTILITY_LABELS) await toggle(name);

    expect(store.calls).toEqual(callsBefore);
    expect(store.calls.every((call) => !/create|update/.test(call))).toBe(true);
    expect(store.stored()).toEqual([POWER_LINE, GAS_VALVE]);
  });

  it('does not select a hidden marking, and ends the selection of one whose layer it hides', async () => {
    await renderEditor();
    await choose('Auswählen');

    await tap(200, 410);
    expect(outlined(POWER_LINE.id)).toBe(true);

    await toggle('Strom');
    expect(drawn(POWER_LINE.id)).toBe(false);
    expect(screen.queryByRole('button', { name: 'Markierung löschen' })).toBeNull();

    // A tap where the hidden line lies hits nothing.
    await tap(200, 400);
    expect(screen.queryByRole('button', { name: 'Markierung löschen' })).toBeNull();

    // Shown again, the line is not selected anew.
    await toggle('Strom');
    expect(drawn(POWER_LINE.id)).toBe(true);
    expect(outlined(POWER_LINE.id)).toBe(false);
  });

  it('keeps the selection when another layer is hidden', async () => {
    await renderEditor();
    await choose('Auswählen');
    await tap(200, 410);

    await toggle('Gas');

    expect(outlined(POWER_LINE.id)).toBe(true);
  });

  it('keeps the switches still while a move waits for its save', async () => {
    await renderEditor();
    await choose('Auswählen');
    await tap(200, 410);
    store.failNextUpdate(WRITE_FAILED);

    await drag(200, 400, 0, 30);

    expect(screen.getByText('Nicht gespeichert')).toBeOnTheScreen();
    expect(layer('Strom')).toBeDisabled();
    await toggle('Strom');
    expect(layer('Strom')).toBeChecked();
    expect(drawn(POWER_LINE.id)).toBe(true);
  });

  it('keeps the switches still while a distance waits for its save', async () => {
    await renderEditor();
    await choose('Auswählen');
    await tap(200, 410);
    store.failNextMeasurementCreate(MEASUREMENT_WRITE_FAILED);

    await fireEvent.changeText(screen.getByLabelText('Abstand zum Boden in cm'), '30');
    await fireEvent.press(screen.getByRole('button', { name: 'Abstand speichern' }));

    expect(screen.getByText('Nicht gespeichert')).toBeOnTheScreen();
    expect(layer('Strom')).toBeDisabled();
    await toggle('Strom');
    expect(layer('Strom')).toBeChecked();
    expect(drawn(POWER_LINE.id)).toBe(true);
  });

  it('shows the layer again when a stroke is saved in a hidden utility', async () => {
    await renderEditor([POWER_LINE]);
    await toggle('Kaltwasser');

    await choose('Kaltwasser');
    await tap(100, 325);
    await tap(300, 475);

    const saved = store.stored()[1];
    expect(saved?.utilityType).toBe('water_cold');
    expect(layer('Kaltwasser')).toBeChecked();
    expect(drawn(saved?.id ?? '')).toBe(true);
    expect(drawn(POWER_LINE.id)).toBe(true);
  });
});
