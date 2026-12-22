// The one-time notice before the first drawing (#286), on the photo editor without a navigator: no
// tap sets a point before it is confirmed, only confirming stores "seen", and a "seen" that cannot
// be read or stored never gets in the way of drawing. The hints are an in-memory fake; the real
// repository is tested in home-core. Synthetic data only.
import { describe, expect, it, jest } from '@jest/globals';
import {
  DatabaseError,
  type Annotation,
  type EntityId,
  type HintKey,
  type Photo,
} from '@nordbrise/home-core';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { State } from 'react-native-gesture-handler';
import { fireGestureHandler, getByGestureTestId } from 'react-native-gesture-handler/jest-utils';

import { DRAFT_TEST_ID } from '../../../features/photo-editor/marking-layer';
import {
  EDITOR_CONTENT_TEST_ID,
  EDITOR_GESTURE_IDS,
} from '../../../features/photo-editor/photo-editor-canvas';
import { PhotoEditorScreen } from '../../../features/photo-editor/photo-editor-screen';
import type { DataAccess } from '../../../services/data-access/data-access';
import { DataAccessProvider } from '../../../services/data-access/data-access-context';
import {
  WritesBlockedError,
  type Repositories,
} from '../../../services/data-access/guarded-repositories';
import { refocus } from '../../../test-support/fake-focus';
import {
  fakeReadAccess,
  syntheticAnnotation,
  syntheticPhoto,
} from '../../../test-support/fake-read-access';

jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), dismissTo: jest.fn(), setParams: jest.fn() },
  useFocusEffect: jest.requireActual<typeof import('../../../test-support/fake-focus')>(
    '../../../test-support/fake-focus',
  ).fakeUseFocusEffect,
}));

// The shape elements as plain host elements, as in `photo-editor-screen.test.tsx`.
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

const PHOTO = syntheticPhoto(
  '01900000-0000-7000-8000-0000000000a1',
  '01900000-0000-7000-8000-000000000002',
);
/** From the left to the right edge, halfway down the photo. */
const POWER_LINE = syntheticAnnotation('01900000-0000-7000-8000-0000000000b1', PHOTO.id);
const NEW_ID = '01900000-0000-7000-8000-0000000c0001';

const TITLE = 'Vor der ersten Zeichnung';
const TEXT =
  'Die Zeichnung ist die eigene Dokumentation. Leitungen können in der Wand anders liegen als eingezeichnet. Vor dem Bohren die Stelle immer mit einem Leitungssucher prüfen.';

type HintRepository = Repositories['hint'];
type CreateAnnotation = Repositories['annotation']['create'];

/** What a test replaces: hint methods, and what each read of the photo gives. */
interface Overrides extends Partial<HintRepository> {
  readonly findPhoto?: () => Photo | null;
}

/** An access over a photo with one marking that remembers seen hints in memory. */
function accessOver(overrides: Overrides = {}) {
  const seen = new Set<HintKey>();
  const isSeen = jest.fn<HintRepository['isSeen']>(overrides.isSeen ?? ((key) => seen.has(key)));
  const markSeen = jest.fn<HintRepository['markSeen']>(
    overrides.markSeen ?? ((key) => void seen.add(key)),
  );
  const create = jest.fn<CreateAnnotation>((id: EntityId, input) => {
    const value: Annotation = syntheticAnnotation(id, input.photoId, {
      kind: input.kind,
      utilityType: input.utilityType,
      points: input.points,
      label: input.label ?? null,
    });
    return { ok: true, value };
  });
  const base = fakeReadAccess({
    photos: [PHOTO],
    annotations: [{ status: 'valid', annotation: POWER_LINE }],
  });
  if (base.kind !== 'ready') throw new Error('expected a ready access');
  const access: DataAccess = {
    ...base,
    newId: () => NEW_ID,
    repositories: {
      ...base.repositories,
      photo: { ...base.repositories.photo, findById: overrides.findPhoto ?? (() => PHOTO) },
      annotation: { ...base.repositories.annotation, create },
      hint: { isSeen, markSeen },
    },
  };
  return { access, isSeen, markSeen, create };
}

/** Lays out the canvas on a frame of 400 × 800. */
async function layOut() {
  await fireEvent(screen.getByTestId(EDITOR_CONTENT_TEST_ID).parent as never, 'layout', {
    nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 800 } },
  });
}

