// Setting two control points on both photos (#254) without a navigator: the repositories are an
// in-memory store whose `photoAlignment.set` replaces the pair's alignment like the real one (one
// call, all or nothing, refusing points too close together) or fails as queued; the transform comes
// from home-core's geometry. Taps and drags are driven with the gesture handler's own
// `fireGestureHandler`. Here: setting and moving the points, saving, every refusal with its
// message, and that a failed, uncertain or doubled save never loses or doubles an alignment.
// Synthetic data only.
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  computeAlignmentTransform,
  DatabaseError,
  type EntityId,
  type NormalizedPoint,
  type Photo,
  type PhotoAlignment,
  type PhotoAlignmentError,
  type PhotoAlignmentInput,
} from '@nordbrise/home-core';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';
import { AccessibilityInfo, StyleSheet } from 'react-native';
import { State } from 'react-native-gesture-handler';
import { fireGestureHandler, getByGestureTestId } from 'react-native-gesture-handler/jest-utils';

import { AlignScreen } from '../../../features/overlay/align-screen';
import { controlPointTestId } from '../../../features/photo-editor/marking-layer';
import {
  EDITOR_CONTENT_TEST_ID,
  EDITOR_GESTURE_IDS,
  EDITOR_IMAGE_TEST_ID,
} from '../../../features/photo-editor/photo-editor-canvas';
import type { ReadyDataAccess } from '../../../services/data-access/data-access';
import { DataAccessProvider } from '../../../services/data-access/data-access-context';
import {
  RestartRequiredError,
  type Repositories,
} from '../../../services/data-access/guarded-repositories';
import { AA_CONTROL, contrast } from '../../../test-support/contrast';
import { refocus } from '../../../test-support/fake-focus';
import { syntheticPhoto, syntheticWall } from '../../../test-support/fake-read-access';

jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), dismissTo: jest.fn() },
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
const WALL = syntheticWall(WALL_ID, '01900000-0000-7000-8000-000000000001', 'Nordwand');
// Both 1600 × 1200 px: on the 400 × 800 frame 400 pt wide and 300 pt high, 250 pt from the top.
const SHELL = syntheticPhoto('01900000-0000-7000-8000-0000000000a1', WALL_ID);
const FINISHED = syntheticPhoto('01900000-0000-7000-8000-0000000000a3', WALL_ID, {
  stage: 'finished',
});

const OLD: PhotoAlignment = {
  id: '01900000-0000-7000-8000-0000000000e0',
  basePhotoId: FINISHED.id,
  overlayPhotoId: SHELL.id,
  transform: { tx: 0, ty: 0, scale: 1, rotation: 0 },
  controlPoints: [
    { base: { x: 0.25, y: 0.5 }, overlay: { x: 0.25, y: 0.5 } },
    { base: { x: 0.75, y: 0.5 }, overlay: { x: 0.75, y: 0.5 } },
  ],
  errorPx: 0,
  createdAt: 1,
  updatedAt: 1,
  deletedAt: null,
};

const HIDDEN = { includeHiddenElements: true } as const;

const WRITE_FAILED = new DatabaseError({
  code: 'write-failed',
  entity: 'photo_alignment',
  step: 'statement',
  reason: 'error',
});
const STORAGE_FULL = new DatabaseError({
  code: 'write-failed',
  entity: 'photo_alignment',
  step: 'statement',
  reason: 'storage-full',
});
const COMMIT_FAILED = new DatabaseError({
  code: 'write-failed',
  entity: null,
  step: 'commit',
  reason: 'error',
});
const ROLLBACK_FAILED = new DatabaseError({ code: 'rollback-failed' });
const READ_FAILED = new DatabaseError({ code: 'read-failed', entity: 'photo_alignment' });
const DAMAGED = new DatabaseError({
  code: 'invalid-stored-value',
  table: 'photo_alignment',
  id: OLD.id,
  column: 'transform',
  reason: 'not-json',
});

