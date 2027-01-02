// The onboarding's form as the Home tab shows it: inside the property overview, which reads again
// once the property is saved. The writes go to an in-memory fake of `createWithFloors`.
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { DatabaseError } from '@nordbrise/home-core';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { AccessibilityInfo, Platform } from 'react-native';

import {
  CreatePropertyForm,
  EMPTY_CREATE_PROPERTY_DRAFT,
} from '../../../features/onboarding/create-property-form';
import { PropertyOverviewScreen } from '../../../features/property-overview/property-overview-screen';
import { WritesBlockedError } from '../../../services/data-access/guarded-repositories';
import { DataAccessProvider } from '../../../services/data-access/data-access-context';
import {
  fakePropertyStore,
  type FakePropertyStore,
} from '../../../test-support/fake-property-store';

// No navigator in this test: the form navigates nowhere, the overview only on its own buttons.
jest.mock('expo-router', () => ({
  router: { push: jest.fn() },
  useFocusEffect: jest.requireActual<typeof import('../../../test-support/fake-focus')>(
    '../../../test-support/fake-focus',
  ).fakeUseFocusEffect,
  // Used by the name form of the step "Erster Raum", which never asks.
  usePreventRemove: () => () => undefined,
}));

const SAVE = 'Zuhause anlegen';

async function renderHome(store: FakePropertyStore) {
  await render(
    <DataAccessProvider value={store.access}>
      <PropertyOverviewScreen />
    </DataAccessProvider>,
  );
}

/**
 * The form alone, with an overview that never reads again: the form stays on screen after a
 * save, as it would until the overview's next render replaces it.
 */
async function renderFormAlone(store: FakePropertyStore) {
  const reloadOverview = jest.fn<() => void>();
  await render(
    <CreatePropertyForm
      access={store.access}
      draft={{ current: EMPTY_CREATE_PROPERTY_DRAFT }}
      reloadOverview={reloadOverview}
    />,
  );
  return reloadOverview;
}

/** A click as a screen reader's activation sends it; see `pressTwiceBeforeRender`. */
const CLICK = { nativeEvent: {}, isDefaultPrevented: () => false, stopPropagation() {} };

/** Taps the save button twice before React renders again, as a fast double tap can. */
async function pressTwiceBeforeRender() {
  const button = screen.getByRole('button', { name: SAVE });
  await act(() => {
    button.props.onClick(CLICK);
    button.props.onClick(CLICK);
  });
}

async function typeName(name: string) {
  await fireEvent.changeText(screen.getByLabelText('Name'), name);
}

async function save() {
  await fireEvent.press(screen.getByRole('button', { name: SAVE }));
}

/** From the step after the form (`first-room-step.test.tsx`) on to the overview. */
async function skipFirstRoom() {
  expect(screen.getByRole('header', { name: 'Erster Raum' })).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole('button', { name: 'Überspringen' }));
}

