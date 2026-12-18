// The room detail without a navigator: reads come from an in-memory fake of the Wall repository,
// and opening another screen is checked as the call of `router.push`. Here what the screen shows
// – the room's name, its walls with their photo count and newest photo, the empty state – where
// each button leads, and that it reads its walls again when the user comes back. The real routes,
// with creating "Nordwand" end to end, are tested in __tests__/app/navigation.test.tsx.
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { DatabaseError, type Photo } from '@nordbrise/home-core';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';
import { router } from 'expo-router';

import { RoomDetailScreen } from '../../../features/rooms/room-detail-screen';
import { createWallInRoom } from '../../../features/walls/save-wall';
import { DataAccessProvider } from '../../../services/data-access/data-access-context';
import { WritesBlockedError } from '../../../services/data-access/guarded-repositories';
import type { ResolveStoredFileUri } from '../../../services/files/stored-file-uri';
import { spyOnAlert, type AlertSpy } from '../../../test-support/alert-spy';
import { refocus } from '../../../test-support/fake-focus';
import { fakeTrash, withTrash, type FakeTrash } from '../../../test-support/fake-trash';
import { syntheticRoom, syntheticWall } from '../../../test-support/fake-read-access';
import {
  fakeWallStore,
  syntheticWallPhoto,
  type FakeWallStore,
} from '../../../test-support/fake-wall-store';

jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), dismissTo: jest.fn() },
  useFocusEffect: jest.requireActual<typeof import('../../../test-support/fake-focus')>(
    '../../../test-support/fake-focus',
  ).fakeUseFocusEffect,
}));

const KITCHEN_ID = '01900000-0000-7000-8000-000000000001';
const BATH_ID = '01900000-0000-7000-8000-000000000003';
const NORTH_WALL_ID = '01900000-0000-7000-8000-000000000002';
const SECOND_NORTH_WALL_ID = '01900000-0000-7000-8000-000000000004';
const BATH_WALL_ID = '01900000-0000-7000-8000-000000000005';
const MISSING_ID = '01900000-0000-7000-8000-0000000000ff';
const PHOTO_OLD = '01900000-0000-7000-8000-0000000000d1';
const PHOTO_NEW = '01900000-0000-7000-8000-0000000000d2';

/** A synthetic document directory; no real file behind it. */
const DOCUMENT = 'file:///synthetic/documents';

/** Resolves like the device does, below `DOCUMENT`. */
const resolveUri: ResolveStoredFileUri = (filePath) => `${DOCUMENT}/data/files/${filePath}`;

/** The placeholder of a missing preview is hidden from screen readers; the row's label tells. */
const HIDDEN = { includeHiddenElements: true } as const;

/** The row label of a wall without photos. */
const NORTH_NO_PHOTOS = 'Nordwand, noch keine Fotos';

/** The responder event of a finger touching down, as React Native's Pressability reads it. */
const TOUCH_DOWN = {
  nativeEvent: {
    touches: [],
    changedTouches: [],
    pageX: 0,
    pageY: 0,
    locationX: 0,
    locationY: 0,
    timestamp: 0,
  },
  persist: () => undefined,
  currentTarget: { measure: () => undefined },
};

function store(
  walls = [syntheticWall(NORTH_WALL_ID, KITCHEN_ID, 'Nordwand')],
  photos: readonly Photo[] = [],
) {
  return fakeWallStore({
    rooms: [syntheticRoom(KITCHEN_ID, 'Küche'), syntheticRoom(BATH_ID, 'Bad')],
    walls: [...walls, syntheticWall(BATH_WALL_ID, BATH_ID, 'Südwand')],
    photos,
  });
}

async function renderScreen(
  walls: FakeWallStore,
  roomId = KITCHEN_ID,
  resolve: ResolveStoredFileUri = resolveUri,
) {
  await render(
    <DataAccessProvider value={walls.access}>
      <RoomDetailScreen roomId={roomId} resolveUri={resolve} />
    </DataAccessProvider>,
  );
}

