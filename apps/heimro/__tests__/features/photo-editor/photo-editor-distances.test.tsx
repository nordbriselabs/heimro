// Typing in the distances of a marking in the photo editor (#224) without a navigator: the
// repositories are an in-memory store whose `measurement.create` and `measurement.update` store a
// distance like the real ones (one call, all or nothing) or fail as queued. Here: the stored
// distances next to the marking and below the photo, a new and a changed distance, refused input
// with its message, what a failed save shows, and that a new start shows the same distances.
// Synthetic data only.
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  DatabaseError,
  type Annotation,
  type EntityId,
  type Measurement,
  type MeasurementInput,
  type MeasurementPatch,
} from '@nordbrise/home-core';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { State } from 'react-native-gesture-handler';
import { fireGestureHandler, getByGestureTestId } from 'react-native-gesture-handler/jest-utils';

import { labelTestId, LABEL_COLOR } from '../../../features/photo-editor/marking-layer';
import {
  EDITOR_CONTENT_TEST_ID,
  EDITOR_GESTURE_IDS,
} from '../../../features/photo-editor/photo-editor-canvas';
import {
  distanceLabels,
  PhotoEditorScreen,
} from '../../../features/photo-editor/photo-editor-screen';
import type { ReadyDataAccess } from '../../../services/data-access/data-access';
import { DataAccessProvider } from '../../../services/data-access/data-access-context';
import type { Repositories } from '../../../services/data-access/guarded-repositories';
import { spyOnAlert } from '../../../test-support/alert-spy';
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
    // React Native's own host text type: the only one the test renderer lets hold a string.
    Text: host('Text'),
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

const TIME = 1_764_000_000_000;

function distance(
  id: EntityId,
  annotationId: EntityId,
  reference: Measurement['reference'],
  distanceCm: number,
): Measurement {
  return {
    id,
    annotationId,
    reference,
    distanceCm,
    isEstimated: false,
    createdAt: TIME,
    updatedAt: TIME,
    deletedAt: null,
  };
}

const LINE_CEILING = distance(
  '01900000-0000-7000-8000-0000000000c1',
  POWER_LINE.id,
  'ceiling',
  120,
);

const resolveUri = (filePath: string): string | null => `file:///document/data/files/${filePath}`;

const HIDDEN = { includeHiddenElements: true } as const;

const WRITE_FAILED = new DatabaseError({
  code: 'write-failed',
  entity: 'measurement',
  step: 'statement',
  reason: 'error',
});
const COMMIT_FAILED = new DatabaseError({
  code: 'write-failed',
  entity: null,
  step: 'commit',
  reason: 'error',
});
const ROLLBACK_FAILED = new DatabaseError({ code: 'rollback-failed' });

/** How the next write fails: before storing, or after (a commit that landed). */
type QueuedWrite =
  | { readonly kind: 'throw'; readonly error: unknown }
  | { readonly kind: 'landThenFail'; readonly error: unknown };

/** What the store holds; shared by renders, so a second render stands for a new start. */
interface StoreData {
  measurements: Measurement[];
}

