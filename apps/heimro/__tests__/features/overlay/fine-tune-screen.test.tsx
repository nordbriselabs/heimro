// Adjusting a stored alignment by hand (#255) without a navigator: the repositories are an
// in-memory store whose `photoAlignment.update` stores the rounded transform like the real one, or
// fails as queued. Gestures are driven with the gesture handler's own `fireGestureHandler`. Here:
// moving, zooming and turning, the step buttons, saving, cancelling, opening again, every refusal,
// and that a failed or uncertain save never loses the stored alignment. Synthetic data only.
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  DatabaseError,
  type AlignmentTransform,
  type EntityId,
  type Photo,
  type PhotoAlignment,
  type PhotoAlignmentError,
} from '@nordbrise/home-core';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';
import { AccessibilityInfo, StyleSheet, type ViewStyle } from 'react-native';
import { State } from 'react-native-gesture-handler';
import { fireGestureHandler, getByGestureTestId } from 'react-native-gesture-handler/jest-utils';

import { FINE_TUNE_GESTURE_IDS, FineTuneScreen } from '../../../features/overlay/fine-tune-screen';
import { COMPARISON_TEST_IDS } from '../../../features/overlay/overlay-comparison';
import type { ReadyDataAccess } from '../../../services/data-access/data-access';
import { DataAccessProvider } from '../../../services/data-access/data-access-context';
import type { Repositories } from '../../../services/data-access/guarded-repositories';
import { syntheticPhoto, syntheticWall } from '../../../test-support/fake-read-access';

jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), dismissTo: jest.fn() },
  useFocusEffect: jest.requireActual<typeof import('../../../test-support/fake-focus')>(
    '../../../test-support/fake-focus',
  ).fakeUseFocusEffect,
}));

const WALL_ID = '01900000-0000-7000-8000-000000000002';
const WALL = syntheticWall(WALL_ID, '01900000-0000-7000-8000-000000000001', 'Nordwand');
// Both 1600 × 1200 px: they fill the 400 × 300 frame, 4 px per point.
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

const WRITE_FAILED = new DatabaseError({
  code: 'write-failed',
  entity: 'photo_alignment',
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
const READ_FAILED = new DatabaseError({ code: 'read-failed', entity: 'photo_alignment' });
const DAMAGED = new DatabaseError({
  code: 'invalid-stored-value',
  table: 'photo_alignment',
  id: OLD.id,
  column: 'transform',
  reason: 'not-json',
});

/** How the next `photoAlignment.update` ends instead of storing, or after it (a landed commit). */
type QueuedUpdate =
  | { readonly kind: 'throw'; readonly error: unknown }
  | { readonly kind: 'landThenFail'; readonly error: unknown }
  | { readonly kind: 'refuse'; readonly error: PhotoAlignmentError };

function rounded({ tx, ty, scale, rotation }: AlignmentTransform): AlignmentTransform {
  const to = (value: number, factor: number) => Math.round(value * factor) / factor;
  return { tx: to(tx, 1e6), ty: to(ty, 1e6), scale: to(scale, 1e6), rotation: to(rotation, 1e4) };
}

function fakeStore(stored: PhotoAlignment | null, photos: readonly Photo[]) {
  let active = stored;
  const queued: QueuedUpdate[] = [];
  const failedReads: unknown[] = [];
  const calls: { id: EntityId; transform: AlignmentTransform }[] = [];
  const update: Repositories['photoAlignment']['update'] = (id, { transform }) => {
    calls.push({ id, transform });
    const next = queued.shift();
    if (next?.kind === 'refuse') return { ok: false, error: next.error };
    if (next?.kind === 'throw') throw next.error;
    if (active === null) throw new Error('test: no alignment');
    active = { ...active, transform: rounded(transform) };
    if (next?.kind === 'landThenFail') throw next.error;
    return { ok: true, value: active };
  };
  const repositories = {
    wall: { findById: (id: EntityId) => (id === WALL_ID ? WALL : null) },
    photo: { listByWall: () => photos },
    photoAlignment: {
      getByPair: () => {
        if (failedReads.length > 0) throw failedReads.shift();
        return active;
      },
      update,
    },
  };
  const access: ReadyDataAccess = {
    kind: 'ready',
    // Only the listed methods exist; the cast is the point of a partial fake.
    repositories: repositories as unknown as Repositories,
    newId: () => {
      throw new Error('test: fine-tuning creates no row');
    },
  };
  return {
    access,
    calls,
    active: () => active,
    remove: () => {
      active = null;
    },
    queue: (next: QueuedUpdate) => queued.push(next),
    failNextRead: (error: unknown) => failedReads.push(error),
  };
}

let store: ReturnType<typeof fakeStore>;

const resolveOnTest = (filePath: string): string | null =>
  `file:///document/data/files/${filePath}`;

async function show(resolveUri = resolveOnTest) {
  await render(
    <DataAccessProvider value={store.access}>
      <FineTuneScreen
        wallId={WALL_ID}
        baseId={FINISHED.id}
        overlayId={SHELL.id}
        resolveUri={resolveUri}
      />
    </DataAccessProvider>,
  );
}

async function layOut() {
  await fireEvent(screen.getByTestId(COMPARISON_TEST_IDS.frame), 'layout', {
    nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 300 } },
  });
}

