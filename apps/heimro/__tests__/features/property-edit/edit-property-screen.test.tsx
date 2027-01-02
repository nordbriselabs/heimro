// "Zuhause bearbeiten" as its route renders it, over an in-memory fake of `property.update`.
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { DatabaseError, type Property } from '@nordbrise/home-core';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';
import { HeaderHeightContext } from 'expo-router/react-navigation';
import { AccessibilityInfo, DeviceEventEmitter, Platform, StyleSheet } from 'react-native';

import {
  FORM_SCROLL_TEST_ID,
  KEYBOARD_AVOIDING_TEST_ID,
} from '../../../features/property-edit/edit-property-form';
import { EditPropertyScreen } from '../../../features/property-edit/edit-property-screen';
import type { DataAccess } from '../../../services/data-access/data-access';
import { DataAccessProvider } from '../../../services/data-access/data-access-context';
import { WritesBlockedError } from '../../../services/data-access/guarded-repositories';
import { spyOnAlert } from '../../../test-support/alert-spy';
import { refocus } from '../../../test-support/fake-focus';
import { fakeTrash, withTrash } from '../../../test-support/fake-trash';
import {
  fakePropertyEditStore,
  type FakePropertyEditStore,
} from '../../../test-support/fake-property-edit-store';
import { syntheticProperty } from '../../../test-support/fake-read-access';

// No navigator in this test: only the calls of the router are checked here; the route is tested
// with the real screens in __tests__/app/navigation.test.tsx.
jest.mock('expo-router', () => ({
  router: { back: jest.fn(), dismissTo: jest.fn() },
  useFocusEffect: jest.requireActual<typeof import('../../../test-support/fake-focus')>(
    '../../../test-support/fake-focus',
  ).fakeUseFocusEffect,
  // Nothing to hold back without a navigator; leaving-forms.test.tsx tests the question with one.
  usePreventRemove: () => () => undefined,
}));

const HOUSE_ID = '01900000-0000-7000-8000-0000000000a1';
const MISSING_ID = '01900000-0000-7000-8000-0000000000ff';
const SAVE = 'Speichern';
const NAME = 'Name';
const ADDRESS = 'Adresse (freiwillig)';
const NOT_SAVED = /^Heimro hat nachgesehen: Hier stehen Eingaben, die noch nicht gespeichert sind/;
/** A header's height, status bar included, as the stack would report it. */
const HEADER_HEIGHT = 100;

const COMMIT_FAILED = new DatabaseError({
  code: 'write-failed',
  step: 'commit',
  reason: 'error',
  entity: null,
});

function house(address: string | null = 'Musterweg 1'): Property {
  return { ...syntheticProperty(HOUSE_ID, 'Haus Muster'), address };
}

function storeWithHouse(address?: string | null): FakePropertyEditStore {
  return fakePropertyEditStore({ properties: [house(address)] });
}

async function renderScreen(access: DataAccess, propertyId: string = HOUSE_ID) {
  await render(
    <DataAccessProvider value={access}>
      <EditPropertyScreen propertyId={propertyId} />
    </DataAccessProvider>,
  );
}

async function type(label: string, text: string) {
  await fireEvent.changeText(screen.getByLabelText(label), text);
}

async function save() {
  await fireEvent.press(screen.getByRole('button', { name: SAVE }));
}

/** The "done" key of the keyboard in the name field. */
async function submitWithKeyboard() {
  await fireEvent(screen.getByLabelText(NAME), 'submitEditing');
}

/**
 * Lays the form out 24 below the header, 600 high, and opens a keyboard whose top is 500 from the
 * top of the window – as the platform reports both.
 */
async function showKeyboard() {
  await fireEvent(screen.getByTestId(KEYBOARD_AVOIDING_TEST_ID), 'layout', {
    persist: () => {},
    nativeEvent: { layout: { x: 0, y: 24, width: 400, height: 600 } },
  });
  await act(() => {
    const keyboard = { screenX: 0, screenY: 500, width: 400, height: 300 };
    for (const event of ['keyboardWillShow', 'keyboardDidShow']) {
      DeviceEventEmitter.emit(event, { endCoordinates: keyboard, duration: 0, easing: 'linear' });
    }
  });
}

function valueOf(label: string): unknown {
  return screen.getByLabelText(label).props.value;
}