/** How the next `photoAlignment.set` ends instead of storing, or after it (a landed commit). */
type QueuedSet =
  | { readonly kind: 'throw'; readonly error: unknown }
  | { readonly kind: 'landThenFail'; readonly error: unknown }
  | { readonly kind: 'refuse'; readonly error: PhotoAlignmentError };

/** home-core's minimum distance (ADR-0043 §3), for photos of 1600 × 1200 px. */
function tooClose(a: NormalizedPoint, b: NormalizedPoint): boolean {
  return !(Math.hypot((b.x - a.x) * 1600, (b.y - a.y) * 1200) >= 16);
}

function fakeAlignmentStore(stored: PhotoAlignment | null, startPhotos: readonly Photo[]) {
  let active = stored;
  let photos = startPhotos;
  let photoReads = 0;
  const queued: QueuedSet[] = [];
  const failedReads: unknown[] = [];
  const failedPhotoReads: unknown[] = [];
  const calls: { id: EntityId; input: PhotoAlignmentInput }[] = [];
  let nextId = 0;

  const set: Repositories['photoAlignment']['set'] = (id, input) => {
    calls.push({ id, input });
    const next = queued.shift();
    if (next?.kind === 'refuse') return { ok: false, error: next.error };
    const [first, second] = input.controlPoints;
    for (const photo of ['base', 'overlay'] as const) {
      if (tooClose(first[photo], second[photo])) {
        return { ok: false, error: { kind: 'points-too-close', photo } };
      }
    }
    if (active?.id === id) {
      throw new DatabaseError({ code: 'entity-exists', entity: 'photo_alignment', id });
    }
    if (next?.kind === 'throw') throw next.error;
    const transform = computeAlignmentTransform(input.controlPoints, FINISHED, SHELL);
    if (!transform.ok) throw new Error(`test: ${transform.error}`);
    const value: PhotoAlignment = { ...OLD, ...input, id, transform: transform.value };
    active = value;
    if (next?.kind === 'landThenFail') throw next.error;
    return { ok: true, value };
  };

  const repositories = {
    wall: { findById: (id: EntityId) => (id === WALL_ID ? WALL : null) },
    photo: {
      findById: (id: EntityId) => photos.find((photo) => photo.id === id) ?? null,
      listByWall: () => {
        photoReads += 1;
        if (failedPhotoReads.length > 0) throw failedPhotoReads.shift();
        return photos;
      },
    },
    photoAlignment: {
      getByPair: () => {
        if (failedReads.length > 0) throw failedReads.shift();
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
    photoReads: () => photoReads,
    queue: (next: QueuedSet) => queued.push(next),
    failNextRead: (error: unknown) => failedReads.push(error),
    failNextPhotoRead: (error: unknown) => failedPhotoReads.push(error),
    setPhotos: (next: readonly Photo[]) => {
      photos = next;
    },
  };
}

let store: ReturnType<typeof fakeAlignmentStore>;

interface Setup {
  readonly stored?: PhotoAlignment | null;
  readonly photos?: readonly Photo[];
  readonly baseId?: string;
  readonly overlayId?: string;
  readonly resolveUri?: (filePath: string) => string | null;
  readonly prepare?: () => void;
}

async function renderAlign({
  stored = null,
  photos = [SHELL, FINISHED],
  baseId = FINISHED.id,
  overlayId = SHELL.id,
  resolveUri = (filePath) => `file:///document/data/files/${filePath}`,
  prepare,
}: Setup = {}) {
  store = fakeAlignmentStore(stored, photos);
  prepare?.();
  await render(
    <DataAccessProvider value={store.access}>
      <AlignScreen wallId={WALL_ID} baseId={baseId} overlayId={overlayId} resolveUri={resolveUri} />
    </DataAccessProvider>,
  );
}

/** Lays out the shown photo's frame; a photo shown anew starts without a size. */
async function layOut() {
  await fireEvent(screen.getByTestId(EDITOR_CONTENT_TEST_ID).parent as never, 'layout', {
    nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 800 } },
  });
}