/** A store of markings over `PHOTO` with their distances. */
function fakeDistanceStore(data: StoreData) {
  const queued: QueuedWrite[] = [];
  const creates: { id: EntityId; input: MeasurementInput }[] = [];
  const updates: { id: EntityId; patch: MeasurementPatch }[] = [];
  let nextId = 0;

  const fail = (): QueuedWrite | undefined => {
    const failure = queued.shift();
    if (failure?.kind === 'throw') throw failure.error;
    return failure;
  };

  const create: Repositories['measurement']['create'] = (id, input) => {
    creates.push({ id, input });
    const failure = fail();
    if (data.measurements.some((stored) => stored.id === id)) {
      throw new DatabaseError({ code: 'entity-exists', entity: 'measurement', id });
    }
    const stored = distance(id, input.annotationId, input.reference, input.distanceCm);
    data.measurements.push(stored);
    if (failure !== undefined) throw failure.error;
    return { ok: true, value: stored };
  };

  const update: Repositories['measurement']['update'] = (id, patch) => {
    updates.push({ id, patch });
    const failure = fail();
    const current = data.measurements.find((stored) => stored.id === id);
    if (current === undefined) {
      throw new DatabaseError({ code: 'entity-deleted', entity: 'measurement', id });
    }
    const changed: Measurement = {
      ...current,
      reference: patch.reference ?? current.reference,
      distanceCm: patch.distanceCm ?? current.distanceCm,
      // As home-core: a typed distance is no estimate.
      isEstimated: patch.distanceCm === undefined && current.isEstimated,
    };
    data.measurements = data.measurements.map((stored) => (stored.id === id ? changed : stored));
    if (failure !== undefined) throw failure.error;
    return { ok: true, value: changed };
  };

  const repositories = {
    photo: { findById: (id: EntityId) => (id === PHOTO.id ? PHOTO : null) },
    annotation: {
      listByPhoto: (photoId: EntityId) =>
        [POWER_LINE, GAS_VALVE]
          .filter((marking) => marking.photoId === photoId)
          .map((annotation) => ({ status: 'valid' as const, annotation })),
    },
    measurement: {
      listByAnnotation: (annotationId: EntityId) =>
        data.measurements.filter((stored) => stored.annotationId === annotationId),
      create,
      update,
    },
    // The photo has no reference measure here (#223, photo-editor-calibration.test.tsx).
    calibration: { getByPhoto: () => null },
  };
  const access: ReadyDataAccess = {
    kind: 'ready',
    // Only the listed methods exist; the cast is the point of a partial fake.
    repositories: repositories as unknown as Repositories,
    newId: () => {
      nextId += 1;
      return `01900000-0000-7000-8000-0000000d${String(nextId).padStart(4, '0')}`;
    },
  };
  return { access, creates, updates, queue: (failure: QueuedWrite) => queued.push(failure) };
}

let data: StoreData;
let store: ReturnType<typeof fakeDistanceStore>;

async function renderEditor() {
  store = fakeDistanceStore(data);
  await render(
    <DataAccessProvider value={store.access}>
      <PhotoEditorScreen photoId={PHOTO.id} resolveUri={resolveUri} />
    </DataAccessProvider>,
  );
  await fireEvent(screen.getByTestId(EDITOR_CONTENT_TEST_ID).parent as never, 'layout', {
    nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 800 } },
  });
}

async function tap(x: number, y: number) {
  await act(() => {
    fireGestureHandler(getByGestureTestId(EDITOR_GESTURE_IDS.tap), [
      { state: State.BEGAN, x, y },
      { state: State.ACTIVE, x, y },
      { state: State.END, x, y },
    ]);
  });
}

async function choose(name: string) {
  await fireEvent.press(screen.getByRole('radio', { name }));
}

async function press(name: string) {
  await fireEvent.press(screen.getByRole('button', { name }));
}

async function selectLine() {
  await choose('Auswählen');
  await tap(200, 410);
}

async function selectValve() {
  await tap(200, 330);
}

const FLOOR_INPUT = 'Abstand zum Boden in cm';

