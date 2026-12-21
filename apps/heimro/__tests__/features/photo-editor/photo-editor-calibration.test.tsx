// Setting the reference measure of a photo in the editor (#223) without a navigator: the
// repositories are an in-memory store whose `calibration.set` replaces the photo's reference
// measure like the real one (one call, all or nothing, refusing equal points and a length out of
// range before writing) or fails as queued; taps are driven with the gesture handler's own
// `fireGestureHandler`. Here: two points and a length, every refused input with its message and
// nothing saved, the replacement, "ca. X cm" on a selected line only with a reference measure,
// and what a failed or uncertain save shows. Synthetic data only.
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  DatabaseError,
  type Annotation,
  type Calibration,
  type CalibrationInput,
  type EntityId,
} from '@nordbrise/home-core';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { State } from 'react-native-gesture-handler';
import { fireGestureHandler, getByGestureTestId } from 'react-native-gesture-handler/jest-utils';

import { CALIBRATION_LENGTH_TEST_ID } from '../../../features/photo-editor/calibration-tools';
import { REFERENCE_TEST_ID } from '../../../features/photo-editor/marking-layer';
import {
  EDITOR_CONTENT_TEST_ID,
  EDITOR_GESTURE_IDS,
} from '../../../features/photo-editor/photo-editor-canvas';
import {
  findPhotoMarkings,
  PhotoEditorScreen,
} from '../../../features/photo-editor/photo-editor-screen';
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
// From the left to the right edge, halfway down: 1600 px.
const POWER_LINE = syntheticAnnotation('01900000-0000-7000-8000-0000000000b1', PHOTO.id);
const SOCKET = syntheticAnnotation('01900000-0000-7000-8000-0000000000b2', PHOTO.id, {
  kind: 'point',
  points: [{ x: 0.5, y: 0.9 }],
  label: 'Steckdose',
});

/** A stored reference measure of 50 cm over 400 px. */
const STORED_CALIBRATION: Calibration = {
  id: '01900000-0000-7000-8000-0000000000d0',
  photoId: PHOTO.id,
  pointA: { x: 0.25, y: 0.25 },
  pointB: { x: 0.5, y: 0.25 },
  realLengthCm: 50,
  createdAt: 1,
  updatedAt: 1,
  deletedAt: null,
};

/** The drawing layer is hidden from screen readers, so queries include it. */
const HIDDEN = { includeHiddenElements: true } as const;

const resolveUri = (filePath: string): string | null => `file:///document/data/files/${filePath}`;