/** Two photos of the north wall, the second taken later, and one of the bathroom's wall. */
const NORTH_PHOTOS = [
  syntheticWallPhoto(PHOTO_NEW, KITCHEN_ID, NORTH_WALL_ID, 2_000),
  syntheticWallPhoto(PHOTO_OLD, KITCHEN_ID, NORTH_WALL_ID, 1_000),
  syntheticWallPhoto('01900000-0000-7000-8000-0000000000d3', BATH_ID, BATH_WALL_ID),
];

/** The `uri` of the preview image `testID`, or null if it shows none. */
function previewUri(testId = 'wall-preview'): string | null {
  const preview = screen.queryByTestId(testId);
  if (preview === null) return null;
  const source: unknown = preview.props.source;
  return typeof source === 'object' && source !== null && 'uri' in source
    ? String(source.uri)
    : null;
}

describe('RoomDetailScreen', () => {
  beforeEach(() => {
    jest.mocked(router.push).mockClear();
  });

  it("shows the room's name and only its own walls, with the ways to rename and to create a wall", async () => {
    await renderScreen(store());

    expect(screen.getByRole('header', { name: 'Küche' })).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: 'Wände' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: NORTH_NO_PHOTOS })).toBeOnTheScreen();
    expect(screen.queryByText('Südwand')).toBeNull();
    expect(screen.getByRole('button', { name: 'Umbenennen' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Wand anlegen' })).toBeOnTheScreen();
    expect(
      screen.queryByText(
        'In diesem Raum gibt es noch keine Wände. Mit „Wand anlegen“ die erste anlegen.',
      ),
    ).toBeNull();
  });

  it('shows a wall without photos with a placeholder and the hint that there are none yet', async () => {
    await renderScreen(store());

    expect(screen.getByText('Nordwand')).toBeOnTheScreen();
    expect(screen.getByText('Noch keine Fotos')).toBeOnTheScreen();
    expect(screen.getByTestId('wall-preview-empty')).toBeOnTheScreen();
    expect(screen.queryByTestId('wall-preview')).toBeNull();
  });

  it("shows a wall's photo count and its newest photo as the preview", async () => {
    await renderScreen(store(undefined, NORTH_PHOTOS));

    expect(screen.getByRole('button', { name: 'Nordwand, 2 Fotos' })).toBeOnTheScreen();
    expect(screen.getByText('2 Fotos')).toBeOnTheScreen();
    expect(previewUri()).toBe(`${DOCUMENT}/data/files/photo/${PHOTO_NEW}.jpg`);
  });

  it('uses the singular for one photo', async () => {
    await renderScreen(store(undefined, NORTH_PHOTOS.slice(1)));

    expect(screen.getByRole('button', { name: 'Nordwand, 1 Foto' })).toBeOnTheScreen();
    expect(screen.getByText('1 Foto')).toBeOnTheScreen();
    expect(previewUri()).toBe(`${DOCUMENT}/data/files/photo/${PHOTO_OLD}.jpg`);
  });

  it('formats a large count with the format locale', async () => {
    const many = Array.from({ length: 1_200 }, (_, index) =>
      syntheticWallPhoto(
        `01900000-0000-7000-8000-${(0xe0000 + index).toString(16).padStart(12, '0')}`,
        KITCHEN_ID,
        NORTH_WALL_ID,
      ),
    );
    await renderScreen(store(undefined, many));

    expect(screen.getByRole('button', { name: 'Nordwand, 1.200 Fotos' })).toBeOnTheScreen();
  });

  it('shows a placeholder instead of the preview when the file fails to load, without a crash', async () => {
    await renderScreen(store(undefined, NORTH_PHOTOS));

    await fireEvent(screen.getByTestId('wall-preview'), 'error', {
      nativeEvent: { error: 'file not found' },
    });

    expect(screen.queryByTestId('wall-preview')).toBeNull();
    expect(screen.getByTestId('wall-preview-unavailable', HIDDEN)).toBeOnTheScreen();
    expect(screen.getByText('Vorschau nicht verfügbar', HIDDEN)).toBeOnTheScreen();
    // The count and the way to the wall stay.
    await fireEvent.press(screen.getByRole('button', { name: 'Nordwand, 2 Fotos' }));
    expect(router.push).toHaveBeenCalledWith({
      pathname: '/wall/[wallId]',
      params: { wallId: NORTH_WALL_ID },
    });
  });

  it('shows a placeholder when the stored path names no file', async () => {
    await renderScreen(store(undefined, NORTH_PHOTOS), KITCHEN_ID, () => null);

    expect(screen.queryByTestId('wall-preview')).toBeNull();
    expect(screen.getByTestId('wall-preview-unavailable', HIDDEN)).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Nordwand, 2 Fotos' })).toBeOnTheScreen();
  });

  it('explains a failed read of the photo summaries and reads again on "Erneut versuchen"', async () => {
    const walls = store(undefined, NORTH_PHOTOS);
    walls.queuePhotoReadFailure(new DatabaseError({ code: 'read-failed', entity: 'photo' }));
    await renderScreen(walls);

    expect(screen.getByRole('header', { name: 'Daten nicht geladen' })).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Erneut versuchen' }));

    expect(screen.getByRole('button', { name: 'Nordwand, 2 Fotos' })).toBeOnTheScreen();
  });

  it('says that the room has no walls yet and how to create the first', async () => {
    await renderScreen(store([]));

    expect(
      screen.getByText(
        'In diesem Raum gibt es noch keine Wände. Mit „Wand anlegen“ die erste anlegen.',
      ),
    ).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Wand anlegen' })).toBeOnTheScreen();
  });

  it('shows two walls of the same name each as its own row', async () => {
    await renderScreen(
      store([
        syntheticWall(NORTH_WALL_ID, KITCHEN_ID, 'Nordwand'),
        syntheticWall(SECOND_NORTH_WALL_ID, KITCHEN_ID, 'Nordwand'),
      ]),
    );

    const rows = screen.getAllByRole('button', { name: NORTH_NO_PHOTOS });
    expect(rows).toHaveLength(2);
    const [, second] = rows;
    if (second === undefined) throw new Error('expected a second row');
    await fireEvent.press(second);

    expect(router.push).toHaveBeenCalledWith({
      pathname: '/wall/[wallId]',
      params: { wallId: SECOND_NORTH_WALL_ID },
    });
  });

  it('opens the wall detail of a tapped wall', async () => {
    await renderScreen(store());

    await fireEvent.press(screen.getByRole('button', { name: NORTH_NO_PHOTOS }));

    expect(router.push).toHaveBeenCalledWith({
      pathname: '/wall/[wallId]',
      params: { wallId: NORTH_WALL_ID },
    });
  });

  it('gives a wall row a touch target of at least 48 and shows the press', async () => {
    await renderScreen(store());
    const rowStyle = () =>
      StyleSheet.flatten(screen.getByRole('button', { name: NORTH_NO_PHOTOS }).props.style);

    const atRest = rowStyle();
    // The finger touches down: Pressable shows its pressed style until it is released.
    await fireEvent(
      screen.getByRole('button', { name: NORTH_NO_PHOTOS }),
      'responderGrant',
      TOUCH_DOWN,
    );
    const whilePressed = rowStyle();

    expect(atRest.minHeight).toBeGreaterThanOrEqual(48);
    expect(whilePressed.backgroundColor).not.toBe(atRest.backgroundColor);
  });

  it('opens "Wand anlegen" and "Raum umbenennen" for this room', async () => {
    await renderScreen(store());

    await fireEvent.press(screen.getByRole('button', { name: 'Wand anlegen' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Umbenennen' }));

    expect(jest.mocked(router.push).mock.calls).toEqual([
      [{ pathname: '/wall/new', params: { roomId: KITCHEN_ID } }],
      [{ pathname: '/room/rename', params: { roomId: KITCHEN_ID } }],
    ]);
  });

  it('shows a wall created on the screen above when the user comes back', async () => {
    const walls = store();
    await renderScreen(walls);

    createWallInRoom(walls.access.repositories, {
      wallId: SECOND_NORTH_WALL_ID,
      roomId: KITCHEN_ID,
      name: 'Ostwand',
    });
    await refocus();

    expect(screen.getByRole('button', { name: 'Ostwand, noch keine Fotos' })).toBeOnTheScreen();
  });

  it('explains a failed read of the walls and reads again on "Erneut versuchen"', async () => {
    const walls = store();
    walls.queueReadFailure(new DatabaseError({ code: 'read-failed', entity: 'wall' }));
    await renderScreen(walls);

    expect(screen.getByRole('header', { name: 'Daten nicht geladen' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Zu Home' })).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Erneut versuchen' }));

    expect(screen.getByRole('button', { name: NORTH_NO_PHOTOS })).toBeOnTheScreen();
  });

  it('says that the room is gone for an unknown room ID, with the way back to Home', async () => {
    await renderScreen(store(), MISSING_ID);

    expect(screen.getByRole('header', { name: 'Raum nicht gefunden' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Zu Home' })).toBeOnTheScreen();
  });
});

describe('RoomDetailScreen: "Raum löschen" (#37)', () => {
  beforeEach(() => {
    jest.mocked(router.dismissTo).mockClear();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  async function renderWithTrash(walls: FakeWallStore, trash: FakeTrash) {
    await render(
      <DataAccessProvider value={withTrash(walls.access, trash)}>
        <RoomDetailScreen roomId={KITCHEN_ID} resolveUri={resolveUri} />
      </DataAccessProvider>,
    );
  }

  it('A-F1-2: names 2 walls and 5 photos, and after "Löschen" moves the room and goes Home', async () => {
    const walls = store();
    const trash = fakeTrash({ wall: 2, photo: 5 }, ({ id }) => walls.removeRoom(id));
    const alert = spyOnAlert();
    await renderWithTrash(walls, trash);

    await fireEvent.press(screen.getByRole('button', { name: 'Raum löschen' }));

    expect(alert.last().title).toBe('„Küche“ löschen?');
    expect(alert.last().message).toBe(
      'Der Raum kommt mit allem, was darin ist, in den Papierkorb: 2 Wände, 5 Fotos. Von dort lässt sich alles wiederherstellen.',
    );
    await alert.press('Löschen');

    expect(trash.moved).toEqual([{ entity: 'room', id: KITCHEN_ID }]);
    expect(router.dismissTo).toHaveBeenCalledWith('/');
  });

  it.each([
    ['"Abbrechen"', (alert: AlertSpy) => alert.press('Abbrechen')],
    ['closing the dialog', (alert: AlertSpy) => alert.dismiss()],
  ])('writes nothing and stays after %s', async (_how, cancel) => {
    const trash = fakeTrash({ wall: 1 });
    const alert = spyOnAlert();
    await renderWithTrash(store(), trash);

    await fireEvent.press(screen.getByRole('button', { name: 'Raum löschen' }));
    await cancel(alert);

    expect(trash.calls).toEqual([`count room ${KITCHEN_ID}`]);
    expect(trash.moved).toEqual([]);
    expect(router.dismissTo).not.toHaveBeenCalled();
    expect(screen.getByRole('header', { name: 'Küche' })).toBeOnTheScreen();
  });

  it('starts one dialog only, however often the button is tapped', async () => {
    const trash = fakeTrash({});
    const alert = spyOnAlert();
    await renderWithTrash(store(), trash);

    await fireEvent.press(screen.getByRole('button', { name: 'Raum löschen' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Raum löschen' }));

    expect(alert.shown()).toHaveLength(1);
    await alert.press('Abbrechen');
    await fireEvent.press(screen.getByRole('button', { name: 'Raum löschen' }));
    expect(alert.shown()).toHaveLength(2);
  });

  it('after a failed write says that nothing was deleted, keeps the room and stays', async () => {
    const trash = fakeTrash({ wall: 1 });
    trash.queueMoveFailure(
      new DatabaseError({
        code: 'write-failed',
        step: 'statement',
        reason: 'error',
        entity: 'room',
      }),
    );
    const alert = spyOnAlert();
    await renderWithTrash(store(), trash);

    await fireEvent.press(screen.getByRole('button', { name: 'Raum löschen' }));
    await alert.press('Löschen');

    expect(alert.last().title).toBe('Nicht gelöscht');
    expect(alert.last().message).toContain('Es wurde nichts geändert.');
    await alert.press('Schließen');
    expect(trash.moved).toEqual([]);
    expect(router.dismissTo).not.toHaveBeenCalled();
    expect(screen.getByRole('header', { name: 'Küche' })).toBeOnTheScreen();
  });

  it('reads again after "Neu laden" when the room was gone already', async () => {
    const walls = store();
    const trash = fakeTrash({});
    trash.queueMoveFailure(
      new DatabaseError({ code: 'entity-deleted', entity: 'room', id: KITCHEN_ID }),
    );
    const alert = spyOnAlert();
    await renderWithTrash(walls, trash);

    await fireEvent.press(screen.getByRole('button', { name: 'Raum löschen' }));
    // Meanwhile the room went to the trash on another screen.
    walls.removeRoom(KITCHEN_ID);
    await alert.press('Löschen');
    await alert.press('Neu laden');

    expect(screen.getByRole('header', { name: 'Raum nicht gefunden' })).toBeOnTheScreen();
    expect(router.dismissTo).not.toHaveBeenCalled();
  });
});

describe('RoomDetailScreen: "Wand löschen" (#163)', () => {
  const EAST_WALL_ID = '01900000-0000-7000-8000-000000000006';
  const EAST_PHOTO = '01900000-0000-7000-8000-0000000000d4';

  beforeEach(() => {
    jest.mocked(router.dismissTo).mockClear();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  /** The kitchen with the north wall (2 photos) and the east wall (1 photo). */
  function twoWalls() {
    return store(
      [
        syntheticWall(NORTH_WALL_ID, KITCHEN_ID, 'Nordwand'),
        syntheticWall(EAST_WALL_ID, KITCHEN_ID, 'Ostwand'),
      ],
      [...NORTH_PHOTOS, syntheticWallPhoto(EAST_PHOTO, KITCHEN_ID, EAST_WALL_ID)],
    );
  }

  async function renderWithTrash(walls: FakeWallStore, trash: FakeTrash) {
    await render(
      <DataAccessProvider value={withTrash(walls.access, trash)}>
        <RoomDetailScreen roomId={KITCHEN_ID} resolveUri={resolveUri} />
      </DataAccessProvider>,
    );
  }

  it('offers "Wand löschen" per wall, named for screen readers by the wall', async () => {
    await renderWithTrash(twoWalls(), fakeTrash({}));

    expect(screen.getAllByText('Wand löschen')).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Nordwand löschen' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Ostwand löschen' })).toBeOnTheScreen();
  });

  it('names the wall and its photos, and after "Löschen" shows the room without it', async () => {
    const walls = twoWalls();
    const trash = fakeTrash({ photo: 2, material: 1 }, ({ id }) => walls.removeWall(id));
    const alert = spyOnAlert();
    await renderWithTrash(walls, trash);

    await fireEvent.press(screen.getByRole('button', { name: 'Nordwand löschen' }));

    expect(trash.calls).toEqual([`count wall ${NORTH_WALL_ID}`]);
    expect(alert.last().title).toBe('„Nordwand“ löschen?');
    expect(alert.last().message).toBe(
      'Die Wand kommt mit allem, was zu ihr gehört, in den Papierkorb: 2 Fotos, 1 Material. Von dort lässt sich alles wiederherstellen.',
    );
    await alert.press('Löschen');

    expect(trash.moved).toEqual([{ entity: 'wall', id: NORTH_WALL_ID }]);
    expect(router.dismissTo).not.toHaveBeenCalled();
    expect(screen.queryByText('Nordwand')).toBeNull();
    expect(screen.getByRole('header', { name: 'Küche' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Ostwand, 1 Foto' })).toBeOnTheScreen();
    expect(previewUri()).toBe(`${DOCUMENT}/data/files/photo/${EAST_PHOTO}.jpg`);
  });

  it('starts no wall dialog while the room dialog is open, and the room delete still goes Home', async () => {
    const walls = twoWalls();
    const trash = fakeTrash({ wall: 2 }, ({ id }) => walls.removeRoom(id));
    const alert = spyOnAlert();
    await renderWithTrash(walls, trash);

    await fireEvent.press(screen.getByRole('button', { name: 'Raum löschen' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Nordwand löschen' }));

    expect(alert.shown()).toHaveLength(1);
    await alert.press('Löschen');
    expect(trash.moved).toEqual([{ entity: 'room', id: KITCHEN_ID }]);
    expect(router.dismissTo).toHaveBeenCalledWith('/');
  });

  it('says that a wall without photos has none', async () => {
    const trash = fakeTrash({});
    const alert = spyOnAlert();
    await renderWithTrash(store(), trash);

    await fireEvent.press(screen.getByRole('button', { name: 'Nordwand löschen' }));

    expect(alert.last().message).toBe(
      'Die Wand hat keine Fotos und kommt in den Papierkorb. Von dort lässt sie sich wiederherstellen.',
    );
    await alert.press('Abbrechen');
  });

  it.each([
    ['"Abbrechen"', (alert: AlertSpy) => alert.press('Abbrechen')],
    ['closing the dialog', (alert: AlertSpy) => alert.dismiss()],
  ])('writes nothing and keeps the wall after %s', async (_how, cancel) => {
    const trash = fakeTrash({ photo: 2 });
    const alert = spyOnAlert();
    await renderWithTrash(twoWalls(), trash);

    await fireEvent.press(screen.getByRole('button', { name: 'Nordwand löschen' }));
    await cancel(alert);

    expect(trash.calls).toEqual([`count wall ${NORTH_WALL_ID}`]);
    expect(trash.moved).toEqual([]);
    expect(screen.getByRole('button', { name: 'Nordwand, 2 Fotos' })).toBeOnTheScreen();
  });

  it.each([
    [
      'a failed write',
      new DatabaseError({
        code: 'write-failed',
        step: 'statement',
        reason: 'error',
        entity: 'wall',
      }),
      'Es wurde nichts geändert.',
    ],
    ['blocked writes', new WritesBlockedError(), 'Es wurde nichts gelöscht.'],
  ])('after %s says that nothing was deleted and keeps the wall', async (_name, error, text) => {
    const trash = fakeTrash({ photo: 2 });
    trash.queueMoveFailure(error);
    const alert = spyOnAlert();
    await renderWithTrash(twoWalls(), trash);

    await fireEvent.press(screen.getByRole('button', { name: 'Nordwand löschen' }));
    await alert.press('Löschen');

    expect(alert.last().title).toBe('Nicht gelöscht');
    expect(alert.last().message).toContain(text);
    await alert.press('Schließen');
    expect(trash.moved).toEqual([]);
    expect(screen.getByRole('button', { name: 'Nordwand, 2 Fotos' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Ostwand, 1 Foto' })).toBeOnTheScreen();
  });

  it('reads again after "Neu laden" when the wall was gone already', async () => {
    const walls = twoWalls();
    const trash = fakeTrash({});
    trash.queueMoveFailure(
      new DatabaseError({ code: 'entity-deleted', entity: 'wall', id: NORTH_WALL_ID }),
    );
    const alert = spyOnAlert();
    await renderWithTrash(walls, trash);

    await fireEvent.press(screen.getByRole('button', { name: 'Nordwand löschen' }));
    // Meanwhile the wall went to the trash on another screen.
    walls.removeWall(NORTH_WALL_ID);
    await alert.press('Löschen');
    await alert.press('Neu laden');

    expect(screen.queryByText('Nordwand')).toBeNull();
    expect(screen.getByRole('button', { name: 'Ostwand, 1 Foto' })).toBeOnTheScreen();
  });
});