async function type(label: string, text: string) {
  await fireEvent.changeText(screen.getByLabelText(label), text);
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

/** The white text written next to the marking `id` on the photo, or null if none is. */
function label(id: string): string | null {
  const group = screen.queryByTestId(labelTestId(id), HIDDEN) as unknown as Node | null;
  if (group === null) return null;
  return descendants(group)
    .filter((node) => node.props.fill === LABEL_COLOR)
    .map((node) => node.children.join(''))
    .join('|');
}

beforeEach(() => {
  jest.clearAllMocks();
  spyOnAlert();
  data = { measurements: [LINE_CEILING] };
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('distanceLabels', () => {
  it('joins the distances of each marking', () => {
    const floor = distance('01900000-0000-7000-8000-0000000000c2', POWER_LINE.id, 'floor', 30);
    const labels = distanceLabels(
      new Map([[POWER_LINE.id, [floor, LINE_CEILING]]]),
      (shown) => `${shown.reference} ${String(shown.distanceCm)}`,
    );
    expect([...labels]).toEqual([[POWER_LINE.id, 'floor 30  ceiling 120']]);
  });
});

describe('the distances of a marking in the photo editor', () => {
  it('writes the stored distances next to their marking, and none next to the others', async () => {
    await renderEditor();

    expect(label(POWER_LINE.id)).toBe('↑ 120 cm');
    expect(label(GAS_VALVE.id)).toBeNull();
    // Below the photo only for the selected marking.
    expect(screen.queryByText('Abstände')).toBeNull();

    await selectLine();

    expect(screen.getByText('Abstände')).toBeOnTheScreen();
    expect(screen.getByText('Decke: 120 cm')).toBeOnTheScreen();
    expect(screen.getAllByRole('radio', { name: /Wandkante|Boden|Decke/ })).toHaveLength(4);
    expect(screen.getByRole('radio', { name: 'Boden' })).toBeChecked();
  });

  it('shows a transferred distance with "ca." until the user types a new one (#257)', async () => {
    const floor = distance('01900000-0000-7000-8000-0000000000c2', POWER_LINE.id, 'floor', 30.5);
    data = { measurements: [LINE_CEILING, { ...floor, isEstimated: true }] };
    await renderEditor();
    expect(label(POWER_LINE.id)).toBe('↓ ca. 30,5 cm  ↑ 120 cm');

    await selectLine();
    expect(screen.getByText('Boden: ca. 30,5 cm')).toBeOnTheScreen();
    expect(screen.getByText('Decke: 120 cm')).toBeOnTheScreen();

    await type(FLOOR_INPUT, '31');
    await press('Abstand speichern');

    expect(screen.getByText('Boden: 31 cm')).toBeOnTheScreen();
    expect(label(POWER_LINE.id)).toBe('↓ 31 cm  ↑ 120 cm');
  });

  it('says so for a marking without distances', async () => {
    await renderEditor();
    await choose('Auswählen');
    await selectValve();

    expect(
      screen.getByText('Für diese Markierung ist noch kein Abstand eingegeben.'),
    ).toBeOnTheScreen();
  });

  it('saves a new distance in one call and shows it at once, also after a new start', async () => {
    await renderEditor();
    await selectLine();

    await type(FLOOR_INPUT, '30,5');
    await press('Abstand speichern');

    expect(store.creates).toEqual([
      {
        id: '01900000-0000-7000-8000-0000000d0001',
        input: { annotationId: POWER_LINE.id, reference: 'floor', distanceCm: 30.5 },
      },
    ]);
    expect(store.updates).toEqual([]);
    expect(screen.getByText('Boden: 30,5 cm')).toBeOnTheScreen();
    expect(label(POWER_LINE.id)).toBe('↓ 30,5 cm  ↑ 120 cm');
    expect(screen.getByLabelText(FLOOR_INPUT).props.value).toBe('');

    // A new start reads the same distances from the store.
    await renderEditor();

    expect(label(POWER_LINE.id)).toBe('↓ 30,5 cm  ↑ 120 cm');
  });

  it('changes the stored distance of a reference instead of adding one', async () => {
    await renderEditor();
    await selectLine();

    await choose('Decke');
    await type('Abstand zur Decke in cm', '125');
    await press('Abstand speichern');

    expect(store.creates).toEqual([]);
    expect(store.updates).toEqual([
      { id: LINE_CEILING.id, patch: { reference: 'ceiling', distanceCm: 125 } },
    ]);
    expect(screen.getByText('Decke: 125 cm')).toBeOnTheScreen();
    expect(label(POWER_LINE.id)).toBe('↑ 125 cm');
  });

  it.each([
    [
      '',
      'Kein Abstand eingegeben. Den Abstand in Zentimetern eingeben, zum Beispiel 30 oder 30,5.',
    ],
    [
      'zehn',
      'Der Abstand ist keine Zahl. Nur Ziffern und höchstens ein Komma eingeben, ohne Einheit und ohne Tausenderpunkt, zum Beispiel 30,5.',
    ],
    ['-4', 'Ein Abstand kann nicht negativ sein. Einen Wert ab 0 cm eingeben.'],
    ['20000', 'Der Abstand ist größer als 10.000 cm. Einen Wert bis 10.000 cm eingeben.'],
    [
      '1.234',
      'Der Abstand hat mehr als eine Nachkommastelle oder einen Tausenderpunkt. Auf Millimeter genau eingeben, zum Beispiel 30,5 oder 1234.',
    ],
  ])('refuses %j with its message and keeps the input', async (text, message) => {
    await renderEditor();
    await selectLine();

    await type(FLOOR_INPUT, text);
    await press('Abstand speichern');

    expect(screen.getByText(message)).toBeOnTheScreen();
    expect(screen.getByLabelText(FLOOR_INPUT).props.value).toBe(text);
    expect(store.creates).toEqual([]);

    // Typing again clears the message.
    await type(FLOOR_INPUT, '3');
    expect(screen.queryByText(message)).toBeNull();
  });

  it('saves with the keyboard and starts empty for another marking', async () => {
    await renderEditor();
    await selectLine();
    await type(FLOOR_INPUT, '12');
    await selectValve();

    expect(screen.getByLabelText(FLOOR_INPUT).props.value).toBe('');

    await type(FLOOR_INPUT, '8');
    await fireEvent(screen.getByLabelText(FLOOR_INPUT), 'submitEditing');

    expect(store.creates.map(({ input }) => input)).toEqual([
      { annotationId: GAS_VALVE.id, reference: 'floor', distanceCm: 8 },
    ]);
    expect(label(GAS_VALVE.id)).toBe('↓ 8 cm');
  });

  it('keeps a failed save with its message and saves it again under the same ID', async () => {
    await renderEditor();
    await selectLine();
    store.queue({ kind: 'throw', error: WRITE_FAILED });

    await type(FLOOR_INPUT, '30');
    await press('Abstand speichern');

    expect(screen.getByText('Nicht gespeichert')).toBeOnTheScreen();
    expect(screen.getByLabelText(FLOOR_INPUT).props.value).toBe('30');
    expect(label(POWER_LINE.id)).toBe('↑ 120 cm');
    // While it waits, the marking stays selected and nothing else is saved.
    expect(screen.queryByRole('button', { name: 'Markierung löschen' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Auswahl aufheben' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Abstand speichern' })).toBeNull();
    expect(screen.getByRole('radio', { name: 'Zeichnen' })).toBeDisabled();
    expect(screen.getByRole('radio', { name: 'Decke' })).toBeDisabled();
    await choose('Decke');
    await type(FLOOR_INPUT, '99');
    await selectValve();
    expect(screen.getByText('Decke: 120 cm')).toBeOnTheScreen();
    expect(screen.getByLabelText(FLOOR_INPUT).props.value).toBe('30');

    await press('Erneut versuchen');

    expect(store.creates).toHaveLength(2);
    expect(store.creates[1]).toEqual(store.creates[0]);
    expect(screen.queryByText('Nicht gespeichert')).toBeNull();
    expect(label(POWER_LINE.id)).toBe('↓ 30 cm  ↑ 120 cm');
  });

  it('reads what is stored after an uncertain save, keeping the input', async () => {
    await renderEditor();
    await selectLine();
    store.queue({ kind: 'landThenFail', error: COMMIT_FAILED });
    await type(FLOOR_INPUT, '30');
    await press('Abstand speichern');

    expect(screen.getByText('Speichern nicht bestätigt')).toBeOnTheScreen();

    await press('Neu laden');

    expect(screen.queryByText('Speichern nicht bestätigt')).toBeNull();
    expect(label(POWER_LINE.id)).toBe('↓ 30 cm  ↑ 120 cm');
    expect(screen.getByLabelText(FLOOR_INPUT).props.value).toBe('30');
    expect(store.creates).toHaveLength(1);

    // The distance landed: saving again changes it instead of adding a second one.
    await type(FLOOR_INPUT, '31');
    await press('Abstand speichern');
    expect(store.creates).toHaveLength(1);
    expect(store.updates).toEqual([
      {
        id: '01900000-0000-7000-8000-0000000d0001',
        patch: { reference: 'floor', distanceCm: 31 },
      },
    ]);
  });

  it('saves nothing more after a failed rollback', async () => {
    await renderEditor();
    await selectLine();
    store.queue({ kind: 'throw', error: ROLLBACK_FAILED });
    await type(FLOOR_INPUT, '30');
    await press('Abstand speichern');

    expect(screen.queryByRole('button', { name: 'Erneut versuchen' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Neu laden' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Abstand speichern' })).toBeNull();

    await fireEvent(screen.getByLabelText(FLOOR_INPUT), 'submitEditing');

    expect(store.creates).toHaveLength(1);
  });
});