/**
 * Spies on the screen reader's announcements, starting from no call: React Native's Jest setup
 * already mocks the function, and its calls of earlier tests would count otherwise.
 */
function spyOnAnnouncements() {
  const announce = jest
    .spyOn(AccessibilityInfo, 'announceForAccessibility')
    .mockImplementation(() => {});
  announce.mockClear();
  return announce;
}

afterEach(() => {
  jest.mocked(router.back).mockClear();
  jest.restoreAllMocks();
});

describe('EditPropertyScreen', () => {
  it('starts with the stored name and address', async () => {
    await renderScreen(storeWithHouse('Musterweg 1\n12345 Musterstadt').access);

    expect(valueOf(NAME)).toBe('Haus Muster');
    expect(valueOf(ADDRESS)).toBe('Musterweg 1\n12345 Musterstadt');
  });

  it('starts with an empty address field for a property without address', async () => {
    await renderScreen(storeWithHouse(null).access);

    expect(valueOf(ADDRESS)).toBe('');
  });

  it('saves the changed name and address and goes back once', async () => {
    const store = storeWithHouse();
    await renderScreen(store.access);

    await type(NAME, 'Haus am See');
    await type(ADDRESS, 'Seeweg 2\n12345 Musterstadt');
    await save();
    // A second tap before the screen is gone saves nothing more.
    await save();

    expect(store.properties()).toMatchObject([
      { name: 'Haus am See', address: 'Seeweg 2\n12345 Musterstadt' },
    ]);
    expect(store.calls).toHaveLength(1);
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('saves null when the address is emptied', async () => {
    const store = storeWithHouse();
    await renderScreen(store.access);

    await type(ADDRESS, '');
    await save();

    expect(store.properties()[0]?.address).toBeNull();
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('saves with the "done" key of the name field', async () => {
    const store = storeWithHouse();
    await renderScreen(store.access);

    await type(NAME, 'Wohnung');
    await submitWithKeyboard();

    expect(store.properties()[0]?.name).toBe('Wohnung');
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('marks each refused field, keeps the input and writes nothing', async () => {
    const store = storeWithHouse();
    await renderScreen(store.access);

    await type(NAME, ' ');
    await type(ADDRESS, 'x'.repeat(201));
    await save();

    expect(screen.getByText(/^Der Name fehlt\./)).toBeOnTheScreen();
    expect(screen.getByText(/^Die Adresse ist 201 Zeichen lang/)).toBeOnTheScreen();
    expect(screen.getByLabelText(NAME).props.accessibilityHint).toMatch(/^Der Name fehlt\./);
    expect(valueOf(ADDRESS)).toBe('x'.repeat(201));
    expect(store.writes()).toBe(0);
    expect(router.back).not.toHaveBeenCalled();

    // Typing in one field clears only its own issue: the other one still stands.
    await type(NAME, 'Haus Muster');
    expect(screen.queryByText(/^Der Name fehlt\./)).toBeNull();
    expect(screen.getByText(/^Die Adresse ist 201 Zeichen lang/)).toBeOnTheScreen();

    await type(ADDRESS, 'Musterweg 2');
    expect(screen.queryByText(/^Die Adresse ist/)).toBeNull();

    await save();
    expect(store.properties()[0]?.address).toBe('Musterweg 2');
  });

  it('keeps the input after a failed write and saves it on "Erneut versuchen"', async () => {
    const store = storeWithHouse();
    store.queueFailure({
      kind: 'throw',
      error: new DatabaseError(
        { code: 'write-failed', step: 'statement', reason: 'error', entity: 'property' },
        { cause: new Error('SQLITE_IOERR: disk I/O error') },
      ),
    });
    await renderScreen(store.access);

    await type(NAME, 'Wohnung');
    await save();

    expect(screen.getByRole('header', { name: 'Nicht gespeichert' })).toBeOnTheScreen();
    expect(screen.queryByText(/SQLITE_IOERR/)).toBeNull();
    expect(valueOf(NAME)).toBe('Wohnung');
    expect(store.properties()[0]?.name).toBe('Haus Muster');

    await fireEvent.press(screen.getByRole('button', { name: 'Erneut versuchen' }));

    expect(store.properties()[0]?.name).toBe('Wohnung');
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('after an uncertain save, blocks every way to save until "Neu laden" checked the state', async () => {
    const store = storeWithHouse();
    store.queueFailure({ kind: 'landThenFail', error: COMMIT_FAILED });
    await renderScreen(store.access);

    await type(NAME, 'Wohnung');
    await save();

    expect(screen.getByRole('header', { name: 'Speichern nicht bestätigt' })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: SAVE })).toBeNull();
    await submitWithKeyboard();
    expect(store.calls).toHaveLength(1);

    const reload = screen.getByRole('button', { name: 'Neu laden' });
    await fireEvent.press(reload);
    // A second tap before the screen is gone goes back no further.
    await fireEvent.press(reload);

    // The first try had landed: the stored property holds the input, so the screen goes back once,
    // without a second write.
    expect(store.properties()[0]?.name).toBe('Wohnung');
    expect(store.calls).toHaveLength(1);
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('after an uncertain save that did not land, says so on "Neu laden" and opens saving again', async () => {
    const announce = spyOnAnnouncements();
    const store = storeWithHouse();
    store.queueFailure({ kind: 'throw', error: COMMIT_FAILED });
    await renderScreen(store.access);

    await type(NAME, 'Wohnung');
    await type(ADDRESS, 'Seeweg 2');
    await save();
    await fireEvent.press(screen.getByRole('button', { name: 'Neu laden' }));

    expect(screen.queryByRole('header', { name: 'Speichern nicht bestätigt' })).toBeNull();
    expect(screen.getByText(NOT_SAVED)).toBeOnTheScreen();
    expect(announce).toHaveBeenLastCalledWith(expect.stringMatching(NOT_SAVED));
    expect(valueOf(NAME)).toBe('Wohnung');
    expect(valueOf(ADDRESS)).toBe('Seeweg 2');
    expect(router.back).not.toHaveBeenCalled();

    await save();

    expect(store.properties()[0]).toMatchObject({ name: 'Wohnung', address: 'Seeweg 2' });
    expect(store.calls).toHaveLength(2);
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('never says that nothing is stored after a save that landed, if more was typed (#753)', async () => {
    const store = storeWithHouse();
    store.queueFailure({ kind: 'landThenFail', error: COMMIT_FAILED });
    await renderScreen(store.access);

    await type(NAME, 'Wohnung');
    await save();
    await type(ADDRESS, 'Seeweg 2');
    await fireEvent.press(screen.getByRole('button', { name: 'Neu laden' }));

    expect(store.properties()[0]).toMatchObject({ name: 'Wohnung', address: 'Musterweg 1' });
    expect(screen.getByText(NOT_SAVED)).toBeOnTheScreen();
    expect(screen.queryByText(/^Nicht gespeichert|nicht übernommen/)).toBeNull();
    expect(valueOf(ADDRESS)).toBe('Seeweg 2');

    await save();

    expect(store.properties()[0]).toMatchObject({ name: 'Wohnung', address: 'Seeweg 2' });
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('keeps the lock when the read of "Neu laden" fails, and its retry reads instead of saving', async () => {
    const store = storeWithHouse();
    store.queueFailure({ kind: 'throw', error: COMMIT_FAILED });
    await renderScreen(store.access);

    await type(NAME, 'Wohnung');
    await save();
    store.queueReadFailure(new DatabaseError({ code: 'read-failed', entity: 'property' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Neu laden' }));

    expect(screen.getByRole('header', { name: 'Daten nicht geladen' })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: SAVE })).toBeNull();
    await submitWithKeyboard();
    expect(store.calls).toHaveLength(1);
    expect(valueOf(NAME)).toBe('Wohnung');

    await fireEvent.press(screen.getByRole('button', { name: 'Erneut versuchen' }));

    expect(store.calls).toHaveLength(1);
    expect(screen.queryByRole('header', { name: 'Daten nicht geladen' })).toBeNull();
    // The first try had not landed: saving is the step again.
    expect(screen.getByText(NOT_SAVED)).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: SAVE })).toBeOnTheScreen();
  });

  it('says on "Neu laden" that the property is deleted, and keeps the input (#756)', async () => {
    const store = storeWithHouse();
    await renderScreen(store.access);
    // Moved to the trash on another screen while this one was open.
    store.trash(HOUSE_ID);

    await type(NAME, 'Wohnung');
    await save();

    expect(screen.getByText(/^Der Eintrag ist nicht mehr vorhanden\./)).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Neu laden' }));

    expect(screen.getByRole('header', { name: 'Eintrag gelöscht' })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: SAVE })).toBeNull();
    expect(valueOf(NAME)).toBe('Wohnung');
    expect(router.back).not.toHaveBeenCalled();
  });

  it('after a failed rollback asks for a restart and offers no way to save again', async () => {
    const store = storeWithHouse();
    store.queueFailure({ kind: 'throw', error: new DatabaseError({ code: 'rollback-failed' }) });
    await renderScreen(store.access);

    await type(NAME, 'Wohnung');
    await save();
    await submitWithKeyboard();

    expect(screen.getByRole('header', { name: 'Bitte Heimro neu starten' })).toBeOnTheScreen();
    expect(screen.queryByRole('button')).toBeNull();
    expect(valueOf(NAME)).toBe('Wohnung');
    expect(store.calls).toHaveLength(1);
  });

  it('names the fix for a full storage, and the save button stays the way to try again', async () => {
    const store = storeWithHouse();
    store.queueFailure({
      kind: 'throw',
      error: new DatabaseError({
        code: 'write-failed',
        step: 'statement',
        reason: 'storage-full',
        entity: 'property',
      }),
    });
    await renderScreen(store.access);

    await save();

    expect(screen.getByText(/Auf dem Gerät ist kein Speicher mehr frei/)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Speicher verwalten' })).toBeNull();

    await save();

    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('says to wait while a restore blocks writes, and saves on "Erneut versuchen"', async () => {
    const store = storeWithHouse();
    store.queueFailure({ kind: 'throw', error: new WritesBlockedError() });
    await renderScreen(store.access);

    await type(NAME, 'Wohnung');
    await save();

    expect(screen.getByText(/Warten, bis der Vorgang abgeschlossen ist/)).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Erneut versuchen' }));

    expect(store.properties()[0]?.name).toBe('Wohnung');
  });

  it('keeps the input and the lock when the user comes back to the screen', async () => {
    const store = storeWithHouse();
    store.queueFailure({ kind: 'throw', error: COMMIT_FAILED });
    await renderScreen(store.access);

    await type(NAME, 'Wohnung');
    await save();
    // A read on return would fail and replace the form: the form reads nothing on return.
    store.queueReadFailure(new DatabaseError({ code: 'read-failed', entity: 'property' }));
    await refocus();

    expect(valueOf(NAME)).toBe('Wohnung');
    expect(screen.getByRole('header', { name: 'Speichern nicht bestätigt' })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: SAVE })).toBeNull();
  });

  it('keeps the address field out of autofill so the home address is not offered or saved', async () => {
    await renderScreen(storeWithHouse().access);

    const field = screen.getByLabelText(ADDRESS);
    expect(field.props.autoComplete).toBe('off');
    expect(field.props.importantForAutofill).toBe('no');
    expect(field.props.textContentType).toBeUndefined();
  });

  it('keeps "Speichern" reachable above the keyboard on iOS by the scroll insets', async () => {
    await renderScreen(storeWithHouse().access);
    await showKeyboard();

    const scroll = screen.getByTestId(FORM_SCROLL_TEST_ID);
    expect(scroll.props.automaticallyAdjustKeyboardInsets).toBe(true);
    expect(scroll.props.keyboardDismissMode).toBe('interactive');
    // The ScrollView moves the form itself; padding it as well would move it twice.
    const avoiding = screen.getByTestId(KEYBOARD_AVOIDING_TEST_ID);
    expect(StyleSheet.flatten(avoiding.props.style)).not.toHaveProperty('paddingBottom');
  });

  it('keeps "Speichern" reachable above the keyboard on Android by padding below the header', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    await render(
      <HeaderHeightContext.Provider value={HEADER_HEIGHT}>
        <DataAccessProvider value={storeWithHouse().access}>
          <EditPropertyScreen propertyId={HOUSE_ID} />
        </DataAccessProvider>
      </HeaderHeightContext.Provider>,
    );
    await showKeyboard();

    // The form ends 24 + 600 below the header, the keyboard starts 500 - 100 below it.
    expect(screen.getByTestId(KEYBOARD_AVOIDING_TEST_ID)).toHaveStyle({ paddingBottom: 224 });
    expect(screen.getByTestId(FORM_SCROLL_TEST_ID).props.keyboardDismissMode).toBe('on-drag');
  });

  it('says so when the route names no active property', async () => {
    await renderScreen(storeWithHouse().access, MISSING_ID);

    expect(screen.getByRole('header', { name: 'Zuhause nicht gefunden' })).toBeOnTheScreen();
    expect(screen.queryByLabelText(NAME)).toBeNull();
  });

  it('tells VoiceOver about a field issue and about a failed save', async () => {
    const announce = spyOnAnnouncements();
    const store = storeWithHouse();
    await renderScreen(store.access);

    await type(ADDRESS, 'Weg‮1');
    await save();

    expect(announce).toHaveBeenLastCalledWith(
      expect.stringMatching(/^Die Adresse enthält unsichtbare Steuerzeichen/),
    );

    store.queueFailure({ kind: 'throw', error: new DatabaseError({ code: 'rollback-failed' }) });
    await type(ADDRESS, '');
    await save();

    expect(announce).toHaveBeenLastCalledWith(
      expect.stringMatching(/^Bitte Heimro neu starten\. Beim Speichern ist ein Fehler/),
    );
  });

  it('leaves the announcing to the live regions on Android', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    const announce = spyOnAnnouncements();
    await renderScreen(storeWithHouse().access);

    await type(NAME, '');
    await save();

    expect(screen.getByText(/^Der Name fehlt\./)).toBeOnTheScreen();
    expect(announce).not.toHaveBeenCalled();
  });
});

describe('EditPropertyScreen: "Zuhause löschen" (#37)', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    jest.mocked(router.dismissTo).mockClear();
  });

  const DELETE = 'Zuhause löschen';

  it('names everything that goes along, and after "Löschen" moves the home and goes Home', async () => {
    const homes = storeWithHouse();
    const trash = fakeTrash({ floor: 2, room: 5, wall: 12, photo: 40, contact: 1 });
    const alert = spyOnAlert();
    await renderScreen(withTrash(homes.access, trash));

    await fireEvent.press(screen.getByRole('button', { name: DELETE }));

    expect(alert.last().title).toBe('„Haus Muster“ löschen?');
    expect(alert.last().message).toBe(
      'Das Zuhause kommt mit allem, was dazugehört, in den Papierkorb: 2 Geschosse, 5 Räume, 12 Wände, 40 Fotos, 1 Kontakt. Von dort lässt sich alles wiederherstellen.',
    );
    await alert.press('Löschen');

    expect(trash.moved).toEqual([{ entity: 'property', id: HOUSE_ID }]);
    expect(router.dismissTo).toHaveBeenCalledWith('/');
  });

  it('writes nothing after "Abbrechen" and keeps the typed input', async () => {
    const trash = fakeTrash({});
    const alert = spyOnAlert();
    await renderScreen(withTrash(storeWithHouse().access, trash));
    await type(NAME, 'Haus am See');

    await fireEvent.press(screen.getByRole('button', { name: DELETE }));
    await alert.press('Abbrechen');

    expect(trash.moved).toEqual([]);
    expect(router.dismissTo).not.toHaveBeenCalled();
    expect(screen.getByLabelText(NAME).props.value).toBe('Haus am See');
  });

  it('goes Home to show what is stored when the delete may have landed', async () => {
    const trash = fakeTrash({});
    trash.queueMoveFailure(COMMIT_FAILED);
    const alert = spyOnAlert();
    await renderScreen(withTrash(storeWithHouse().access, trash));

    await fireEvent.press(screen.getByRole('button', { name: DELETE }));
    await alert.press('Löschen');

    expect(alert.last().title).toBe('Löschen nicht bestätigt');
    await alert.press('Neu laden');
    expect(router.dismissTo).toHaveBeenCalledWith('/');
  });

  it('hides "Zuhause löschen" with "Speichern" while a save leaves what is stored open', async () => {
    const homes = storeWithHouse();
    homes.queueFailure({ kind: 'throw', error: COMMIT_FAILED });
    await renderScreen(withTrash(homes.access, fakeTrash({})));

    await type(NAME, 'Haus am See');
    await save();

    expect(screen.queryByRole('button', { name: DELETE })).toBeNull();
  });
});