/** Opens the editor; `unmount` of the result leaves it. */
async function open(access: DataAccess) {
  const view = await render(
    <DataAccessProvider value={access}>
      <PhotoEditorScreen photoId={PHOTO.id} resolveUri={(path) => `file:///data/files/${path}`} />
    </DataAccessProvider>,
  );
  if (access.kind === 'ready') await layOut();
  return view;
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

const choose = (name: string) => fireEvent.press(screen.getByRole('radio', { name }));
const confirm = () => fireEvent.press(screen.getByRole('button', { name: 'Verstanden' }));

const draft = () => screen.queryByTestId(DRAFT_TEST_ID, { includeHiddenElements: true });

function expectNotice(): void {
  expect(screen.getByRole('header', { name: TITLE })).toBeOnTheScreen();
  expect(screen.getByText(TEXT)).toBeOnTheScreen();
  // Nothing to draw with yet.
  expect(screen.queryByText('Leitung einzeichnen')).toBeNull();
}

function expectDrawingWithoutNotice(): void {
  expect(screen.queryByText(TITLE)).toBeNull();
  expect(screen.getByText('Leitung einzeichnen')).toBeOnTheScreen();
}

const refuseWrite = (): never => {
  throw new WritesBlockedError();
};

const failWrite = (): never => {
  throw new DatabaseError({
    code: 'write-failed',
    step: 'statement',
    reason: 'error',
    entity: null,
  });
};

describe('the notice before the first drawing', () => {
  it('shows before any point can be set, and opening the editor stores nothing', async () => {
    const { access, markSeen, create } = accessOver();
    await open(access);

    expectNotice();
    await tap(100, 325);
    await tap(300, 475);

    expect(draft()).toBeNull();
    expect(create).not.toHaveBeenCalled();
    expect(markSeen).not.toHaveBeenCalled();
  });

  it.each([
    ['line', 'Linie', null],
    ['polyline', 'Polylinie', null],
    ['point', 'Punkt', 'Ventil'],
  ])('lets a %s be drawn right after it is confirmed', async (kind, shape, label) => {
    const { access, markSeen, create } = accessOver();
    await open(access);

    await confirm();

    expectDrawingWithoutNotice();
    expect(markSeen.mock.calls).toEqual([['hint_seen.first_drawing']]);

    await choose('Kaltwasser');
    await choose(shape);
    if (label !== null) await choose(label);
    await tap(100, 325);
    if (kind !== 'point') await tap(300, 475);
    if (kind === 'polyline') {
      await fireEvent.press(screen.getByRole('button', { name: 'Fertig' }));
    }

    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0]?.[1]).toMatchObject({ kind, utilityType: 'water_cold' });
  });

  it('stays away on return and on the next opening once confirmed', async () => {
    const { access, isSeen } = accessOver();
    const { unmount } = await open(access);
    await confirm();

    await refocus();
    expectDrawingWithoutNotice();
    expect(isSeen.mock.calls).toEqual([['hint_seen.first_drawing']]);

    await unmount();
    await open(access);
    expectDrawingWithoutNotice();
  });

  it('shows again on the next opening if it was not confirmed', async () => {
    const { access } = accessOver();
    const { unmount } = await open(access);
    await unmount();

    await open(access);

    expectNotice();
  });

  it('shows if "seen" cannot be read, and drawing works once it is confirmed', async () => {
    const { access } = accessOver({
      isSeen: () => {
        throw new DatabaseError({ code: 'read-failed', entity: null });
      },
    });
    await open(access);

    expectNotice();
    expect(screen.queryByRole('button', { name: 'Erneut versuchen' })).toBeNull();

    await confirm();
    expectDrawingWithoutNotice();
  });

  it.each([
    ['is blocked', refuseWrite],
    ['fails', failWrite],
  ])(
    'lets the user draw without an error if storing %s, and shows on the next opening',
    async (_, markSeen) => {
      const refused = accessOver({ markSeen });
      const { unmount } = await open(refused.access);

      await confirm();

      expect(refused.markSeen).toHaveBeenCalledTimes(1);
      expectDrawingWithoutNotice();
      expect(screen.queryByText(/nicht gespeichert/i)).toBeNull();
      await choose('Kaltwasser');
      await tap(100, 325);
      expect(draft()).not.toBeNull();

      await unmount();
      await open(refused.access);
      expectNotice();
    },
  );

  it('does not come back after the photo could not be read for a while', async () => {
    let readable = true;
    const { access } = accessOver({
      markSeen: refuseWrite,
      findPhoto: () => {
        if (!readable) throw new DatabaseError({ code: 'read-failed', entity: 'photo' });
        return PHOTO;
      },
    });
    await open(access);
    await confirm();

    readable = false;
    await refocus();
    expect(screen.queryByText('Leitung einzeichnen')).toBeNull();

    readable = true;
    await refocus();
    expectDrawingWithoutNotice();
  });

  it('leaves viewing, selecting and the reference measure usable', async () => {
    const { access, markSeen } = accessOver();
    await open(access);
    expect(screen.getByText('Strom: 1 Markierung')).toBeOnTheScreen();

    await choose('Auswählen');
    expect(screen.queryByText(TITLE)).toBeNull();
    await tap(200, 400);
    expect(screen.getByRole('button', { name: 'Markierung löschen' })).toBeOnTheScreen();

    await choose('Referenzmaß');
    expect(screen.queryByText(TITLE)).toBeNull();
    await tap(100, 400);
    expect(screen.getByText('Auf das Ende des bekannten Maßes tippen.')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Verwerfen' }));

    await choose('Zeichnen');
    expectNotice();
    expect(markSeen).not.toHaveBeenCalled();
  });

  it('does not show while the database is unavailable', async () => {
    await open({ kind: 'unavailable', reason: 'unexpected' });

    expect(screen.queryByText(TITLE)).toBeNull();
  });
});