async function renderEditor(stored: PhotoAlignment = OLD) {
  store = fakeStore(stored, [SHELL, FINISHED]);
  await show();
  await layOut();
}

/** Fires one gesture: `from` when it starts, then each of `updates`, the last one also at its end. */
function fire(
  id: keyof typeof FINE_TUNE_GESTURE_IDS,
  from: Record<string, number>,
  ...updates: Record<string, number>[]
) {
  fireGestureHandler(getByGestureTestId(FINE_TUNE_GESTURE_IDS[id]), [
    { state: State.BEGAN, ...from },
    { state: State.ACTIVE, ...from },
    ...updates.map((update) => ({ state: State.ACTIVE, ...from, ...update })),
    { state: State.END, ...from, ...updates[updates.length - 1] },
  ]);
}

async function drag(x: number, y: number) {
  await act(() =>
    fire(
      'pan',
      { translationX: 0, translationY: 0 },
      { translationX: x / 2, translationY: y / 2 },
      { translationX: x, translationY: y },
    ),
  );
}

async function press(name: string) {
  await fireEvent.press(screen.getByRole('button', { name }));
}

function overlayStyle(): ViewStyle {
  const { style } = screen.getByTestId(COMPARISON_TEST_IDS.overlay).props as { style: ViewStyle };
  return StyleSheet.flatten(style) ?? {};
}

const SAVE = 'Speichern';

beforeEach(() => {
  jest.mocked(router.back).mockClear();
});