function headers() {
  return screen.getAllByRole('header').map((header) => header.props.children);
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

/** The props of the nearest host element around `text` that has the accessibility role `role`. */
function propsOfClosestRole(text: string, role: string): Record<string, unknown> {
  let element: { props: Record<string, unknown>; parent: unknown } | null = screen.getByText(text);
  while (element !== null && element.props.accessibilityRole !== role) {
    element = element.parent as typeof element;
  }
  if (element === null) throw new Error(`no element with role ${role} around "${text}"`);
  return element.props;
}

describe('CreatePropertyForm', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('replaces the empty overview with the form, the detached house preselected', async () => {
    await renderHome(fakePropertyStore());

    expect(screen.getByRole('header', { name: 'Zuhause anlegen' })).toBeOnTheScreen();
    expect(screen.getByText(/Heimro kennt noch kein Haus und keine Wohnung/)).toBeOnTheScreen();
    expect(screen.getByLabelText('Name').props.value).toBe('');
    expect(
      screen.getByRole('radio', { name: /^Einfamilienhaus/, checked: true }),
    ).toBeOnTheScreen();
    expect(screen.getByRole('radio', { name: /^Wohnung/, checked: false })).toBeOnTheScreen();
    expect(screen.getByRole('radio', { name: /^Leer/, checked: false })).toBeOnTheScreen();
    expect(
      screen.getByText('Geschosse: Keller, Erdgeschoss, Obergeschoss, Dachgeschoss'),
    ).toBeOnTheScreen();
    expect(screen.getByText('Geschosse: Wohnung')).toBeOnTheScreen();
    expect(
      screen.getByText('Ohne Geschosse. Sie lassen sich danach einzeln anlegen.'),
    ).toBeOnTheScreen();
  });

  it('creates the detached house with four floors and then shows its overview (A-F1-1)', async () => {
    const store = fakePropertyStore();
    await renderHome(store);

    await typeName('Haus Muster');
    await save();

    expect(store.calls).toHaveLength(1);
    expect(store.floors.map((floor) => floor.name)).toEqual([
      'Keller',
      'Erdgeschoss',
      'Obergeschoss',
      'Dachgeschoss',
    ]);
    await skipFirstRoom();
    expect(headers()).toEqual([
      'Haus Muster',
      'Keller',
      'Erdgeschoss',
      'Obergeschoss',
      'Dachgeschoss',
    ]);
  });

  it('creates an apartment with its one floor', async () => {
    const store = fakePropertyStore();
    await renderHome(store);

    await typeName('Wohnung Muster');
    await fireEvent.press(screen.getByRole('radio', { name: /^Wohnung/ }));

    expect(screen.getByRole('radio', { name: /^Wohnung/, checked: true })).toBeOnTheScreen();
    expect(
      screen.getByRole('radio', { name: /^Einfamilienhaus/, checked: false }),
    ).toBeOnTheScreen();

    await save();

    await skipFirstRoom();
    expect(headers()).toEqual(['Wohnung Muster', 'Wohnung']);
  });

  it('creates an empty property, and the overview then offers to create a floor', async () => {
    const store = fakePropertyStore();
    await renderHome(store);

    await typeName('Ferienhaus');
    await fireEvent.press(screen.getByRole('radio', { name: /^Leer/ }));
    await save();

    expect(store.properties.map((property) => property.name)).toEqual(['Ferienhaus']);
    expect(store.floors).toEqual([]);
    await skipFirstRoom();
    expect(screen.getByRole('header', { name: 'Noch keine Geschosse' })).toBeOnTheScreen();
  });

  it('marks a missing name next to the field, saves nothing and keeps the template', async () => {
    const store = fakePropertyStore();
    await renderHome(store);

    await fireEvent.press(screen.getByRole('radio', { name: /^Wohnung/ }));
    await typeName('   ');
    await save();

    expect(
      screen.getByText('Der Name fehlt. Einen Namen eingeben, zum Beispiel „Unser Haus“.'),
    ).toBeOnTheScreen();
    expect(store.properties).toEqual([]);
    expect(screen.getByLabelText('Name').props.value).toBe('   ');
    expect(screen.getByRole('radio', { name: /^Wohnung/, checked: true })).toBeOnTheScreen();

    // Typing clears the issue; the next save checks again.
    await typeName('Wohnung Muster');
    expect(screen.queryByText(/Der Name fehlt/)).toBeNull();
  });

  it('names the lengths of a too long name, formatted', async () => {
    await renderHome(fakePropertyStore());

    await typeName('a'.repeat(1_234));
    await save();

    expect(
      screen.getByText(
        'Der Name ist 1.234 Zeichen lang, erlaubt sind höchstens 120. Den Namen kürzen.',
      ),
    ).toBeOnTheScreen();
  });

  it('keeps every input after a failed write and saves on "Erneut versuchen" with the same IDs', async () => {
    const store = fakePropertyStore();
    store.queueFailure({
      kind: 'throw',
      error: new DatabaseError(
        { code: 'write-failed', step: 'statement', reason: 'error', entity: 'floor' },
        { cause: new Error('SQLITE_IOERR: disk I/O error') },
      ),
    });
    await renderHome(store);

    await typeName('Haus Muster');
    await fireEvent.press(screen.getByRole('radio', { name: /^Wohnung/ }));
    await save();

    expect(screen.getByRole('header', { name: 'Nicht gespeichert' })).toBeOnTheScreen();
    expect(
      screen.getByText(/Beim Speichern hat das Gerät einen Fehler gemeldet/),
    ).toBeOnTheScreen();
    expect(screen.queryByText(/SQLITE_IOERR/)).toBeNull();
    expect(screen.getByLabelText('Name').props.value).toBe('Haus Muster');
    expect(screen.getByRole('radio', { name: /^Wohnung/, checked: true })).toBeOnTheScreen();
    expect(store.properties).toEqual([]);

    await fireEvent.press(screen.getByRole('button', { name: 'Erneut versuchen' }));

    expect(store.calls.map((call) => call.id)).toEqual([store.calls[0]?.id, store.calls[0]?.id]);
    expect(store.calls[1]?.input).toEqual(store.calls[0]?.input);
    await skipFirstRoom();
    expect(headers()).toEqual(['Haus Muster', 'Wohnung']);
  });

  it('after an uncertain commit, saving again creates no second property, and "Neu laden" shows it', async () => {
    const store = fakePropertyStore();
    store.queueFailure({
      kind: 'landThenFail',
      error: new DatabaseError({
        code: 'write-failed',
        step: 'commit',
        reason: 'error',
        entity: null,
      }),
    });
    await renderHome(store);

    await typeName('Haus Muster');
    await save();

    expect(screen.getByRole('header', { name: 'Speichern nicht bestätigt' })).toBeOnTheScreen();

    // A second tap on the save button reuses the IDs: the store refuses it as already saved.
    await save();

    expect(store.properties).toHaveLength(1);
    expect(screen.getByRole('header', { name: 'Bereits gespeichert' })).toBeOnTheScreen();
    // Saving again would only repeat the message: "Neu laden" is the one next step.
    expect(screen.queryByRole('button', { name: SAVE })).toBeNull();
    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Neu laden' })).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Neu laden' }));

    // The property is the one of this form, so the onboarding goes on.
    await skipFirstRoom();
    expect(headers()).toEqual([
      'Haus Muster',
      'Keller',
      'Erdgeschoss',
      'Obergeschoss',
      'Dachgeschoss',
    ]);
  });

  it('keeps the form and its inputs when "Neu laden" finds that nothing was saved', async () => {
    const store = fakePropertyStore();
    store.queueFailure({
      kind: 'throw',
      error: new DatabaseError({
        code: 'write-failed',
        step: 'commit',
        reason: 'error',
        entity: null,
      }),
    });
    await renderHome(store);

    await typeName('Haus Muster');
    await save();
    await fireEvent.press(screen.getByRole('button', { name: 'Neu laden' }));

    expect(screen.queryByRole('header', { name: 'Speichern nicht bestätigt' })).toBeNull();
    expect(screen.getByLabelText('Name').props.value).toBe('Haus Muster');

    await save();

    expect(store.calls.map((call) => call.id)).toEqual([store.calls[0]?.id, store.calls[0]?.id]);
    await skipFirstRoom();
    expect(screen.getByRole('header', { name: 'Haus Muster' })).toBeOnTheScreen();
  });

  it('says to wait while a restore blocks writes, and saves on "Erneut versuchen"', async () => {
    const store = fakePropertyStore();
    store.queueFailure({ kind: 'throw', error: new WritesBlockedError() });
    await renderHome(store);

    await typeName('Haus Muster');
    await save();

    expect(screen.getByText(/Warten, bis der Vorgang abgeschlossen ist/)).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Erneut versuchen' }));

    await skipFirstRoom();
    expect(screen.getByRole('header', { name: 'Haus Muster' })).toBeOnTheScreen();
  });

  it('names the fix for a full storage, and the save button stays the way to try again', async () => {
    const store = fakePropertyStore();
    store.queueFailure({
      kind: 'throw',
      error: new DatabaseError({
        code: 'write-failed',
        step: 'statement',
        reason: 'storage-full',
        entity: 'property',
      }),
    });
    await renderHome(store);

    await typeName('Haus Muster');
    await save();

    expect(screen.getByText(/Auf dem Gerät ist kein Speicher mehr frei/)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Speicher verwalten' })).toBeNull();

    await save();

    await skipFirstRoom();
    expect(screen.getByRole('header', { name: 'Haus Muster' })).toBeOnTheScreen();
  });

  it('after a failed rollback asks for a restart and offers no way to save again', async () => {
    const store = fakePropertyStore();
    store.queueFailure({ kind: 'throw', error: new DatabaseError({ code: 'rollback-failed' }) });
    await renderHome(store);

    await typeName('Haus Muster');
    await save();

    expect(screen.getByRole('header', { name: 'Bitte Heimro neu starten' })).toBeOnTheScreen();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByLabelText('Name').props.value).toBe('Haus Muster');
    expect(store.calls).toHaveLength(1);
  });

  it('creates one property only when the button is tapped again before the overview replaces the form', async () => {
    const store = fakePropertyStore();
    const reloadOverview = await renderFormAlone(store);

    await typeName('Haus Muster');
    await save();
    expect(store.properties).toHaveLength(1);
    expect(reloadOverview).toHaveBeenCalledTimes(1);

    // The form is still shown: a second tap must neither write nor make the overview read again.
    await save();

    expect(store.calls).toHaveLength(1);
    expect(store.properties).toHaveLength(1);
    expect(reloadOverview).toHaveBeenCalledTimes(1);
  });

  it('writes nothing on a second tap after a failed rollback, even before the button is hidden', async () => {
    const store = fakePropertyStore();
    store.queueFailure({ kind: 'throw', error: new DatabaseError({ code: 'rollback-failed' }) });
    const reloadOverview = await renderFormAlone(store);

    await typeName('Haus Muster');
    await pressTwiceBeforeRender();

    expect(store.calls).toHaveLength(1);
    expect(store.properties).toEqual([]);
    expect(reloadOverview).not.toHaveBeenCalled();
    expect(screen.getByRole('header', { name: 'Bitte Heimro neu starten' })).toBeOnTheScreen();
  });

  it('keeps inputs and IDs when "Neu laden" fails to read, and saves them after the retry', async () => {
    const store = fakePropertyStore();
    store.queueFailure({
      kind: 'throw',
      error: new DatabaseError({
        code: 'write-failed',
        step: 'commit',
        reason: 'error',
        entity: null,
      }),
    });
    await renderHome(store);

    await typeName('Haus Muster');
    await fireEvent.press(screen.getByRole('radio', { name: /^Wohnung/ }));
    await save();
    expect(screen.getByRole('header', { name: 'Speichern nicht bestätigt' })).toBeOnTheScreen();

    // The read on "Neu laden" fails: the overview swaps the form for the read error.
    store.queueReadFailure(new DatabaseError({ code: 'read-failed', entity: 'property' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Neu laden' }));
    expect(screen.getByRole('header', { name: 'Daten nicht geladen' })).toBeOnTheScreen();
    expect(screen.queryByLabelText('Name')).toBeNull();

    await fireEvent.press(screen.getByRole('button', { name: 'Erneut versuchen' }));

    expect(screen.getByLabelText('Name').props.value).toBe('Haus Muster');
    expect(screen.getByRole('radio', { name: /^Wohnung/, checked: true })).toBeOnTheScreen();

    await save();

    expect(store.calls).toHaveLength(2);
    expect(store.calls[1]?.id).toBe(store.calls[0]?.id);
    expect(store.calls[1]?.input).toEqual(store.calls[0]?.input);
    await skipFirstRoom();
    expect(headers()).toEqual(['Haus Muster', 'Wohnung']);
  });

  it("tells a screen reader about a name issue: announced, live, and as the field's hint", async () => {
    const announce = spyOnAnnouncements();
    await renderHome(fakePropertyStore());

    expect(screen.getByLabelText('Name').props.accessibilityHint).toBeUndefined();

    await save();

    const issue = 'Der Name fehlt. Einen Namen eingeben, zum Beispiel „Unser Haus“.';
    expect(announce).toHaveBeenCalledTimes(1);
    expect(announce).toHaveBeenCalledWith(issue);
    expect(screen.getByText(issue).props.accessibilityLiveRegion).toBe('polite');
    expect(screen.getByLabelText('Name').props.accessibilityHint).toBe(issue);

    // The same issue on the next try is announced again: the user tapped once more.
    await save();
    expect(announce).toHaveBeenCalledTimes(2);
  });

  it('announces a failed save with its title and message', async () => {
    const announce = spyOnAnnouncements();
    const store = fakePropertyStore();
    store.queueFailure({ kind: 'throw', error: new WritesBlockedError() });
    await renderHome(store);

    await typeName('Haus Muster');
    await save();

    expect(announce).toHaveBeenCalledWith(
      expect.stringMatching(/^Nicht gespeichert\. .*Warten, bis der Vorgang abgeschlossen ist/),
    );
    expect(propsOfClosestRole('Nicht gespeichert', 'alert').accessibilityLiveRegion).toBe('polite');
  });

  it('leaves the announcing to the live regions on Android', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    const announce = spyOnAnnouncements();
    await renderHome(fakePropertyStore());

    await save();

    expect(screen.getByText(/Der Name fehlt/)).toBeOnTheScreen();
    expect(announce).not.toHaveBeenCalled();
  });
});
