// The overlay screen without a navigator (#252): reads come from the in-memory fake
// (`fakeReadAccess`), coming back is played with `refocus`. Here: the default pair, choosing base
// and overlay photo with the other role's photo not choosable, swapping, loading the stored
// alignment of the ordered pair (stored, none, unreadable, failed with retry), too few photos, a
// failed photo read, an unknown wall, and a chosen photo that is gone on return. Synthetic data
// only.
import { describe, expect, it, jest } from '@jest/globals';
import { DatabaseError, type Photo, type PhotoAlignment } from '@nordbrise/home-core';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';

import { OverlayScreen } from '../../../features/overlay/overlay-screen';
import type { DataAccess } from '../../../services/data-access/data-access';
import { DataAccessProvider } from '../../../services/data-access/data-access-context';
import {
  RestartRequiredError,
  type Repositories,
} from '../../../services/data-access/guarded-repositories';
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

const ROOM_ID = '01900000-0000-7000-8000-000000000001';
const WALL_ID = '01900000-0000-7000-8000-000000000002';
const MISSING_ID = '01900000-0000-7000-8000-0000000000ff';

// 22.11.2025, 23.11.2025 and 24.11.2025, 12:00 UTC.
const DAY_ONE = 1_763_812_800_000;
const DAY = 86_400_000;

const WALL = syntheticWall(WALL_ID, ROOM_ID, 'Nordwand');

// In the stored order (`takenAt`); the wall detail order puts the shell photos first.
const SHELL = syntheticPhoto('01900000-0000-7000-8000-0000000000a1', WALL_ID, {
  takenAt: DAY_ONE,
});
const BEFORE = syntheticPhoto('01900000-0000-7000-8000-0000000000a2', WALL_ID, {
  stage: 'before_plaster',
  takenAt: DAY_ONE + DAY,
});
const FINISHED = syntheticPhoto('01900000-0000-7000-8000-0000000000a3', WALL_ID, {
  stage: 'finished',
  takenAt: DAY_ONE + 2 * DAY,
});

const PHOTOS: readonly Photo[] = [SHELL, BEFORE, FINISHED];

const SHELL_LABEL = 'Foto vom 22.11.2025, Rohbau';
const BEFORE_LABEL = 'Foto vom 23.11.2025, Vor dem Verputzen';
const FINISHED_LABEL = 'Foto vom 24.11.2025, Fertig';

const STORED_TEXT = 'Für diese beiden Fotos ist eine Ausrichtung gespeichert und geladen.';
const NONE_TEXT = 'Diese beiden Fotos sind noch nicht aufeinander ausgerichtet.';

const ALIGNMENT: PhotoAlignment = {
  id: '01900000-0000-7000-8000-0000000000e1',
  basePhotoId: FINISHED.id,
  overlayPhotoId: SHELL.id,
  transform: { tx: 0.01, ty: -0.02, scale: 1.05, rotation: 1.5 },
  controlPoints: [
    { base: { x: 0.2, y: 0.3 }, overlay: { x: 0.21, y: 0.33 } },
    { base: { x: 0.8, y: 0.7 }, overlay: { x: 0.78, y: 0.72 } },
  ],
  errorPx: 1.25,
  createdAt: 1,
  updatedAt: 1,
  deletedAt: null,
};

const WARNING_TITLE = 'Die Ausrichtung könnte ungenau sein';
const WARNING_REASONS = {
  error: 'An den gesetzten Punkten weichen die beiden Fotos deutlich voneinander ab.',
  scale: 'Das Überlagerungsfoto ist stark vergrößert oder verkleinert.',
  rotation: 'Das Überlagerungsfoto ist stark gedreht.',
};

function transform(scale: number, rotation: number): PhotoAlignment['transform'] {
  return { tx: 0, ty: 0, scale, rotation };
}

const resolveUri: ResolveStoredFileUri = (filePath) => `file:///document/data/files/${filePath}`;

type GetByPair = Repositories['photoAlignment']['getByPair'];

/** A ready access over the wall, `photos` and the alignment reader `getByPair`, if given. */
function accessOver(
  options: {
    photos?: () => readonly Photo[];
    alignments?: readonly PhotoAlignment[];
    getByPair?: GetByPair;
  } = {},
): DataAccess {
  const base = fakeReadAccess({
    walls: [WALL],
    photos: PHOTOS,
    alignments: options.alignments ?? [],
  });
  if (base.kind !== 'ready') throw new Error('expected a ready access');
  const listPhotos = options.photos;
  return {
    ...base,
    repositories: {
      ...base.repositories,
      photo:
        listPhotos === undefined
          ? base.repositories.photo
          : { ...base.repositories.photo, listByWall: () => listPhotos() },
      photoAlignment:
        options.getByPair === undefined
          ? base.repositories.photoAlignment
          : { ...base.repositories.photoAlignment, getByPair: options.getByPair },
    } as Repositories,
  };
}

