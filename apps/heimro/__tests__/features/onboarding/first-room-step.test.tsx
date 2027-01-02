// The onboarding's step "Erster Raum" alone (#298), over an in-memory fake of the Room repository.
// The way from the form of the home through this step into the camera, on the real repositories, is
// tested in __tests__/features/photos/new-photo-screen.test.tsx.
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { DatabaseError, type Floor } from '@nordbrise/home-core';
import { fireEvent, render, screen, within } from '@testing-library/react-native';
import { router } from 'expo-router';
import { AccessibilityInfo } from 'react-native';

import { FirstRoomStep } from '../../../features/onboarding/first-room-step';
import { FORM_SCROLL_TEST_ID } from '../../../features/ui/keyboard-aware-scroll';
import { syntheticFloor, syntheticProperty } from '../../../test-support/fake-read-access';
import { fakeRoomStore } from '../../../test-support/fake-room-store';

jest.mock('expo-router', () => ({
  router: { push: jest.fn() },
  useFocusEffect: jest.requireActual<typeof import('../../../test-support/fake-focus')>(
    '../../../test-support/fake-focus',
  ).fakeUseFocusEffect,
  // Nothing to hold back without a navigator; leaving-forms.test.tsx tests that the step never asks.
  usePreventRemove: () => () => undefined,
}));

const HOUSE_ID = '01900000-0000-7000-8000-0000000000a1';
const BASEMENT_ID = '01900000-0000-7000-8000-0000000000b1';
const GROUND_ID = '01900000-0000-7000-8000-0000000000b2';
const house = syntheticProperty(HOUSE_ID, 'Haus Muster');
const basement = syntheticFloor(BASEMENT_ID, HOUSE_ID, 'Keller', 0);
const ground = syntheticFloor(GROUND_ID, HOUSE_ID, 'Erdgeschoss', 1);
const UNCERTAIN = new DatabaseError({
  code: 'write-failed',
  step: 'commit',
  reason: 'error',
  entity: 'room',
});

async function renderStep(floors: readonly Floor[] = [basement, ground]) {
  const store = fakeRoomStore({ properties: [house], floors });
  const onCreated = jest.fn<(roomId: string) => void>();
  const onSkip = jest.fn<() => void>();
  await render(
    <FirstRoomStep
      access={store.access}
      property={house}
      floors={floors}
      onCreated={onCreated}
      onSkip={onSkip}
    />,
  );
  return { store, onCreated, onSkip };
}

const press = async (name: string) => {
  await fireEvent.press(screen.getByRole('button', { name }));
};
const chooseFloor = async (name: string) => {
  await fireEvent.press(screen.getByRole('radio', { name }));
};