/** Fires a tap at `x`/`y` in the frame, outside `act`, so several can share one render. */
function fireTap(x: number, y: number) {
  fireGestureHandler(getByGestureTestId(EDITOR_GESTURE_IDS.tap), [
    { state: State.BEGAN, x, y },
    { state: State.ACTIVE, x, y },
    { state: State.END, x, y },
  ]);
}

async function tap(x: number, y: number) {
  await act(() => fireTap(x, y));
}

/** Drags one finger from `from` to `to`; `end` is how the gesture ends. */
async function drag(from: [number, number], to: [number, number], end: State = State.END) {
  const [x, y] = to;
  const moved = { x, y, translationX: x - from[0], translationY: y - from[1] };
  await act(() => {
    fireGestureHandler(getByGestureTestId(EDITOR_GESTURE_IDS.pan), [
      { state: State.BEGAN, x: from[0], y: from[1], translationX: 0, translationY: 0 },
      { state: State.ACTIVE, x: from[0], y: from[1], translationX: 0, translationY: 0 },
      { state: State.ACTIVE, ...moved },
      { state: end, ...moved },
    ]);
  });
}

async function press(name: string) {
  await fireEvent.press(screen.getByRole('button', { name }));
}

async function showPhoto(name: RegExp) {
  await fireEvent.press(screen.getByRole('radio', { name }));
  await layOut();
}

/** Sets both points on both photos: base (0.25, 0.5), (0.75, 0.5); overlay (0.25, 0.4), (0.75, 0.6). */
async function setAllPoints() {
  await layOut();
  await tap(100, 400);
  await tap(300, 400);
  await showPhoto(/^Überlagerungsfoto/);
  await tap(100, 370);
  await tap(300, 430);
}

const SAVE = 'Ausrichtung speichern';

beforeEach(() => {
  jest.mocked(router.back).mockClear();
});

