// Drawing a line or polyline (#220) or setting a point with its label (#221) in the photo editor
// without a navigator: the repositories are
// an in-memory store whose `annotation.create` stores a marking like the real one (one call, all
// or nothing) or fails as queued, taps are driven with the gesture handler's own
// `fireGestureHandler`. Here: choosing utility and shape, a line saved with its second point, a
// polyline saved with "Fertig", taps beside the photo or on a zoomed photo, and what a failed or
// uncertain save shows – never losing a marking saved before. Synthetic data only.
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  DatabaseError,
  type Annotation,
  type AnnotationInput,
  type EntityId,
} from '@nordbrise/home-core';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { State } from 'react-native-gesture-handler';
import { fireGestureHandler, getByGestureTestId } from 'react-native-gesture-handler/jest-utils';

import { DRAFT_TEST_ID, markingTestId } from '../../../features/photo-editor/marking-layer';
import {
  EDITOR_CONTENT_TEST_ID,
  EDITOR_GESTURE_IDS,
} from '../../../features/photo-editor/photo-editor-canvas';
import {
  PhotoEditorScreen,
  withSavedMarkings,
} from '../../../features/photo-editor/photo-editor-screen';
import { POLYLINE_MAX_POINTS } from '../../../features/photo-editor/stroke-drawing';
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
const POWER_LINE = syntheticAnnotation('01900000-0000-7000-8000-0000000000b1', PHOTO.id);

/** The drawing layer is hidden from screen readers, so queries include it. */
const HIDDEN = { includeHiddenElements: true } as const;

const resolveUri = (filePath: string): string | null => `file:///document/data/files/${filePath}`;

const WRITE_FAILED = new DatabaseError({
  code: 'write-failed',
  entity: 'annotation',
  step: 'statement',
  reason: 'error',
});
const COMMIT_FAILED = new DatabaseError({
  code: 'write-failed',
  entity: null,
  step: 'commit',
  reason: 'error',
});
const STORAGE_FULL = new DatabaseError({
  code: 'write-failed',
  entity: 'annotation',
  step: 'statement',
  reason: 'storage-full',
});
const ROLLBACK_FAILED = new DatabaseError({ code: 'rollback-failed' });
const READ_FAILED = new DatabaseError({ code: 'read-failed', entity: 'photo' });

/** How the next `annotation.create` fails: before storing, or after (a commit that landed). */
type QueuedCreate =
  | { readonly kind: 'throw'; readonly error: unknown }
  | { readonly kind: 'landThenFail'; readonly error: unknown };

/** A store of markings over `PHOTO` with a counting ID generator. */
function fakeDrawingStore(initial: readonly Annotation[]) {
  const stored: Annotation[] = [...initial];
  const queued: QueuedCreate[] = [];
  const readFailures: unknown[] = [];
  const calls: { id: EntityId; input: AnnotationInput }[] = [];
  let nextId = 0;

  const create: Repositories['annotation']['create'] = (id, input) => {
    calls.push({ id, input });
    if (stored.some((marking) => marking.id === id)) {
      throw new DatabaseError({ code: 'entity-exists', entity: 'annotation', id });
    }
    const failure = queued.shift();
    if (failure?.kind === 'throw') throw failure.error;
    const annotation = syntheticAnnotation(id, input.photoId, {
      kind: input.kind,
      utilityType: input.utilityType,
      points: input.points,
      label: input.label ?? null,
    });
    stored.push(annotation);
    if (failure?.kind === 'landThenFail') throw failure.error;
    return { ok: true, value: annotation };
  };

  const repositories = {
    photo: {
      findById: (id: EntityId) => {
        if (readFailures.length > 0) throw readFailures.shift();
        return id === PHOTO.id ? PHOTO : null;
      },
    },
    annotation: {
      listByPhoto: (photoId: EntityId) =>
        stored
          .filter((marking) => marking.photoId === photoId)
          .map((annotation) => ({ status: 'valid' as const, annotation })),
      create,
    },
    // No distances here (#224); the editor reads them with every marking.
    measurement: { listByAnnotation: () => [] },
    // The photo has no reference measure here (#223, photo-editor-calibration.test.tsx).
    calibration: { getByPhoto: () => null },
    // The notice before the first drawing was confirmed (#286, first-drawing-notice.test.tsx).
    hint: { isSeen: () => true },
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
    queue: (failure: QueuedCreate) => queued.push(failure),
    queueReadFailure: (error: unknown) => readFailures.push(error),
  };
}