beforeEach(() => {
  jest.mocked(router.push).mockClear();
  jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('FirstRoomStep', () => {
  it('starts with the ground floor and creates the room there with one tap', async () => {
    const { store, onCreated, onSkip } = await renderStep();
    expect(screen.getByRole('radio', { name: 'Erdgeschoss', checked: true })).toBeOnTheScreen();
    expect(screen.getByRole('radio', { name: 'Keller', checked: false })).toBeOnTheScreen();

    await press('Küche');
    // A second tap before the step is gone.
    await press('Bad');

    expect(store.rooms).toMatchObject([{ name: 'Küche', floorId: GROUND_ID }]);
    expect(onCreated.mock.calls).toEqual([[store.rooms[0]?.id]]);
    expect(onSkip).not.toHaveBeenCalled();
  });

  it('creates a room with a name of its own on the floor the user chose', async () => {
    const { store } = await renderStep();

    await chooseFloor('Keller');
    expect(screen.getByText(/^Neuer Raum in Keller[.]/)).toBeOnTheScreen();
    await fireEvent.changeText(screen.getByLabelText('Eigener Name'), 'Werkstatt');
    await press('Raum anlegen');

    expect(store.rooms).toMatchObject([{ name: 'Werkstatt', floorId: BASEMENT_ID }]);
  });

  it('asks for no floor where there is only one, whatever its name', async () => {
    const { store } = await renderStep([basement]);

    expect(screen.queryByRole('radio')).toBeNull();
    await press('Bad');

    expect(store.rooms).toMatchObject([{ name: 'Bad', floorId: BASEMENT_ID }]);
  });

  it('says why a name is refused, and stores nothing', async () => {
    const { store, onCreated } = await renderStep();

    await press('Raum anlegen');

    expect(screen.getByText(/^Der Name fehlt/)).toBeOnTheScreen();
    expect(store.rooms).toEqual([]);
    expect(onCreated).not.toHaveBeenCalled();
  });

  it('keeps the name field clear of the keyboard', async () => {
    await renderStep();

    const form = screen.getByTestId(FORM_SCROLL_TEST_ID);
    expect(form.props.automaticallyAdjustKeyboardInsets).toBe(true);
    expect(within(form).getByLabelText('Eigener Name')).toBeOnTheScreen();
  });

  // At the bottom, a double tap would hit the camera button of the overview that follows.
  it.each([
    { name: 'with floors', floors: [basement, ground] },
    { name: 'without floors', floors: [] },
  ])('offers to skip at the top, away from the camera button, $name', async ({ floors }) => {
    await renderStep(floors);

    expect(screen.getAllByRole('button')[0]).toHaveTextContent('Überspringen');
  });

  it('leads to "Geschoss anlegen" without a floor, once per double tap', async () => {
    const { onSkip } = await renderStep([]);
    expect(screen.queryByLabelText('Eigener Name')).toBeNull();

    await press('Geschoss anlegen');
    await press('Geschoss anlegen');

    expect(jest.mocked(router.push).mock.calls).toEqual([
      [{ pathname: '/floor/new', params: { propertyId: HOUSE_ID } }],
    ]);
    await press('Überspringen');
    expect(onSkip).toHaveBeenCalledTimes(1);
  });

  it('goes on with the stored room after an unclear save, and makes no second one', async () => {
    const { store, onCreated, onSkip } = await renderStep();
    store.queueFailure({ kind: 'landThenFail', error: UNCERTAIN });

    await press('Küche');
    expect(screen.getByRole('header', { name: 'Speichern nicht bestätigt' })).toBeOnTheScreen();
    // What is stored is open, so the floor cannot change under it.
    expect(screen.getByRole('radio', { name: 'Keller' })).toBeDisabled();
    await press('Neu laden');

    expect(store.rooms).toHaveLength(1);
    expect(onCreated.mock.calls).toEqual([[store.rooms[0]?.id]]);
    expect(onSkip).not.toHaveBeenCalled();
  });

  it('keeps the name when the save did not land, and saves it with the same ID', async () => {
    const { store, onCreated } = await renderStep();
    store.queueFailure({ kind: 'throw', error: UNCERTAIN });

    await press('Küche');
    await press('Neu laden');
    expect(onCreated).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Eigener Name').props.value).toBe('Küche');
    await press('Raum anlegen');

    expect(store.createCalls[1]?.id).toBe(store.createCalls[0]?.id);
    expect(onCreated).toHaveBeenCalledTimes(1);
  });

  it('says that the floor is deleted and keeps the name (#760)', async () => {
    const { store, onCreated, onSkip } = await renderStep();
    store.removeFloor(GROUND_ID);

    await press('Küche');
    await press('Neu laden');

    expect(screen.getByRole('header', { name: 'Geschoss gelöscht' })).toBeOnTheScreen();
    expect(screen.getByLabelText('Eigener Name').props.value).toBe('Küche');
    expect(onSkip).not.toHaveBeenCalled();
    expect(onCreated).not.toHaveBeenCalled();
  });

  it('says that the room is in the trash, and goes on with it once it is back (#763)', async () => {
    const { store, onCreated } = await renderStep();
    store.queueFailure({ kind: 'landThenFail', error: UNCERTAIN });
    await press('Küche');
    const roomId = store.rooms[0]?.id ?? '';
    store.removeRoom(roomId);

    await press('Neu laden');
    expect(screen.getByRole('header', { name: 'Eintrag gelöscht' })).toBeOnTheScreen();
    expect(screen.queryByText(/noch nicht angelegt/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Raum anlegen' })).toBeNull();
    expect(screen.getByLabelText('Eigener Name').props.value).toBe('Küche');
    expect(screen.getByRole('button', { name: 'Überspringen' })).toBeOnTheScreen();
    expect(onCreated).not.toHaveBeenCalled();

    store.restoreRoom(roomId);
    await press('Neu laden');
    expect(store.createCalls).toHaveLength(1);
    expect(onCreated.mock.calls).toEqual([[roomId]]);
  });

  it('renames the room that landed to the name typed since, before the camera opens (#760)', async () => {
    const { store, onCreated, onSkip } = await renderStep();
    store.queueFailure({ kind: 'landThenFail', error: UNCERTAIN });
    await press('Küche');
    await fireEvent.changeText(screen.getByLabelText('Eigener Name'), 'Werkstatt');
    await press('Neu laden');

    expect(onCreated).not.toHaveBeenCalled();
    expect(screen.getByText(/angelegt ist „Küche“/)).toBeOnTheScreen();
    // The room is on its floor already, and renaming it does not move it.
    expect(screen.getByRole('radio', { name: 'Keller' })).toBeDisabled();
    await press('Umbenennen');

    expect(store.rooms).toMatchObject([{ name: 'Werkstatt', floorId: GROUND_ID }]);
    expect(onCreated.mock.calls).toEqual([[store.rooms[0]?.id]]);
    expect(onSkip).not.toHaveBeenCalled();
  });
});