describe('setting the points', () => {
  it('sets two points per photo, saves them as pairs in their order and goes back', async () => {
    await renderAlign();
    await layOut();
    expect(screen.getByRole('radio', { name: 'Basisfoto: 0 von 2 Punkten' })).toBeChecked();

    await tap(100, 400);
    expect(screen.getByText(/^Punkt 2: /)).toBeOnTheScreen();
    await tap(300, 400);
    expect(screen.getByRole('radio', { name: 'Basisfoto: 2 von 2 Punkten' })).toBeOnTheScreen();
    expect(screen.getByText(/^Dieselben zwei Stellen/)).toBeOnTheScreen();

    await showPhoto(/^Überlagerungsfoto: 0 von 2/);
    await tap(100, 370);
    await tap(300, 430);
    expect(screen.getByText(/^Alle Punkte sind gesetzt/)).toBeOnTheScreen();
    expect(store.calls).toHaveLength(0);

    await press(SAVE);

    expect(store.calls).toHaveLength(1);
    expect(store.calls[0]?.input).toMatchObject({
      basePhotoId: FINISHED.id,
      overlayPhotoId: SHELL.id,
    });
    const [first, second] = store.active()?.controlPoints ?? [];
    expect(first?.base.x).toBeCloseTo(0.25);
    expect(first?.base.y).toBeCloseTo(0.5);
    expect(first?.overlay.y).toBeCloseTo(0.4);
    expect(second?.base.x).toBeCloseTo(0.75);
    expect(second?.overlay.y).toBeCloseTo(0.6);
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('keeps both of two taps before the next render, and ignores a third', async () => {
    await renderAlign();
    await layOut();
    await act(() => {
      fireTap(100, 400);
      fireTap(300, 400);
    });
    await tap(200, 300);

    expect(screen.getByTestId(controlPointTestId(0), HIDDEN)).toBeOnTheScreen();
    expect(screen.getByTestId(controlPointTestId(1), HIDDEN)).toBeOnTheScreen();
    expect(screen.queryByTestId(controlPointTestId(2), HIDDEN)).toBeNull();
  });

  it('moves the point the drag starts on, and only that one', async () => {
    await renderAlign();
    await setAllPoints();

    await drag([305, 432], [345, 462]);
    // Beside every point: moves the photo, never a point.
    await drag([200, 300], [240, 300]);
    // A cancelled drag changes nothing.
    await drag([100, 370], [140, 370], State.CANCELLED);
    await press(SAVE);

    const [first, second] = store.active()?.controlPoints ?? [];
    expect(first?.overlay.x).toBeCloseTo(0.25);
    expect(first?.overlay.y).toBeCloseTo(0.4);
    expect(second?.overlay.x).toBeCloseTo(0.85);
    expect(second?.overlay.y).toBeCloseTo(0.7);
    expect(second?.base.x).toBeCloseTo(0.75);
  });

  it('removes the points of the shown photo only', async () => {
    await renderAlign();
    await setAllPoints();
    await press('Punkte dieses Fotos entfernen');

    expect(screen.getByRole('radio', { name: /^Überlagerungsfoto: 0 von 2/ })).toBeOnTheScreen();
    expect(screen.getByRole('radio', { name: /^Basisfoto: 2 von 2/ })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Punkte dieses Fotos entfernen' })).toBeNull();
  });

  it('shows every button on the black screen, also the retry of a failed read (#634)', async () => {
    await renderAlign({ prepare: () => store.failNextRead(READ_FAILED) });
    await setAllPoints();

    const buttons = screen.getAllByRole('button');
    expect(buttons).toHaveLength(4);
    for (const button of buttons) {
      const { backgroundColor } = StyleSheet.flatten(button.props.style);
      expect(contrast(backgroundColor, '#000000')).toBeGreaterThanOrEqual(AA_CONTROL);
    }
  });

  it('starts with the points of a stored alignment and replaces it', async () => {
    await renderAlign({ stored: OLD });
    await layOut();
    expect(screen.getByText(/^Die gespeicherten Punkte sind geladen/)).toBeOnTheScreen();

    await drag([300, 400], [340, 400]);
    await press(SAVE);

    expect(store.active()?.id).not.toBe(OLD.id);
    expect(store.active()?.controlPoints[1].base.x).toBeCloseTo(0.85);
    expect(store.active()?.controlPoints[1].overlay).toEqual({ x: 0.75, y: 0.5 });
  });

  it('keeps the points when the user comes back, without reading again', async () => {
    await renderAlign();
    await setAllPoints();
    const reads = store.photoReads();
    await refocus();

    expect(store.photoReads()).toBe(reads);
    expect(screen.getByRole('radio', { name: /^Basisfoto: 2 von 2/ })).toBeOnTheScreen();
  });
});

describe('a stored alignment that cannot be read', () => {
  const NOT_READ = /^Heimro konnte nicht lesen, ob .* Speichern ersetzt sie\.$/;
  const LOADED = /^Die gespeicherten Punkte sind geladen/;
  const KEPT = /^Für diese beiden Fotos ist schon eine Ausrichtung gespeichert\. Die neu gesetzten/;

  it('says that saving replaces it and loads its points on "Erneut versuchen"', async () => {
    await renderAlign({ stored: OLD, prepare: () => store.failNextRead(READ_FAILED) });
    expect(screen.getByText(NOT_READ)).toBeOnTheScreen();
    expect(screen.getByRole('radio', { name: 'Basisfoto: 0 von 2 Punkten' })).toBeOnTheScreen();

    await press('Erneut versuchen');

    expect(screen.queryByText(NOT_READ)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Erneut versuchen' })).toBeNull();
    expect(screen.getByText(LOADED)).toBeOnTheScreen();
    expect(screen.getByRole('radio', { name: 'Basisfoto: 2 von 2 Punkten' })).toBeOnTheScreen();
    expect(
      screen.getByRole('radio', { name: 'Überlagerungsfoto: 2 von 2 Punkten' }),
    ).toBeOnTheScreen();
    expect(store.calls).toHaveLength(0);
  });

  it('keeps the points already set when the retry finds an alignment, and says so', async () => {
    await renderAlign({ stored: OLD, prepare: () => store.failNextRead(READ_FAILED) });
    await setAllPoints();
    await press('Erneut versuchen');

    expect(screen.getByText(KEPT)).toBeOnTheScreen();
    expect(screen.queryByText(LOADED)).toBeNull();
    await press(SAVE);
    // The user's point, not the stored one at 0.5.
    expect(store.active()?.controlPoints[0].overlay.y).toBeCloseTo(0.4);
  });

  it('reads once on a double tap, so the loaded points do not count as set', async () => {
    await renderAlign({ stored: OLD, prepare: () => store.failNextRead(READ_FAILED) });
    const button = screen.getByRole('button', { name: 'Erneut versuchen' });
    const onPress = (button.props as { onClick: (event: { stopPropagation: () => void }) => void })
      .onClick;
    await act(() => {
      onPress({ stopPropagation: () => undefined });
      onPress({ stopPropagation: () => undefined });
    });

    expect(screen.getByText(LOADED)).toBeOnTheScreen();
  });

  it('keeps the notice, the button and the points when the retry fails as well', async () => {
    await renderAlign({ stored: OLD, prepare: () => store.failNextRead(READ_FAILED) });
    await layOut();
    await tap(100, 400);
    store.failNextRead(READ_FAILED);
    await press('Erneut versuchen');

    expect(screen.getByText(NOT_READ)).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Erneut versuchen' })).toBeOnTheScreen();
    expect(screen.getByRole('radio', { name: 'Basisfoto: 1 von 2 Punkten' })).toBeOnTheScreen();
  });

  it('drops the notice when the retry finds no alignment', async () => {
    await renderAlign({ prepare: () => store.failNextRead(READ_FAILED) });
    await press('Erneut versuchen');

    expect(screen.queryByText(NOT_READ)).toBeNull();
    expect(screen.queryByText(/Speichern ersetzt/)).toBeNull();
  });

  it('says that a damaged one is replaced, without a retry that cannot help', async () => {
    await renderAlign({ stored: OLD, prepare: () => store.failNextRead(DAMAGED) });

    expect(
      screen.getByText(
        /^Die gespeicherte Ausrichtung .* ist beschädigt.* Speichern ersetzt sie\.$/,
      ),
    ).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Erneut versuchen' })).toBeNull();
    await setAllPoints();
    await press(SAVE);
    expect(store.active()?.id).not.toBe(OLD.id);
  });

  it('asks for a restart instead of a retry where only that helps', async () => {
    // A mock of React Native's test setup that keeps the calls of the tests before.
    const announce = jest.mocked(AccessibilityInfo.announceForAccessibility);
    announce.mockClear();
    await renderAlign({
      stored: OLD,
      prepare: () => store.failNextRead(new RestartRequiredError()),
    });

    expect(screen.getByText(/^Bitte Heimro neu starten/)).toBeOnTheScreen();
    // No save works before the restart, so nothing promises that saving replaces it.
    expect(screen.queryByText(NOT_READ)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Erneut versuchen' })).toBeNull();
    // The tests run as iOS, where VoiceOver reads no live regions.
    expect(announce).toHaveBeenCalledTimes(1);
    expect(announce).toHaveBeenCalledWith(expect.stringMatching(/^Bitte Heimro neu starten/));
  });

  it('leaves "Erneut versuchen" to a failed save, so the two are never mixed up', async () => {
    await renderAlign({ stored: OLD, prepare: () => store.failNextRead(READ_FAILED) });
    await setAllPoints();
    store.queue({ kind: 'throw', error: WRITE_FAILED });
    await press(SAVE);

    expect(screen.getByText(NOT_READ)).toBeOnTheScreen();
    await press('Erneut versuchen');
    expect(store.calls).toHaveLength(2);
    expect(router.back).toHaveBeenCalledTimes(1);
  });
});

describe('refused points', () => {
  it('asks for the missing points on the photo that lacks them and writes nothing', async () => {
    await renderAlign();
    await layOut();
    await tap(100, 400);
    await tap(300, 400);
    await press(SAVE);

    expect(screen.getByText(/^Auf dem Überlagerungsfoto fehlen Punkte/)).toBeOnTheScreen();
    expect(screen.getByRole('radio', { name: /^Überlagerungsfoto/ })).toBeChecked();
    expect(store.calls).toHaveLength(0);

    await layOut();
    await tap(100, 370);
    expect(screen.queryByText(/fehlen Punkte/)).toBeNull();
  });

  it('refuses coincident points calmly, keeps the old alignment and saves once moved', async () => {
    await renderAlign({ stored: OLD });
    await showPhoto(/^Überlagerungsfoto/);
    await press('Punkte dieses Fotos entfernen');
    await tap(100, 400);
    await tap(100, 400);
    await showPhoto(/^Basisfoto/);
    await press(SAVE);

    expect(
      screen.getByText(
        'Die beiden Punkte auf dem Überlagerungsfoto liegen zu nah beieinander. Einen davon weiter weg ziehen und erneut speichern.',
      ),
    ).toBeOnTheScreen();
    expect(screen.getByRole('radio', { name: /^Überlagerungsfoto/ })).toBeChecked();
    expect(store.active()).toBe(OLD);
    expect(router.back).not.toHaveBeenCalled();

    await layOut();
    await drag([100, 400], [300, 400]);
    expect(screen.queryByText(/liegen zu nah beieinander/)).toBeNull();
    await press(SAVE);
    expect(store.active()).not.toBe(OLD);
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it.each<[PhotoAlignmentError, RegExp]>([
    [{ kind: 'transform-out-of-range' }, /^Aus diesen Punkten lässt sich keine/],
    [{ kind: 'invalid-computed-error-px' }, /^Heimro kann die Ausrichtung mit diesen Punkten/],
  ])('explains the refusal %j and lets the user correct the points', async (error, text) => {
    await renderAlign({ stored: OLD });
    store.queue({ kind: 'refuse', error });
    await press(SAVE);

    expect(screen.getByText(text)).toBeOnTheScreen();
    expect(store.active()).toBe(OLD);
    expect(screen.getByRole('button', { name: SAVE })).toBeOnTheScreen();
  });

  it.each<[PhotoAlignmentError, RegExp]>([
    [{ kind: 'invalid-photo-size' }, /keine gültige Größe gespeichert/],
    [{ kind: 'different-walls' }, /gehören nicht mehr zur selben Wand/],
  ])('offers no retry after %j, which no other points can fix', async (error, text) => {
    await renderAlign({ stored: OLD });
    await layOut();
    store.queue({ kind: 'refuse', error });
    await press(SAVE);

    expect(screen.getByText(text)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: SAVE })).toBeNull();
    await drag([300, 400], [340, 400]);
    expect(screen.getByText(text)).toBeOnTheScreen();
    expect(store.active()).toBe(OLD);
  });
});

describe('failed saves', () => {
  it('keeps the earlier alignment and the points, and saves again on "Erneut versuchen"', async () => {
    await renderAlign({ stored: OLD });
    await layOut();
    await drag([300, 400], [340, 400]);
    store.queue({ kind: 'throw', error: WRITE_FAILED });
    await press(SAVE);

    expect(store.active()).toBe(OLD);
    expect(router.back).not.toHaveBeenCalled();

    await press('Erneut versuchen');

    expect(store.active()?.controlPoints[1].base.x).toBeCloseTo(0.85);
    // The same ID on every try, so a try that landed is never stored twice.
    expect(new Set(store.calls.map((call) => call.id)).size).toBe(1);
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('keeps the save button when the storage is full', async () => {
    await renderAlign({ stored: OLD });
    store.queue({ kind: 'throw', error: STORAGE_FULL });
    await press(SAVE);

    expect(store.active()).toBe(OLD);
    expect(screen.getByRole('button', { name: SAVE })).toBeOnTheScreen();
  });

  it('leaves without a second write when "Neu laden" finds an uncertain save landed', async () => {
    await renderAlign({ stored: OLD });
    await layOut();
    store.queue({ kind: 'landThenFail', error: COMMIT_FAILED });
    await press(SAVE);

    // What is stored is open: nothing saves and no point moves until it has been read.
    expect(screen.queryByRole('button', { name: SAVE })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Punkte dieses Fotos entfernen' })).toBeNull();
    await press('Neu laden');

    expect(store.calls).toHaveLength(1);
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('says that an uncertain save did not land and saves again under the same ID', async () => {
    await renderAlign({ stored: OLD });
    store.queue({ kind: 'throw', error: COMMIT_FAILED });
    await press(SAVE);
    store.failNextRead(READ_FAILED);
    await press('Neu laden');
    expect(screen.queryByRole('button', { name: SAVE })).toBeNull();
    // After a failed read, the button reads again and never saves.
    await press('Erneut versuchen');

    expect(store.calls).toHaveLength(1);
    expect(screen.getByText(/^Die Ausrichtung ist nicht gespeichert/)).toBeOnTheScreen();
    expect(store.active()).toBe(OLD);

    await press(SAVE);
    expect(store.calls[1]?.id).toBe(store.calls[0]?.id);
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('never saves again after a failed rollback', async () => {
    await renderAlign({ stored: OLD });
    store.queue({ kind: 'throw', error: ROLLBACK_FAILED });
    await press(SAVE);

    expect(screen.getByText('Bitte Heimro neu starten')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: SAVE })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Erneut versuchen' })).toBeNull();
  });

  it('saves once on a double tap', async () => {
    await renderAlign({ stored: OLD });
    const button = screen.getByRole('button', { name: SAVE });
    const onPress = (button.props as { onClick: (event: { stopPropagation: () => void }) => void })
      .onClick;
    await act(() => {
      onPress({ stopPropagation: () => undefined });
      onPress({ stopPropagation: () => undefined });
    });

    expect(store.calls).toHaveLength(1);
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('writes nothing when the user closes the screen', async () => {
    await renderAlign({ stored: OLD });
    await press('Schließen');
    // A second tap would leave the overlay below as well.
    await press('Schließen');

    expect(store.calls).toHaveLength(0);
    expect(store.active()).toBe(OLD);
    expect(router.back).toHaveBeenCalledTimes(1);

    // Still mounted while it slides away: a late tap on save writes nothing.
    await press(SAVE);
    expect(store.calls).toHaveLength(0);
  });
});

describe('photos that cannot be aligned', () => {
  it.each([
    ['a missing photo', { photos: [FINISHED] }, 'Fotos nicht gefunden'],
    ['the same photo twice', { overlayId: FINISHED.id }, 'Fotos nicht gefunden'],
    [
      'a photo without a valid size',
      { photos: [{ ...SHELL, widthPx: 0 }, FINISHED] },
      'Ausrichten nicht möglich',
    ],
  ] satisfies [string, Setup, string][])('explains %s and leads back', async (_c, setup, title) => {
    await renderAlign(setup);

    expect(screen.getByRole('header', { name: title })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: SAVE })).toBeNull();
    await press('Schließen');
    // A second tap would leave the overlay below as well.
    await press('Schließen');
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('explains a failed photo read with a retry', async () => {
    await renderAlign({ prepare: () => store.failNextPhotoRead(READ_FAILED) });
    await press('Erneut versuchen');

    expect(screen.getByRole('button', { name: SAVE })).toBeOnTheScreen();
  });

  it('explains a file that does not load and loads it again, keeping the points', async () => {
    await renderAlign({ stored: OLD });
    await layOut();
    await fireEvent(screen.getByTestId(EDITOR_IMAGE_TEST_ID), 'error');
    expect(screen.getByText('Basisfoto kann nicht angezeigt werden')).toBeOnTheScreen();

    await press('Erneut versuchen');
    await layOut();
    expect(screen.getByTestId(EDITOR_IMAGE_TEST_ID)).toBeOnTheScreen();
    expect(screen.getByRole('radio', { name: 'Basisfoto: 2 von 2 Punkten' })).toBeOnTheScreen();
  });

  it('offers no retry for a photo without a valid path', async () => {
    await renderAlign({ resolveUri: () => null });

    expect(screen.getByText('Basisfoto kann nicht angezeigt werden')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Erneut versuchen' })).toBeNull();
    expect(screen.queryByText(/Erneut versuchen/)).toBeNull();
  });
});