async function renderScreen(access: DataAccess = accessOver(), wallId: string = WALL_ID) {
  await render(
    <DataAccessProvider value={access}>
      <OverlayScreen wallId={wallId} resolveUri={resolveUri} />
    </DataAccessProvider>,
  );
}

/** The radio buttons of one role's list, in screen order: the first list is the base. */
function radios(role: 'base' | 'overlay') {
  const all = screen.getAllByRole('radio');
  const half = all.length / 2;
  return role === 'base' ? all.slice(0, half) : all.slice(half);
}

function radio(role: 'base' | 'overlay', name: string) {
  const found = radios(role).find((element) =>
    String(element.props.accessibilityLabel).startsWith(name),
  );
  if (found === undefined) throw new Error(`no ${role} option ${name}`);
  return found;
}

function checkedLabel(role: 'base' | 'overlay'): unknown {
  const checked = radios(role).filter((element) => element.props.accessibilityState?.checked);
  expect(checked).toHaveLength(1);
  return checked[0]?.props.accessibilityLabel;
}

describe('OverlayScreen', () => {
  it('starts with the newest finished photo as base and the oldest shell photo as overlay', async () => {
    await renderScreen();

    expect(screen.getByRole('header', { name: 'Nordwand' })).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: 'Basisfoto' })).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: 'Überlagerungsfoto' })).toBeOnTheScreen();
    expect(checkedLabel('base')).toBe(FINISHED_LABEL);
    expect(checkedLabel('overlay')).toBe(SHELL_LABEL);
    // Every photo of the wall is offered in both lists, in the order of the wall detail.
    expect(radios('base')).toHaveLength(3);
    expect(String(radios('base')[0]?.props.accessibilityLabel)).toContain(SHELL_LABEL);
  });

  it('never offers the photo of the other role', async () => {
    await renderScreen();

    expect(radio('base', SHELL_LABEL)).toBeDisabled();
    expect(radio('base', SHELL_LABEL).props.accessibilityLabel).toBe(
      `${SHELL_LABEL}, Schon als Überlagerungsfoto gewählt`,
    );
    expect(radio('overlay', FINISHED_LABEL)).toBeDisabled();
    expect(radio('overlay', FINISHED_LABEL).props.accessibilityLabel).toBe(
      `${FINISHED_LABEL}, Schon als Basisfoto gewählt`,
    );
    expect(screen.getByText('Schon als Basisfoto gewählt')).toBeOnTheScreen();
    expect(radio('base', BEFORE_LABEL)).toBeEnabled();

    await fireEvent.press(radio('base', SHELL_LABEL));

    expect(checkedLabel('base')).toBe(FINISHED_LABEL);
    expect(checkedLabel('overlay')).toBe(SHELL_LABEL);
  });

  it('chooses base and overlay photo', async () => {
    await renderScreen();

    await fireEvent.press(radio('base', BEFORE_LABEL));
    expect(checkedLabel('base')).toBe(BEFORE_LABEL);
    expect(radio('overlay', BEFORE_LABEL)).toBeDisabled();
    expect(radio('overlay', FINISHED_LABEL)).toBeEnabled();

    await fireEvent.press(radio('overlay', FINISHED_LABEL));
    expect(checkedLabel('overlay')).toBe(FINISHED_LABEL);
    expect(radio('base', FINISHED_LABEL)).toBeDisabled();
  });

  it('swaps base and overlay', async () => {
    await renderScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Fotos tauschen' }));

    expect(checkedLabel('base')).toBe(SHELL_LABEL);
    expect(checkedLabel('overlay')).toBe(FINISHED_LABEL);
  });

  it('loads the stored alignment of the ordered pair', async () => {
    const asked: [string, string][] = [];
    const getByPair: GetByPair = (baseId, overlayId) => {
      asked.push([baseId, overlayId]);
      return baseId === ALIGNMENT.basePhotoId && overlayId === ALIGNMENT.overlayPhotoId
        ? ALIGNMENT
        : null;
    };
    await renderScreen(accessOver({ getByPair }));

    expect(screen.getByRole('header', { name: 'Ausrichtung' })).toBeOnTheScreen();
    expect(screen.getByText(STORED_TEXT)).toBeOnTheScreen();
    expect(asked).toEqual([[FINISHED.id, SHELL.id]]);

    // The pair the other way round is another alignment.
    await fireEvent.press(screen.getByRole('button', { name: 'Fotos tauschen' }));

    expect(screen.getByText(NONE_TEXT)).toBeOnTheScreen();
    expect(asked).toEqual([
      [FINISHED.id, SHELL.id],
      [SHELL.id, FINISHED.id],
    ]);
  });

  it('says when the pair has no alignment yet', async () => {
    await renderScreen(accessOver({ alignments: [] }));

    expect(screen.getByText(NONE_TEXT)).toBeOnTheScreen();
  });

  it('shows an unreadable stored alignment as unusable, never its error', async () => {
    const getByPair: GetByPair = () => {
      throw new DatabaseError({
        code: 'invalid-stored-value',
        table: 'photo_alignment',
        id: ALIGNMENT.id,
        column: 'transform',
        reason: 'not-json',
      });
    };
    await renderScreen(accessOver({ getByPair }));

    expect(
      screen.getByText(
        'Heimro kann die gespeicherte Ausrichtung dieser beiden Fotos nicht lesen und verwendet sie deshalb nicht. Die Fotos sind unverändert. Die beiden Fotos neu ausrichten.',
      ),
    ).toBeOnTheScreen();
    expect(screen.queryByText(STORED_TEXT)).toBeNull();
    // Setting it again replaces the broken one (ADR-0043 §6).
    expect(screen.getByRole('button', { name: 'Neu ausrichten' })).toBeOnTheScreen();
    // The photos can still be chosen.
    expect(checkedLabel('base')).toBe(FINISHED_LABEL);
  });

  it('explains a failed alignment read and reads again on "Erneut versuchen"', async () => {
    let reads = 0;
    const getByPair: GetByPair = () => {
      reads += 1;
      if (reads === 1) throw new DatabaseError({ code: 'read-failed', entity: 'photo_alignment' });
      return ALIGNMENT;
    };
    await renderScreen(accessOver({ getByPair }));

    expect(screen.queryByText(STORED_TEXT)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Neu ausrichten' })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Erneut versuchen' }));

    expect(screen.getByText(STORED_TEXT)).toBeOnTheScreen();
    expect(reads).toBe(2);
  });

  it('offers no retry where only a restart helps', async () => {
    const getByPair: GetByPair = () => {
      throw new RestartRequiredError();
    };
    await renderScreen(accessOver({ getByPair }));

    expect(screen.queryByRole('button', { name: 'Erneut versuchen' })).toBeNull();
    expect(screen.queryByText(STORED_TEXT)).toBeNull();
    expect(screen.queryByText(NONE_TEXT)).toBeNull();
  });

  it.each([
    ['Fotos ausrichten', []],
    ['Neu ausrichten', [ALIGNMENT]],
  ])('opens aligning the shown pair with "%s"', async (name, alignments) => {
    jest.mocked(router.push).mockClear();
    await renderScreen(accessOver({ alignments }));

    await fireEvent.press(screen.getByRole('button', { name }));

    expect(jest.mocked(router.push).mock.calls).toEqual([
      [
        {
          pathname: '/wall/align',
          params: { wallId: WALL_ID, baseId: FINISHED.id, overlayId: SHELL.id },
        },
      ],
    ]);
  });

  it('opens fine-tuning the shown pair, only with a stored alignment', async () => {
    jest.mocked(router.push).mockClear();
    await renderScreen(accessOver({ alignments: [ALIGNMENT] }));
    await fireEvent.press(screen.getByRole('button', { name: 'Von Hand feinjustieren' }));

    expect(jest.mocked(router.push).mock.calls).toEqual([
      [
        {
          pathname: '/wall/fine-tune',
          params: { wallId: WALL_ID, baseId: FINISHED.id, overlayId: SHELL.id },
        },
      ],
    ]);

    // The pair the other way round has no alignment.
    await fireEvent.press(screen.getByRole('button', { name: 'Fotos tauschen' }));
    expect(screen.queryByRole('button', { name: 'Von Hand feinjustieren' })).toBeNull();
  });

  // The thresholds themselves are home-core's (ADR-0043 §5); here their edges reach the screen.
  // Both photos are 1600 × 1200 px, so 2 % of the width are 32 px.
  it.each<[string, Partial<PhotoAlignment>, readonly string[]]>([
    ['at every threshold', { errorPx: 32, transform: transform(2, -15) }, []],
    ['with a larger error', { errorPx: 32.01 }, [WARNING_REASONS.error]],
    ['more than twice as large', { transform: transform(2.000001, 0) }, [WARNING_REASONS.scale]],
    ['less than half as large', { transform: transform(0.499999, 0) }, [WARNING_REASONS.scale]],
    ['turned further', { transform: transform(1, 15.0001) }, [WARNING_REASONS.rotation]],
    [
      'beyond all of them',
      { errorPx: 500, transform: transform(3, -90) },
      Object.values(WARNING_REASONS),
    ],
  ])('warns calmly of an alignment %s, which stays usable', async (_name, change, expected) => {
    await renderScreen(accessOver({ alignments: [{ ...ALIGNMENT, ...change }] }));

    const shown = Object.values(WARNING_REASONS).filter((text) => screen.queryByText(text));
    expect(shown).toEqual(expected);
    expect(screen.queryAllByText(WARNING_TITLE)).toHaveLength(expected.length === 0 ? 0 : 1);
    // It only informs: the alignment is loaded and every step stays offered.
    expect(screen.getByText(STORED_TEXT)).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Von Hand feinjustieren' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Neu ausrichten' })).toBeEnabled();
  });

  it('drops the warning once the values fit, and for a pair without an alignment', async () => {
    let stored: PhotoAlignment = { ...ALIGNMENT, errorPx: 100 };
    const getByPair: GetByPair = (baseId) => (baseId === stored.basePhotoId ? stored : null);
    await renderScreen(accessOver({ getByPair }));
    expect(screen.getByText(WARNING_TITLE)).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Fotos tauschen' }));
    expect(screen.queryByText(WARNING_TITLE)).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Fotos tauschen' }));
    expect(screen.getByText(WARNING_TITLE)).toBeOnTheScreen();

    // Adjusted on another screen in the meantime.
    stored = ALIGNMENT;
    await refocus();
    expect(screen.queryByText(WARNING_TITLE)).toBeNull();
  });

  it('shows a faulty alignment instead of a warning while a photo has no valid size', async () => {
    await renderScreen(
      accessOver({
        photos: () => [{ ...SHELL, widthPx: 0 }, FINISHED],
        alignments: [{ ...ALIGNMENT, errorPx: 500 }],
      }),
    );

    expect(screen.getByText(/keine gültige Größe gespeichert/)).toBeOnTheScreen();
    expect(screen.queryByText(WARNING_TITLE)).toBeNull();
  });

  it('offers no aligning, and says why, while a photo has no valid size', async () => {
    await renderScreen(accessOver({ photos: () => [{ ...SHELL, heightPx: 0 }, FINISHED] }));

    expect(
      screen.getByText(
        'Diese beiden Fotos lassen sich nicht ausrichten, weil zu einem davon keine gültige Größe gespeichert ist. Ein anderes Foto wählen.',
      ),
    ).toBeOnTheScreen();
    expect(screen.queryByText(NONE_TEXT)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Fotos ausrichten' })).toBeNull();
  });

  it('explains that the overlay needs two photos', async () => {
    await renderScreen(accessOver({ photos: () => [SHELL] }));

    expect(screen.getByRole('header', { name: 'Zu wenige Fotos' })).toBeOnTheScreen();
    expect(
      screen.getByText(
        'Für die Überlagerung braucht diese Wand mindestens zwei Fotos. Ein weiteres Foto dieser Wand aufnehmen und die Überlagerung dann erneut öffnen.',
      ),
    ).toBeOnTheScreen();
    expect(screen.queryAllByRole('radio')).toHaveLength(0);
  });

  it('explains a failed photo read below the wall name, with a retry', async () => {
    let reads = 0;
    const photos = () => {
      reads += 1;
      if (reads === 1) throw new DatabaseError({ code: 'read-failed', entity: 'photo' });
      return PHOTOS;
    };
    await renderScreen(accessOver({ photos }));

    expect(screen.getByRole('header', { name: 'Nordwand' })).toBeOnTheScreen();
    expect(screen.queryAllByRole('radio')).toHaveLength(0);

    await fireEvent.press(screen.getByRole('button', { name: 'Erneut versuchen' }));

    expect(checkedLabel('base')).toBe(FINISHED_LABEL);
  });

  it('explains an unknown wall', async () => {
    await renderScreen(accessOver(), MISSING_ID);

    expect(screen.getByText('Wand nicht gefunden')).toBeOnTheScreen();
  });

  it('replaces a chosen photo that is gone when the user comes back', async () => {
    let photos: readonly Photo[] = PHOTOS;
    await renderScreen(accessOver({ photos: () => photos }));
    await fireEvent.press(radio('overlay', BEFORE_LABEL));
    expect(checkedLabel('overlay')).toBe(BEFORE_LABEL);

    photos = [SHELL, FINISHED];
    await refocus();

    expect(radios('base')).toHaveLength(2);
    expect(checkedLabel('base')).toBe(FINISHED_LABEL);
    expect(checkedLabel('overlay')).toBe(SHELL_LABEL);
  });
});
