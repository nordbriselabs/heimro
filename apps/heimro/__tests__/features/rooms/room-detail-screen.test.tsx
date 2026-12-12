// The room detail without a navigator: reads come from an in-memory fake of the Wall repository,
// and opening another screen is checked as the call of `router.push`. Here what the screen shows
// – the room's name, its walls, the empty state – where each button leads, and that it reads its
// walls again when the user comes back. The real routes, with creating "Nordwand" end to end, are
// tested in __tests__/app/navigation.test.tsx.
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { DatabaseError } from '@nordbrise/home-core';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';
import { router } from 'expo-router';

import { RoomDetailScreen } from '../../../features/rooms/room-detail-screen';
import { createWallInRoom } from '../../../features/walls/save-wall';
import { DataAccessProvider } from '../../../services/data-access/data-access-context';
import { refocus } from '../../../test-support/fake-focus';
import { syntheticRoom, syntheticWall } from '../../../test-support/fake-read-access';
import { fakeWallStore, type FakeWallStore } from '../../../test-support/fake-wall-store';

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
const MISSING_ID = '01900000-0000-7000-8000-0000000000ff';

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

function store(walls = [syntheticWall(NORTH_WALL_ID, KITCHEN_ID, 'Nordwand')]) {
  return fakeWallStore({
    rooms: [syntheticRoom(KITCHEN_ID, 'Küche'), syntheticRoom(BATH_ID, 'Bad')],
    walls: [...walls, syntheticWall('01900000-0000-7000-8000-000000000005', BATH_ID, 'Südwand')],
  });
}

async function renderScreen(walls: FakeWallStore, roomId = KITCHEN_ID) {
  await render(
    <DataAccessProvider value={walls.access}>
      <RoomDetailScreen roomId={roomId} />
    </DataAccessProvider>,
  );
}

describe('RoomDetailScreen', () => {
  beforeEach(() => {
    jest.mocked(router.push).mockClear();
  });

  it("shows the room's name and only its own walls, with the ways to rename and to create a wall", async () => {
    await renderScreen(store());

    expect(screen.getByRole('header', { name: 'Küche' })).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: 'Wände' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Nordwand' })).toBeOnTheScreen();
    expect(screen.queryByText('Südwand')).toBeNull();
    expect(screen.getByRole('button', { name: 'Umbenennen' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Wand anlegen' })).toBeOnTheScreen();
    expect(
      screen.queryByText(
        'In diesem Raum gibt es noch keine Wände. Mit „Wand anlegen“ die erste anlegen.',
      ),
    ).toBeNull();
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

    const rows = screen.getAllByRole('button', { name: 'Nordwand' });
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

    await fireEvent.press(screen.getByRole('button', { name: 'Nordwand' }));

    expect(router.push).toHaveBeenCalledWith({
      pathname: '/wall/[wallId]',
      params: { wallId: NORTH_WALL_ID },
    });
  });

  it('gives a wall row a touch target of at least 48 and shows the press', async () => {
    await renderScreen(store());
    const rowStyle = () =>
      StyleSheet.flatten(screen.getByRole('button', { name: 'Nordwand' }).props.style);

    const atRest = rowStyle();
    // The finger touches down: Pressable shows its pressed style until it is released.
    await fireEvent(screen.getByRole('button', { name: 'Nordwand' }), 'responderGrant', TOUCH_DOWN);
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

    expect(screen.getByRole('button', { name: 'Ostwand' })).toBeOnTheScreen();
  });

  it('explains a failed read of the walls and reads again on "Erneut versuchen"', async () => {
    const walls = store();
    walls.queueReadFailure(new DatabaseError({ code: 'read-failed', entity: 'wall' }));
    await renderScreen(walls);

    expect(screen.getByRole('header', { name: 'Daten nicht geladen' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Zu Home' })).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Erneut versuchen' }));

    expect(screen.getByRole('button', { name: 'Nordwand' })).toBeOnTheScreen();
  });

  it('says that the room is gone for an unknown room ID, with the way back to Home', async () => {
    await renderScreen(store(), MISSING_ID);

    expect(screen.getByRole('header', { name: 'Raum nicht gefunden' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Zu Home' })).toBeOnTheScreen();
  });
});