type Store = ReturnType<typeof fakeDrawingStore>;

let store: Store;

async function renderEditor(initial: readonly Annotation[] = [POWER_LINE]) {
  store = fakeDrawingStore(initial);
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

async function choose(name: string) {
  await fireEvent.press(screen.getByRole('radio', { name }));
}

async function press(name: string) {
  await fireEvent.press(screen.getByRole('button', { name }));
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

/** The points of the stroke being drawn, as the dots on its points (`cx`, `cy` in pixels). */
function draftDots(): { cx: unknown; cy: unknown }[] {
  const draft = screen.queryByTestId(DRAFT_TEST_ID, HIDDEN) as unknown as Node | null;
  if (draft === null) return [];
  return descendants(draft)
    .filter((node) => 'cx' in node.props)
    .map((node) => ({ cx: node.props.cx, cy: node.props.cy }));
}

/** A water line from (0.25, 0.25) to (0.75, 0.75) of the photo. */
async function drawWaterLine() {
  await choose('Kaltwasser');
  await tap(100, 325);
  await tap(300, 475);
}

describe('withSavedMarkings', () => {
  it('adds the saved markings that a read does not hold yet, once each', () => {
    const saved = syntheticAnnotation('01900000-0000-7000-8000-0000000000c1', PHOTO.id);
    expect(withSavedMarkings([POWER_LINE], [])).toEqual([POWER_LINE]);
    expect(withSavedMarkings([POWER_LINE], [saved])).toEqual([POWER_LINE, saved]);
    expect(withSavedMarkings([POWER_LINE, saved], [saved])).toEqual([POWER_LINE, saved]);
  });
});

describe('drawing in the photo editor', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('offers the eight utilities by name and draws nothing before one is chosen', async () => {
    await renderEditor();

    for (const name of [
      'Strom',
      'Kaltwasser',
      'Warmwasser',
      'Heizung',
      'Abwasser',
      'Netzwerk',
      'Gas',
      'Sonstige',
    ]) {
      expect(screen.getByRole('radio', { name })).toBeOnTheScreen();
    }
    expect(screen.getByRole('radio', { name: 'Linie' })).toBeChecked();
    expect(screen.getByText('Einen Leitungstyp wählen, dann auf das Foto tippen.')).toBeVisible();

    await tap(100, 325);

    expect(draftDots()).toEqual([]);
    expect(store.calls).toEqual([]);
  });

  it('saves a line with its second point, in one call, and shows it at once', async () => {
    await renderEditor();
    await choose('Kaltwasser');
    expect(screen.getByRole('radio', { name: 'Kaltwasser' })).toBeChecked();
    expect(screen.getByText('Auf den Anfang der Leitung tippen.')).toBeOnTheScreen();

    await tap(100, 325);

    // 0.25 × 1600 px and 0.25 × 1200 px.
    expect(draftDots()).toEqual([{ cx: 400, cy: 300 }]);
    expect(
      screen.getByText('Auf das Ende der Leitung tippen. Die Linie wird dann gespeichert.'),
    ).toBeOnTheScreen();
    expect(store.calls).toEqual([]);

    await tap(300, 475);

    expect(store.calls).toEqual([
      {
        id: '01900000-0000-7000-8000-0000000c0001',
        input: {
          photoId: PHOTO.id,
          kind: 'line',
          utilityType: 'water_cold',
          points: [
            { x: 0.25, y: 0.25 },
            { x: 0.75, y: 0.75 },
          ],
        },
      },
    ]);
    expect(
      screen.getByTestId(markingTestId('01900000-0000-7000-8000-0000000c0001'), HIDDEN),
    ).toBeOnTheScreen();
    expect(screen.getByText('Kaltwasser: 1 Markierung')).toBeOnTheScreen();
    expect(draftDots()).toEqual([]);
    // Ready for the next line.
    expect(screen.getByText('Auf den Anfang der Leitung tippen.')).toBeOnTheScreen();
  });

  it('saves a polyline with "Fertig" after any number of points', async () => {
    await renderEditor();
    await choose('Heizung');
    await choose('Polylinie');
    expect(
      screen.getByText('Auf den Anfang der Leitung tippen, dann auf jede Ecke.'),
    ).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Fertig' })).toBeDisabled();

    await tap(40, 520);
    expect(
      screen.getByText('1 Punkt gesetzt. Auf die nächste Ecke oder das Ende der Leitung tippen.'),
    ).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Fertig' })).toBeDisabled();
    await tap(40, 310);
    await tap(320, 310);

    expect(
      screen.getByText(
        '3 Punkte gesetzt. Auf die nächste Ecke tippen oder mit „Fertig“ speichern.',
      ),
    ).toBeOnTheScreen();
    expect(draftDots()).toHaveLength(3);
    expect(store.calls).toEqual([]);
    // With two or more points, the shape stays a polyline until it is saved or dropped.
    expect(screen.getByRole('radio', { name: 'Linie' })).toBeDisabled();

    await press('Fertig');

    expect(store.calls).toHaveLength(1);
    expect(store.calls[0]?.input).toEqual({
      photoId: PHOTO.id,
      kind: 'polyline',
      utilityType: 'heating',
      points: [
        { x: 0.1, y: 0.9 },
        { x: 0.1, y: 0.2 },
        { x: 0.8, y: 0.2 },
      ],
    });
    expect(screen.getByText('Heizung: 1 Markierung')).toBeOnTheScreen();
    expect(draftDots()).toEqual([]);
    expect(screen.getByRole('radio', { name: 'Linie' })).toBeEnabled();
  });

  it('keeps a first point when the shape changes, and switches back while one point is set', async () => {
    await renderEditor();
    await choose('Strom');
    await tap(100, 325);

    await choose('Polylinie');
    expect(draftDots()).toHaveLength(1);
    await choose('Linie');
    await tap(300, 475);

    expect(store.calls).toHaveLength(1);
    expect(store.calls[0]?.input.kind).toBe('line');
  });

  it('takes no point beyond 200 in a polyline and says so', async () => {
    await renderEditor();
    await choose('Netzwerk');
    await choose('Polylinie');

    for (let index = 0; index <= POLYLINE_MAX_POINTS; index += 1) {
      await tap(index % 400, 300);
    }

    expect(draftDots()).toHaveLength(POLYLINE_MAX_POINTS);
    expect(
      screen.getByText(
        'Eine Polylinie hat höchstens 200 Punkte. Mit „Fertig“ speichern und den Rest als neue Polylinie zeichnen.',
      ),
    ).toBeOnTheScreen();

    await press('Fertig');

    expect(store.calls[0]?.input.points).toHaveLength(POLYLINE_MAX_POINTS);
  });

  it('sets no point for a tap beside the photo', async () => {
    await renderEditor();
    await choose('Gas');

    await tap(200, 100);

    expect(draftDots()).toEqual([]);
  });

  it('sets the point under the finger on a zoomed photo', async () => {
    await renderEditor();
    await choose('Gas');
    await pinch(2);

    // At 2× around the frame's centre (200, 400), the left edge of the frame shows x = 0.25.
    await tap(0, 400);

    expect(draftDots()).toEqual([{ cx: 400, cy: 600 }]);
  });

  it('drops the stroke being drawn with "Verwerfen"', async () => {
    await renderEditor();
    await choose('Gas');
    await tap(100, 325);

    await press('Verwerfen');

    expect(draftDots()).toEqual([]);
    expect(screen.queryByRole('button', { name: 'Verwerfen' })).toBeNull();
    expect(store.calls).toEqual([]);
  });

  it('shows a failed save, keeps every marking saved before and saves again under the same ID', async () => {
    await renderEditor();
    await drawWaterLine();
    store.queue({ kind: 'throw', error: WRITE_FAILED });

    await choose('Strom');
    await tap(100, 500);
    await tap(300, 500);

    expect(screen.getByText('Nicht gespeichert')).toBeOnTheScreen();
    // The markings saved before stay stored and drawn; the failed stroke stays on the photo.
    expect(store.stored().map((marking) => marking.id)).toEqual([
      POWER_LINE.id,
      '01900000-0000-7000-8000-0000000c0001',
    ]);
    expect(screen.getByTestId(markingTestId(POWER_LINE.id), HIDDEN)).toBeOnTheScreen();
    expect(
      screen.getByTestId(markingTestId('01900000-0000-7000-8000-0000000c0001'), HIDDEN),
    ).toBeOnTheScreen();
    expect(draftDots()).toHaveLength(2);
    // No new point and no other utility while the stroke waits for its save.
    await tap(200, 400);
    expect(draftDots()).toHaveLength(2);
    expect(screen.getByRole('radio', { name: 'Gas' })).toBeDisabled();

    await press('Erneut versuchen');

    expect(store.calls.map((call) => call.id)).toEqual([
      '01900000-0000-7000-8000-0000000c0001',
      '01900000-0000-7000-8000-0000000c0002',
      '01900000-0000-7000-8000-0000000c0002',
    ]);
    expect(screen.queryByText('Nicht gespeichert')).toBeNull();
    expect(screen.getByText('Strom: 2 Markierungen')).toBeOnTheScreen();
    expect(draftDots()).toEqual([]);
  });

  it('lets the user drop a stroke whose save failed', async () => {
    await renderEditor();
    store.queue({ kind: 'throw', error: WRITE_FAILED });
    await drawWaterLine();

    await press('Verwerfen');

    expect(screen.queryByText('Nicht gespeichert')).toBeNull();
    expect(draftDots()).toEqual([]);
    expect(store.stored()).toEqual([POWER_LINE]);
  });

  it('reads after an uncertain save and shows the stroke that landed, without saving it twice', async () => {
    await renderEditor();
    store.queue({ kind: 'landThenFail', error: COMMIT_FAILED });

    await drawWaterLine();

    expect(screen.getByText('Speichern nicht bestätigt')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Verwerfen' })).toBeNull();

    await press('Neu laden');

    expect(store.calls).toHaveLength(1);
    expect(screen.queryByText('Speichern nicht bestätigt')).toBeNull();
    expect(screen.getByText('Kaltwasser: 1 Markierung')).toBeOnTheScreen();
    expect(draftDots()).toEqual([]);
  });

  it('says so when "Neu laden" finds the stroke not stored, and saves it again', async () => {
    await renderEditor();
    store.queue({ kind: 'throw', error: COMMIT_FAILED });
    await drawWaterLine();

    await press('Neu laden');

    expect(
      screen.getByText(
        'Die Leitung ist nicht gespeichert, die anderen Markierungen sind unverändert. Erneut speichern oder verwerfen.',
      ),
    ).toBeOnTheScreen();

    await press('Erneut speichern');

    expect(store.calls.map((call) => call.id)).toEqual([
      '01900000-0000-7000-8000-0000000c0001',
      '01900000-0000-7000-8000-0000000c0001',
    ]);
    expect(screen.getByText('Kaltwasser: 1 Markierung')).toBeOnTheScreen();
  });

  it('keeps what is stored open while "Neu laden" cannot read, and reads again on retry', async () => {
    await renderEditor();
    store.queue({ kind: 'landThenFail', error: COMMIT_FAILED });
    await drawWaterLine();
    store.queueReadFailure(READ_FAILED);

    await press('Neu laden');

    expect(screen.getByText('Daten nicht geladen')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Verwerfen' })).toBeNull();

    await press('Erneut versuchen');

    expect(store.calls).toHaveLength(1);
    expect(screen.getByText('Kaltwasser: 1 Markierung')).toBeOnTheScreen();
  });

  it('offers to save again after a full storage, whose message has no button', async () => {
    await renderEditor();
    store.queue({ kind: 'throw', error: STORAGE_FULL });
    await drawWaterLine();

    expect(screen.getByText('Nicht gespeichert')).toBeOnTheScreen();

    await press('Erneut speichern');

    expect(screen.getByText('Kaltwasser: 1 Markierung')).toBeOnTheScreen();
  });

  it('saves nothing more after a failed rollback', async () => {
    await renderEditor();
    store.queue({ kind: 'throw', error: ROLLBACK_FAILED });
    await choose('Heizung');
    await choose('Polylinie');
    await tap(40, 520);
    await tap(40, 310);
    await press('Fertig');

    expect(screen.getByText('Bitte Heimro neu starten')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Erneut versuchen' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Fertig' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Verwerfen' })).toBeNull();
    expect(store.calls).toHaveLength(1);
    expect(store.stored()).toEqual([POWER_LINE]);
  });

  it('shows "Foto nicht gefunden" when "Neu laden" finds the photo gone', async () => {
    await renderEditor();
    store.queue({ kind: 'throw', error: COMMIT_FAILED });
    await drawWaterLine();
    // The photo is gone for every later read.
    const photo = store.access.repositories.photo as unknown as {
      findById: (id: EntityId) => unknown;
    };
    photo.findById = () => null;

    await press('Neu laden');

    expect(screen.getByText('Foto nicht gefunden')).toBeOnTheScreen();
  });
});

describe('setting a point in the photo editor (#221)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('asks for a label first and sets nothing before one is chosen', async () => {
    await renderEditor();
    await choose('Strom');
    expect(screen.queryByRole('radio', { name: 'Steckdose' })).toBeNull();

    await choose('Punkt');

    for (const name of ['Steckdose', 'Anschluss', 'Ventil']) {
      expect(screen.getByRole('radio', { name })).not.toBeChecked();
    }
    expect(
      screen.getByText('Eine Bezeichnung wählen, dann auf die Stelle im Foto tippen.'),
    ).toBeOnTheScreen();

    await tap(100, 325);

    expect(draftDots()).toEqual([]);
    expect(store.calls).toEqual([]);
  });

  it('saves a point with its label at the tapped position, in one call, and shows it at once', async () => {
    await renderEditor();
    await choose('Strom');
    await choose('Punkt');
    await choose('Steckdose');
    expect(screen.getByRole('radio', { name: 'Steckdose' })).toBeChecked();
    expect(
      screen.getByText('Auf die Stelle im Foto tippen. Der Punkt wird dann gespeichert.'),
    ).toBeOnTheScreen();

    await tap(100, 325);

    expect(store.calls).toEqual([
      {
        id: '01900000-0000-7000-8000-0000000c0001',
        input: {
          photoId: PHOTO.id,
          kind: 'point',
          utilityType: 'power',
          points: [{ x: 0.25, y: 0.25 }],
          label: 'Steckdose',
        },
      },
    ]);
    expect(store.stored()[1]?.label).toBe('Steckdose');
    expect(
      screen.getByTestId(markingTestId('01900000-0000-7000-8000-0000000c0001'), HIDDEN),
    ).toBeOnTheScreen();
    expect(screen.getByText('Strom: 2 Markierungen')).toBeOnTheScreen();
    expect(draftDots()).toEqual([]);

    // Utility and label stay chosen: the next tap sets the next point.
    await choose('Ventil');
    await tap(300, 475);

    expect(store.calls[1]?.input).toMatchObject({
      kind: 'point',
      points: [{ x: 0.75, y: 0.75 }],
      label: 'Ventil',
    });
  });

  it('offers a point only while no point of a line is set', async () => {
    await renderEditor();
    await choose('Netzwerk');
    await tap(100, 325);

    expect(screen.getByRole('radio', { name: 'Punkt' })).toBeDisabled();

    await press('Verwerfen');
    await choose('Punkt');
    await choose('Anschluss');
    expect(screen.queryByRole('button', { name: 'Fertig' })).toBeNull();
    await tap(100, 325);

    expect(store.calls[0]?.input).toMatchObject({ kind: 'point', label: 'Anschluss' });
  });

  it('keeps every marking and the point after a failed save, and saves it again under the same ID', async () => {
    await renderEditor();
    store.queue({ kind: 'throw', error: WRITE_FAILED });
    await choose('Gas');
    await choose('Punkt');
    await choose('Ventil');

    await tap(100, 325);

    expect(screen.getByText('Nicht gespeichert')).toBeOnTheScreen();
    expect(store.stored()).toEqual([POWER_LINE]);
    expect(screen.getByTestId(markingTestId(POWER_LINE.id), HIDDEN)).toBeOnTheScreen();
    expect(draftDots()).toEqual([{ cx: 400, cy: 300 }]);
    // No other label and no new point while the point waits for its save.
    expect(screen.getByRole('radio', { name: 'Steckdose' })).toBeDisabled();
    await choose('Steckdose');
    await tap(300, 475);
    expect(draftDots()).toHaveLength(1);

    await press('Erneut versuchen');

    expect(store.calls.map((call) => call.id)).toEqual([
      '01900000-0000-7000-8000-0000000c0001',
      '01900000-0000-7000-8000-0000000c0001',
    ]);
    expect(store.calls[1]?.input.label).toBe('Ventil');
    expect(screen.getByText('Gas: 1 Markierung')).toBeOnTheScreen();
    expect(draftDots()).toEqual([]);
  });

  it('says the point is not stored when "Neu laden" finds it missing', async () => {
    await renderEditor();
    store.queue({ kind: 'throw', error: COMMIT_FAILED });
    await choose('Heizung');
    await choose('Punkt');
    await choose('Ventil');
    await tap(100, 325);

    await press('Neu laden');

    expect(
      screen.getByText(
        'Der Punkt ist nicht gespeichert, die anderen Markierungen sind unverändert. Erneut speichern oder verwerfen.',
      ),
    ).toBeOnTheScreen();

    await press('Verwerfen');

    expect(draftDots()).toEqual([]);
    expect(store.stored()).toEqual([POWER_LINE]);
  });
});