describe('adjusting the overlay photo', () => {
  it('moves it with the finger, writes only on "Speichern" and goes back', async () => {
    await renderEditor();
    expect(overlayStyle()).toMatchObject({ left: 0, top: 0, width: 400, opacity: 0.5 });

    await drag(40, -30);

    expect(overlayStyle().left).toBeCloseTo(40);
    expect(overlayStyle().top).toBeCloseTo(-30);
    expect(store.calls).toHaveLength(0);

    await press(SAVE);

    expect(store.calls.map(({ id }) => id)).toEqual([OLD.id]);
    expect(store.active()?.transform).toEqual({ tx: 0.1, ty: -0.1, scale: 1, rotation: 0 });
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('starts each drag where the one before ended', async () => {
    await renderEditor();
    await drag(40, -30);
    await drag(20, 10);

    expect(overlayStyle().left).toBeCloseTo(60);
    expect(overlayStyle().top).toBeCloseTo(-20);
  });

  it('zooms about the place between the fingers', async () => {
    await renderEditor();
    await act(() =>
      fire('pinch', { scale: 1, focalX: 100, focalY: 0 }, { scale: 1.2 }, { scale: 1.5 }),
    );

    expect(overlayStyle().width).toBeCloseTo(600);
    // The point at 100 pt stays there: 100 - 1.5 * 100.
    expect(overlayStyle().left).toBeCloseTo(-50);
    expect(overlayStyle().top).toBeCloseTo(0);
  });

  it('turns clockwise about the place between the fingers', async () => {
    await renderEditor();
    await act(() =>
      fire('rotation', { rotation: 0, anchorX: 200, anchorY: 150 }, { rotation: Math.PI / 6 }),
    );

    expect(overlayStyle().transform).toEqual([{ rotate: expect.stringMatching(/^(30|29\.9)/) }]);
    // About its own centre, so its box stays.
    expect(overlayStyle().left).toBeCloseTo(0);
    await press(SAVE);
    expect(store.active()?.transform.rotation).toBe(30);
  });

  it('adds up zoom, turn and move that arrive before the next render', async () => {
    await renderEditor();
    await act(() => {
      fire('pinch', { scale: 1, focalX: 0, focalY: 0 }, { scale: 2 });
      fire('rotation', { rotation: 0, anchorX: 0, anchorY: 0 }, { rotation: Math.PI / 2 });
      fire('pan', { translationX: 0, translationY: 0 }, { translationX: 40, translationY: 0 });
    });
    await press(SAVE);

    expect(store.active()?.transform).toEqual({ tx: 0.1, ty: 0, scale: 2, rotation: 90 });
  });

  it.each<[string, Partial<AlignmentTransform>]>([
    ['Nach links', { tx: -0.0025, ty: 0 }],
    ['Nach rechts', { tx: 0.0025, ty: 0 }],
    ['Nach oben', { tx: 0, ty: -0.003333 }],
    ['Nach unten', { tx: 0, ty: 0.003333 }],
    ['Kleiner', { scale: 0.995025 }],
    ['Größer', { scale: 1.005 }],
    ['Nach links drehen', { rotation: -0.25 }],
    ['Nach rechts drehen', { rotation: 0.25 }],
  ])('takes a small step with "%s"', async (name, expected) => {
    await renderEditor();
    await press(name);
    await press(SAVE);

    expect(store.active()?.transform).toMatchObject(expected);
  });

  it('changes the opacity, which is never stored', async () => {
    await renderEditor();
    await fireEvent(screen.getByTestId(COMPARISON_TEST_IDS.opacity), 'accessibilityAction', {
      nativeEvent: { actionName: 'increment' },
    });

    expect(overlayStyle().opacity).toBeCloseTo(0.6);
    await press(SAVE);
    expect(store.active()?.transform).toEqual(OLD.transform);
  });

  it('goes back to the stored place on "Zurücksetzen"', async () => {
    await renderEditor();
    await drag(40, 30);
    await press('Zurücksetzen');

    expect(overlayStyle()).toMatchObject({ left: 0, top: 0 });
    expect(store.calls).toHaveLength(0);
  });

  it('ignores a gesture before the first layout', async () => {
    store = fakeStore(OLD, [SHELL, FINISHED]);
    await show();
    await drag(40, 30);
    await act(() => {
      fire('pinch', { scale: 1, focalX: 0, focalY: 0 }, { scale: 2 });
      fire('rotation', { rotation: 0, anchorX: 0, anchorY: 0 }, { rotation: 1 });
    });
    await press(SAVE);

    expect(store.active()?.transform).toEqual(OLD.transform);
  });
});

describe('the warning while adjusting (ADR-0043 §5)', () => {
  const TITLE = 'Die Ausrichtung könnte ungenau sein';
  const FAR = 'An den gesetzten Punkten weichen die beiden Fotos deutlich voneinander ab.';
  const SCALED = 'Das Überlagerungsfoto ist stark vergrößert oder verkleinert.';
  const TURNED = 'Das Überlagerungsfoto ist stark gedreht.';

  // 2 % of the base photo's width are 32 px, 8 pt in this frame.
  it('comes when the photo is moved too far and goes when it is back', async () => {
    await renderEditor();
    await drag(8, 0);
    expect(screen.queryByText(TITLE)).toBeNull();

    await drag(1, 0);
    expect(screen.getByText(TITLE)).toBeOnTheScreen();
    expect(screen.getByText(FAR)).toBeOnTheScreen();
    expect(screen.queryByText(SCALED)).toBeNull();
    expect(screen.queryByText(TURNED)).toBeNull();

    await drag(-1, 0);
    expect(screen.queryByText(TITLE)).toBeNull();
  });

  it('names a strong zoom and turn, and goes on "Zurücksetzen"', async () => {
    await renderEditor();
    await act(() => {
      fire('pinch', { scale: 1, focalX: 200, focalY: 150 }, { scale: 2.1 });
      fire('rotation', { rotation: 0, anchorX: 200, anchorY: 150 }, { rotation: Math.PI / 6 });
    });
    expect(screen.getByText(SCALED)).toBeOnTheScreen();
    expect(screen.getByText(TURNED)).toBeOnTheScreen();

    await press('Zurücksetzen');
    expect(screen.queryByText(TITLE)).toBeNull();
  });

  it('shows at once for a stored alignment beyond a threshold, and never blocks saving', async () => {
    await renderEditor({ ...OLD, transform: { ...OLD.transform, rotation: 20 } });
    expect(screen.getByText(TURNED)).toBeOnTheScreen();

    await press(SAVE);
    expect(store.calls).toHaveLength(1);
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('is read out by VoiceOver once when it comes, not with every move', async () => {
    const announce = jest.mocked(AccessibilityInfo.announceForAccessibility);
    announce.mockClear();
    await renderEditor();
    expect(announce).not.toHaveBeenCalled();

    await drag(9, 0);
    await drag(1, 0);

    expect(announce.mock.calls).toEqual([[`${TITLE}. ${FAR}`]]);
  });
});

describe('cancelling and opening again', () => {
  it('keeps the stored alignment on "Abbrechen", also after a late tap on save', async () => {
    await renderEditor();
    await drag(40, 30);
    await press('Abbrechen');
    await press('Abbrechen');
    await press(SAVE);

    expect(store.calls).toHaveLength(0);
    expect(store.active()).toBe(OLD);
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('opens a saved adjustment again and changes it further', async () => {
    await renderEditor();
    await drag(40, 0);
    await press(SAVE);
    await cleanup();

    await show();
    await layOut();
    expect(overlayStyle().left).toBeCloseTo(40);
    await drag(40, 0);
    await press(SAVE);

    expect(store.active()?.transform.tx).toBeCloseTo(0.2);
    expect(store.active()?.id).toBe(OLD.id);
  });
});

describe('failed saves', () => {
  it('keeps the adjustment and saves it on "Erneut versuchen"', async () => {
    await renderEditor();
    await drag(40, 0);
    store.queue({ kind: 'throw', error: WRITE_FAILED });
    await press(SAVE);

    expect(store.active()).toBe(OLD);
    expect(router.back).not.toHaveBeenCalled();
    expect(overlayStyle().left).toBeCloseTo(40);

    await press('Erneut versuchen');
    expect(store.active()?.transform.tx).toBe(0.1);
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('adjusts nothing while an uncertain save is open, and leaves when it landed', async () => {
    await renderEditor();
    await drag(40.123, 0);
    store.queue({ kind: 'landThenFail', error: COMMIT_FAILED });
    await press(SAVE);

    expect(screen.queryByRole('button', { name: SAVE })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Größer' })).toBeNull();
    await drag(40, 0);
    expect(overlayStyle().left).toBeCloseTo(40.123);
    await press('Neu laden');

    expect(store.calls).toHaveLength(1);
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('says that an uncertain save did not land, after a failed read as well', async () => {
    await renderEditor();
    await drag(40, 0);
    store.queue({ kind: 'throw', error: COMMIT_FAILED });
    await press(SAVE);
    store.failNextRead(READ_FAILED);
    await press('Neu laden');
    // After a failed read, the button reads again and never saves.
    await press('Erneut versuchen');

    expect(store.calls).toHaveLength(1);
    expect(screen.getByText(/^Die Änderung ist nicht gespeichert/)).toBeOnTheScreen();
    await press(SAVE);
    expect(store.active()?.transform.tx).toBe(0.1);
  });

  it('leaves when "Neu laden" finds the alignment gone', async () => {
    await renderEditor();
    store.queue({
      kind: 'throw',
      error: new DatabaseError({
        code: 'entity-deleted',
        entity: 'photo_alignment',
        id: OLD.id,
      }),
    });
    await press(SAVE);
    store.remove();
    await press('Neu laden');

    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('never saves again after a failed rollback', async () => {
    await renderEditor();
    store.queue({ kind: 'throw', error: ROLLBACK_FAILED });
    await press(SAVE);

    expect(screen.getByText('Bitte Heimro neu starten')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: SAVE })).toBeNull();
  });

  it.each<[PhotoAlignmentError, RegExp]>([
    [{ kind: 'invalid-photo-size' }, /keine gültige Größe gespeichert/],
    [{ kind: 'points-too-close', photo: 'base' }, /Punkte dieser Ausrichtung zu nah/],
  ])('offers no further save after %j', async (error, text) => {
    await renderEditor();
    store.queue({ kind: 'refuse', error });
    await press(SAVE);

    expect(screen.getByText(text)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: SAVE })).toBeNull();
    expect(screen.getByRole('button', { name: 'Abbrechen' })).toBeOnTheScreen();
    expect(store.active()).toBe(OLD);
  });

  it('explains any other refusal until the photo is adjusted again', async () => {
    await renderEditor();
    store.queue({ kind: 'refuse', error: { kind: 'transform-out-of-range' } });
    await press(SAVE);
    expect(screen.getByText(/an dieser Stelle nicht speichern/)).toBeOnTheScreen();

    await press('Zurücksetzen');
    expect(screen.queryByText(/an dieser Stelle nicht speichern/)).toBeNull();
    await press(SAVE);
    expect(router.back).toHaveBeenCalledTimes(1);
  });
});

describe('nothing to adjust', () => {
  it.each<[string, () => void, RegExp]>([
    ['no alignment', () => store.remove(), /noch nicht aufeinander ausgerichtet/],
    ['a damaged one', () => store.failNextRead(DAMAGED), /nicht lesen/],
  ])('explains %s and leads back', async (_name, prepare, text) => {
    store = fakeStore(OLD, [SHELL, FINISHED]);
    prepare();
    await show();

    expect(screen.getByRole('header', { name: 'Feinjustieren nicht möglich' })).toBeOnTheScreen();
    expect(screen.getByText(text)).toBeOnTheScreen();
    await press('Schließen');
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('explains a failed read and reads again', async () => {
    store = fakeStore(OLD, [SHELL, FINISHED]);
    store.failNextRead(READ_FAILED);
    await show();
    await press('Erneut versuchen');

    expect(screen.getByRole('button', { name: SAVE })).toBeOnTheScreen();
  });

  it('explains a photo that is gone', async () => {
    store = fakeStore(OLD, [FINISHED]);
    await show();

    expect(screen.getByRole('header', { name: 'Fotos nicht gefunden' })).toBeOnTheScreen();
  });

  it('saves nothing while a file cannot be shown, and keeps the adjustment', async () => {
    await renderEditor();
    await drag(40, 0);
    await fireEvent(screen.getByTestId(COMPARISON_TEST_IDS.overlay), 'error');

    expect(screen.getByText('Überlagerungsfoto kann nicht angezeigt werden')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: SAVE })).toBeNull();

    await press('Erneut versuchen');
    await layOut();
    expect(overlayStyle().left).toBeCloseTo(40);
  });

  it('offers no retry for a photo without a valid path', async () => {
    store = fakeStore(OLD, [SHELL, FINISHED]);
    await show(() => null);

    expect(screen.getByText('Basisfoto kann nicht angezeigt werden')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Erneut versuchen' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Abbrechen' })).toBeOnTheScreen();
  });
});