const WRITE_FAILED = new DatabaseError({
  code: 'write-failed',
  entity: 'calibration',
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
const BROKEN = new DatabaseError({
  code: 'invalid-stored-value',
  table: 'calibration',
  id: STORED_CALIBRATION.id,
  column: 'point_a',
  reason: 'not-json',
});

/** How the next `calibration.set` fails: before storing, or after (a commit that landed). */
type QueuedSet =
  | { readonly kind: 'throw'; readonly error: unknown }
  | { readonly kind: 'landThenFail'; readonly error: unknown };

/** What the store starts with. */
interface StoreSetup {
  readonly markings?: readonly Annotation[];
  /** The active reference measure, or `'broken'` for one whose stored points break the format. */
  readonly calibration?: Calibration | 'broken' | null;
}

/** A store over `PHOTO` with a counting ID generator. */
function fakeCalibrationStore({ markings = [POWER_LINE, SOCKET], calibration = null }: StoreSetup) {
  let active: Calibration | 'broken' | null = calibration;
  const replaced: (Calibration | 'broken')[] = [];
  const queued: QueuedSet[] = [];
  const calls: { id: EntityId; input: CalibrationInput }[] = [];
  let nextId = 0;

  const set: Repositories['calibration']['set'] = (id, input) => {
    calls.push({ id, input });
    if (input.realLengthCm < 0.1 || input.realLengthCm > 10_000) {
      return {
        ok: false,
        error: {
          kind: 'validation',
          issues: [{ field: 'realLengthCm', code: 'outOfRange', min: 0.1, max: 10_000 }],
        },
      };
    }
    if (input.pointA.x === input.pointB.x && input.pointA.y === input.pointB.y) {
      return { ok: false, error: { kind: 'samePoints' } };
    }
    if (active !== null && active !== 'broken' && active.id === id) {
      throw new DatabaseError({ code: 'entity-exists', entity: 'calibration', id });
    }
    const failure = queued.shift();
    if (failure?.kind === 'throw') throw failure.error;
    // One transaction: the old one goes to the trash, the new one is stored.
    if (active !== null) replaced.push(active);
    const stored: Calibration = { ...STORED_CALIBRATION, ...input, id };
    active = stored;
    if (failure?.kind === 'landThenFail') throw failure.error;
    return { ok: true, value: stored };
  };

  const repositories = {
    photo: { findById: (id: EntityId) => (id === PHOTO.id ? PHOTO : null) },
    annotation: {
      listByPhoto: (photoId: EntityId) =>
        markings
          .filter((marking) => marking.photoId === photoId)
          .map((annotation) => ({ status: 'valid' as const, annotation })),
    },
    // No distances here (#224); the editor reads them with every marking.
    measurement: { listByAnnotation: () => [] },
    calibration: {
      getByPhoto: (photoId: EntityId) => {
        if (photoId !== PHOTO.id) return null;
        if (active === 'broken') throw BROKEN;
        return active;
      },
      set,
    },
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
  return {
    access,
    calls,
    active: () => active,
    replaced: () => [...replaced],
    queue: (failure: QueuedSet) => queued.push(failure),
  };
}

let store: ReturnType<typeof fakeCalibrationStore>;

async function renderEditor(setup: StoreSetup = {}) {
  store = fakeCalibrationStore(setup);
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

async function choose(name: string) {
  await fireEvent.press(screen.getByRole('radio', { name }));
}

async function press(name: string) {
  await fireEvent.press(screen.getByRole('button', { name }));
}

async function typeLength(text: string) {
  await fireEvent.changeText(screen.getByTestId(CALIBRATION_LENGTH_TEST_ID), text);
}

/** A rendered element as far as these tests walk it. */
interface Node {
  readonly props: Record<string, unknown>;
  readonly children: readonly (Node | string)[];
}

function descendants(node: Node): Node[] {
  return node.children.flatMap((child) =>
    typeof child === 'string' ? [] : [child, ...descendants(child)],
  );
}

/** The dots of the reference measure (`cx`, `cy` in pixels of the photo). */
function referenceDots(): { cx: unknown; cy: unknown }[] {
  const reference = screen.queryByTestId(REFERENCE_TEST_ID, HIDDEN) as unknown as Node | null;
  if (reference === null) return [];
  return descendants(reference)
    .filter((node) => 'cx' in node.props)
    .map((node) => ({ cx: node.props.cx, cy: node.props.cy }));
}

/** Two points 800 px apart, halfway down the photo: (0.25, 0.5) and (0.75, 0.5). */
async function setTwoPoints() {
  await tap(100, 400);
  await tap(300, 400);
}

/** Selects the power line in the mode "Auswählen". */
async function selectPowerLine() {
  await choose('Auswählen');
  await tap(200, 400);
}

const SAVED_100 =
  'Gespeichertes Referenzmaß: 100 cm. Ein neues ersetzt es, das bisherige liegt dann im Papierkorb.';

describe('findPhotoMarkings: the reference measure', () => {
  it('reads the active reference measure with the markings', () => {
    const { access } = fakeCalibrationStore({ calibration: STORED_CALIBRATION });

    expect(findPhotoMarkings(access.repositories, PHOTO.id)?.calibration).toBe(STORED_CALIBRATION);
  });

  it('reads a broken reference measure as invalid instead of failing the editor', () => {
    const { access } = fakeCalibrationStore({ calibration: 'broken' });

    expect(findPhotoMarkings(access.repositories, PHOTO.id)?.calibration).toBe('invalid');
  });

  it('fails on any other error of the read', () => {
    const readFailed = new DatabaseError({ code: 'read-failed', entity: 'calibration' });
    const repositories = {
      photo: { findById: () => PHOTO },
      annotation: { listByPhoto: () => [] },
      calibration: {
        getByPhoto: () => {
          throw readFailed;
        },
      },
    } as unknown as Repositories;

    expect(() => findPhotoMarkings(repositories, PHOTO.id)).toThrow(readFailed);
  });
});

describe('setting the reference measure in the photo editor', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('sets two points and a length, saves them in one call and shows lengths from then on', async () => {
    await renderEditor();
    await choose('Referenzmaß');

    expect(
      screen.getByText(
        'Dieses Foto hat noch kein Referenzmaß. Ohne Referenzmaß zeigt Heimro keine Längen.',
      ),
    ).toBeOnTheScreen();
    expect(screen.getByText(/Auf den Anfang eines bekannten Maßes/)).toBeOnTheScreen();
    await tap(100, 400);
    expect(screen.getByText('Auf das Ende des bekannten Maßes tippen.')).toBeOnTheScreen();
    expect(referenceDots()).toEqual([{ cx: 400, cy: 600 }]);
    await tap(300, 400);
    expect(referenceDots()).toEqual([
      { cx: 400, cy: 600 },
      { cx: 1200, cy: 600 },
    ]);
    await typeLength('100');
    await press('Referenzmaß speichern');

    expect(store.calls).toEqual([
      {
        id: '01900000-0000-7000-8000-0000000d0001',
        input: {
          photoId: PHOTO.id,
          pointA: { x: 0.25, y: 0.5 },
          pointB: { x: 0.75, y: 0.5 },
          realLengthCm: 100,
        },
      },
    ]);
    expect(screen.getByText(SAVED_100)).toBeOnTheScreen();
    expect(screen.getByTestId(CALIBRATION_LENGTH_TEST_ID).props.value).toBe('');
    // The saved reference measure stays drawn in this mode.
    expect(referenceDots()).toHaveLength(2);

    await selectPowerLine();

    // 1600 px at 100 cm per 800 px.
    expect(screen.getByText('Länge: ca. 200 cm')).toBeOnTheScreen();
    // Outside the mode "Referenzmaß" the reference measure is not drawn.
    expect(referenceDots()).toEqual([]);
  });

  it('reads a decimal comma and shows no length for a point', async () => {
    await renderEditor();
    await choose('Referenzmaß');
    await setTwoPoints();
    await typeLength('12,5');
    await press('Referenzmaß speichern');

    expect(store.calls[0]?.input.realLengthCm).toBe(12.5);

    await choose('Auswählen');
    await tap(200, 400);
    expect(screen.getByText('Länge: ca. 25 cm')).toBeOnTheScreen();
    await tap(200, 520);
    expect(screen.getByText(/Ausgewählt: Strom, Punkt/)).toBeOnTheScreen();
    expect(screen.queryByText(/Länge: ca\./)).toBeNull();
  });

  it('shows no length without a reference measure', async () => {
    await renderEditor();
    await selectPowerLine();

    expect(screen.getByText(/Ausgewählt: Strom, Linie/)).toBeOnTheScreen();
    expect(screen.queryByText(/Länge: ca\./)).toBeNull();
  });

  it('shows lengths from a stored reference measure and offers to replace it', async () => {
    await renderEditor({ calibration: STORED_CALIBRATION });
    await selectPowerLine();

    // 1600 px at 50 cm per 400 px.
    expect(screen.getByText('Länge: ca. 200 cm')).toBeOnTheScreen();

    await choose('Referenzmaß');
    expect(
      screen.getByText(
        'Gespeichertes Referenzmaß: 50 cm. Ein neues ersetzt es, das bisherige liegt dann im Papierkorb.',
      ),
    ).toBeOnTheScreen();
    expect(referenceDots()).toEqual([
      { cx: 400, cy: 300 },
      { cx: 800, cy: 300 },
    ]);

    await setTwoPoints();
    await typeLength('100');
    await press('Referenzmaß speichern');

    expect(store.replaced()).toEqual([STORED_CALIBRATION]);
    expect(screen.getByText(SAVED_100)).toBeOnTheScreen();
    await selectPowerLine();
    expect(screen.getByText('Länge: ca. 200 cm')).toBeOnTheScreen();
  });

  it.each([
    ['', 'Die Länge fehlt. Die Länge zwischen den beiden Punkten in cm eingeben.'],
    ['   ', 'Die Länge fehlt. Die Länge zwischen den beiden Punkten in cm eingeben.'],
    ['0', 'Die Länge muss größer als 0 cm sein. Die Länge zwischen den beiden Punkten eingeben.'],
    ['-20', 'Die Länge muss größer als 0 cm sein. Die Länge zwischen den beiden Punkten eingeben.'],
    [
      'zwei Meter',
      'Die Länge ist keine Zahl. Nur Ziffern und höchstens ein Komma eingeben, zum Beispiel 12,5.',
    ],
  ])('refuses the length %p with a message and saves nothing', async (text, message) => {
    await renderEditor();
    await choose('Referenzmaß');
    await setTwoPoints();
    await typeLength(text);
    await press('Referenzmaß speichern');

    expect(screen.getByText(message)).toBeOnTheScreen();
    expect(store.calls).toEqual([]);
    // The input stays, and typing again drops the message.
    expect(referenceDots()).toHaveLength(2);
    await typeLength('100');
    expect(screen.queryByText(message)).toBeNull();
  });

  it('refuses a length out of range with its bounds and keeps the input', async () => {
    await renderEditor();
    await choose('Referenzmaß');
    await setTwoPoints();
    await typeLength('20000');
    await press('Referenzmaß speichern');

    expect(
      screen.getByText(
        'Die Länge muss zwischen 0,1 und 10.000 cm liegen. Die Länge anpassen oder ein anderes Maß wählen.',
      ),
    ).toBeOnTheScreen();
    expect(store.active()).toBeNull();
    expect(screen.getByTestId(CALIBRATION_LENGTH_TEST_ID).props.value).toBe('20000');
  });

  it('asks for both points first', async () => {
    await renderEditor();
    await choose('Referenzmaß');
    await tap(100, 400);
    await typeLength('100');
    await press('Referenzmaß speichern');

    const message =
      'Es fehlen Punkte. Auf Anfang und Ende des bekannten Maßes im Foto tippen, dann speichern.';
    expect(screen.getByText(message)).toBeOnTheScreen();
    expect(store.calls).toEqual([]);

    // The next point answers it; the typed length stays.
    await tap(300, 400);
    expect(screen.queryByText(message)).toBeNull();
    expect(screen.getByTestId(CALIBRATION_LENGTH_TEST_ID).props.value).toBe('100');
  });

  it('refuses two points on the same spot, and a third tap starts the points anew', async () => {
    await renderEditor();
    await choose('Referenzmaß');
    await tap(100, 400);
    await tap(100, 400);
    await typeLength('100');
    await press('Referenzmaß speichern');

    const message =
      'Beide Punkte liegen an derselben Stelle. Auf das Foto tippen und Anfang und Ende neu setzen.';
    expect(screen.getByText(message)).toBeOnTheScreen();
    expect(store.active()).toBeNull();

    await tap(200, 400);
    expect(screen.queryByText(message)).toBeNull();
    expect(referenceDots()).toEqual([{ cx: 800, cy: 600 }]);
  });

  it('drops points and length with "Verwerfen"', async () => {
    await renderEditor();
    await choose('Referenzmaß');
    await setTwoPoints();
    await typeLength('100');
    await press('Verwerfen');

    expect(referenceDots()).toEqual([]);
    expect(screen.getByTestId(CALIBRATION_LENGTH_TEST_ID).props.value).toBe('');
    expect(screen.queryByRole('button', { name: 'Verwerfen' })).toBeNull();
    expect(store.calls).toEqual([]);
  });

  it('keeps the input after a failed save, takes no tap and saves again under the same ID', async () => {
    await renderEditor({ calibration: STORED_CALIBRATION });
    await choose('Referenzmaß');
    await setTwoPoints();
    await typeLength('100');
    store.queue({ kind: 'throw', error: WRITE_FAILED });
    await press('Referenzmaß speichern');

    expect(screen.getByText('Nicht gespeichert')).toBeOnTheScreen();
    // The stored reference measure is unchanged; the new one stays shown with its length.
    expect(store.active()).toBe(STORED_CALIBRATION);
    expect(referenceDots()).toHaveLength(2);
    expect(screen.getByTestId(CALIBRATION_LENGTH_TEST_ID).props.editable).toBe(false);
    await tap(200, 300);
    expect(referenceDots()).toEqual([
      { cx: 400, cy: 600 },
      { cx: 1200, cy: 600 },
    ]);
    // No other mode while it waits.
    expect(screen.getByRole('radio', { name: 'Auswählen' })).toBeDisabled();

    await press('Erneut versuchen');

    expect(store.calls.map((call) => call.id)).toEqual([
      '01900000-0000-7000-8000-0000000d0001',
      '01900000-0000-7000-8000-0000000d0001',
    ]);
    expect(screen.queryByText('Nicht gespeichert')).toBeNull();
    expect(screen.getByText(SAVED_100)).toBeOnTheScreen();
  });

  it('lets the user drop a reference measure whose save failed', async () => {
    await renderEditor();
    await choose('Referenzmaß');
    await setTwoPoints();
    await typeLength('100');
    store.queue({ kind: 'throw', error: WRITE_FAILED });
    await press('Referenzmaß speichern');

    await press('Verwerfen');

    expect(screen.queryByText('Nicht gespeichert')).toBeNull();
    expect(referenceDots()).toEqual([]);
    expect(store.active()).toBeNull();
  });

  it('reads after an uncertain save and shows the reference measure that landed', async () => {
    await renderEditor();
    await choose('Referenzmaß');
    await setTwoPoints();
    await typeLength('100');
    store.queue({ kind: 'landThenFail', error: COMMIT_FAILED });
    await press('Referenzmaß speichern');

    expect(screen.getByText('Speichern nicht bestätigt')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Verwerfen' })).toBeNull();

    await press('Neu laden');

    expect(store.calls).toHaveLength(1);
    expect(screen.queryByText('Speichern nicht bestätigt')).toBeNull();
    expect(screen.getByText(SAVED_100)).toBeOnTheScreen();
  });

  it('says so when "Neu laden" finds it not stored, and saves it again', async () => {
    await renderEditor();
    await choose('Referenzmaß');
    await setTwoPoints();
    await typeLength('100');
    store.queue({ kind: 'throw', error: COMMIT_FAILED });
    await press('Referenzmaß speichern');

    await press('Neu laden');

    expect(
      screen.getByText(
        'Das Referenzmaß ist nicht gespeichert, das bisherige ist unverändert. Erneut speichern oder verwerfen.',
      ),
    ).toBeOnTheScreen();

    await press('Erneut speichern');

    expect(store.calls.map((call) => call.id)).toEqual([
      '01900000-0000-7000-8000-0000000d0001',
      '01900000-0000-7000-8000-0000000d0001',
    ]);
    expect(screen.getByText(SAVED_100)).toBeOnTheScreen();
  });

  it('saves nothing more after a failed rollback', async () => {
    await renderEditor();
    await choose('Referenzmaß');
    await setTwoPoints();
    await typeLength('100');
    store.queue({ kind: 'throw', error: ROLLBACK_FAILED });
    await press('Referenzmaß speichern');

    expect(screen.queryByRole('button', { name: 'Referenzmaß speichern' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Erneut speichern' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Verwerfen' })).toBeNull();
    expect(store.calls).toHaveLength(1);
  });

  it('shows no length with a broken reference measure and lets the user set it again', async () => {
    await renderEditor({ calibration: 'broken' });
    await selectPowerLine();

    expect(screen.queryByText(/Länge: ca\./)).toBeNull();

    await choose('Referenzmaß');
    expect(
      screen.getByText(
        'Das gespeicherte Referenzmaß ist beschädigt, deshalb zeigt Heimro keine Längen. Die Markierungen sind unverändert. Das Referenzmaß neu setzen.',
      ),
    ).toBeOnTheScreen();
    expect(referenceDots()).toEqual([]);

    await setTwoPoints();
    await typeLength('100');
    await press('Referenzmaß speichern');

    expect(store.replaced()).toEqual(['broken']);
    expect(screen.getByText(SAVED_100)).toBeOnTheScreen();
  });

  it('keeps unsaved points when the mode changes and back', async () => {
    await renderEditor();
    await choose('Referenzmaß');
    await tap(100, 400);
    await choose('Zeichnen');

    expect(referenceDots()).toEqual([]);
    expect(screen.queryByTestId(CALIBRATION_LENGTH_TEST_ID)).toBeNull();

    await choose('Referenzmaß');
    expect(referenceDots()).toEqual([{ cx: 400, cy: 600 }]);
  });
});
