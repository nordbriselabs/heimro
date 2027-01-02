// "Kontakt anlegen" and "Kontakt bearbeiten" (#472) with the real list, form and routes in Expo
// Router's test navigator, over an in-memory contact repository. Synthetic data only.
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { CONTACT_TRADES, DatabaseError, type Contact } from '@nordbrise/home-core';
import { router, Stack } from 'expo-router';
import { act, fireEvent, renderRouter, screen } from 'expo-router/testing-library';
import { AccessibilityInfo, Platform } from 'react-native';

import DocumentsTab from '../../../app/(tabs)/(documents)/documents/index';
import ContactDetailRoute from '../../../app/(tabs)/(home,documents)/documents/contact/[contactId]';
import EditContactRoute from '../../../app/(tabs)/(home,documents)/documents/contact/edit';
import CreateContactRoute from '../../../app/(tabs)/(home,documents)/documents/contact/new';
import { NewContactForm } from '../../../features/contacts/create-contact-screen';
import { TRADE_CHOICES } from '../../../features/contacts/trade-choice';
import {
  FORM_SCROLL_TEST_ID,
  KEYBOARD_AVOIDING_TEST_ID,
} from '../../../features/ui/keyboard-aware-scroll';
import { compareNames } from '../../../i18n/compare-names';
import { de } from '../../../i18n/de';
import { DataAccessProvider } from '../../../services/data-access/data-access-context';
import { WritesBlockedError } from '../../../services/data-access/guarded-repositories';
import { spyOnAlert } from '../../../test-support/alert-spy';
import { fakeContactStore, type FakeContactStore } from '../../../test-support/fake-contact-store';
import { syntheticContact, syntheticProperty } from '../../../test-support/fake-read-access';

const HOUSE_ID = '01900000-0000-7000-8000-0000000000a1';
const CONTACT_ID = '01900000-0000-7000-8000-0000000000c1';
const NEW_ROUTE = `/documents/contact/new?propertyId=${HOUSE_ID}`;
const EDIT_ROUTE = `/documents/contact/edit?contactId=${CONTACT_ID}`;
const COMMIT_FAILED = new DatabaseError({
  code: 'write-failed',
  step: 'commit',
  reason: 'error',
  entity: null,
});
const ROLLBACK_FAILED = new DatabaseError({ code: 'rollback-failed' });
const DELETED = /^Der Eintrag ist gelöscht.*Papierkorb, ihn zuerst .* wiederherstellen/;
const PLUMBER = syntheticContact(CONTACT_ID, 'Muster GmbH', {
  company: 'Muster Holding',
  trade: 'plumbing',
  phone: '030 23125000',
  email: 'post@example.org',
  website: 'www.example.org',
  note: 'Notdienst',
});

function newStore(contacts: readonly Contact[] = []): FakeContactStore {
  return fakeContactStore({ properties: [syntheticProperty(HOUSE_ID, 'Haus')], contacts });
}

/** Opens the list and then `route` on top of it, as a tap in the list does. */
async function open(store: FakeContactStore, route: string) {
  const Layout = () => (
    <DataAccessProvider value={store.access}>
      <Stack />
    </DataAccessProvider>
  );
  const rendered = await renderRouter(
    {
      _layout: Layout,
      index: () => null,
      'documents/index': DocumentsTab,
      'documents/contact/[contactId]': ContactDetailRoute,
      'documents/contact/new': CreateContactRoute,
      'documents/contact/edit': EditContactRoute,
    },
    { initialUrl: '/documents' },
  );
  await act(() => router.push(route as '/documents'));
  return rendered;
}

const type = (label: string, text: string) =>
  fireEvent.changeText(screen.getByLabelText(label), text);
const choose = (trade: string) => fireEvent.press(screen.getByRole('radio', { name: trade }));
const press = (name: string) => fireEvent.press(screen.getByRole('button', { name }));
const valueOf = (label: string): unknown => screen.getByLabelText(label).props.value;
const goBack = () => act(() => router.back());

afterEach(() => {
  jest.restoreAllMocks();
});

describe('Kontakt anlegen', () => {
  it('stores name and trade alone for the home shown, once, and goes back', async () => {
    const store = newStore();
    const alert = spyOnAlert();
    const rendered = await open(store, NEW_ROUTE);

    await type('Name', 'Muster GmbH');
    await choose('Heizung');
    const save = screen.getByRole('button', { name: 'Speichern' });
    // Both taps before the next render.
    await act(() => {
      save.props.onClick({ stopPropagation: () => undefined });
      save.props.onClick({ stopPropagation: () => undefined });
    });

    expect(store.contacts()).toMatchObject([
      { propertyId: HOUSE_ID, name: 'Muster GmbH', trade: 'heating', phone: null, note: null },
    ]);
    expect(store.writeCalls()).toBe(1);
    expect(rendered.getPathname()).toBe('/documents');
    expect(alert.shown()).toEqual([]);
  });

  it('marks every refused field at once, says which, and clears each when it changes', async () => {
    const store = newStore();
    const announce = jest
      .spyOn(AccessibilityInfo, 'announceForAccessibility')
      .mockImplementation(() => {});
    await open(store, NEW_ROUTE);

    await type('Telefon', '0'.repeat(81));
    await press('Speichern');

    expect(screen.getByText(/^Der Name fehlt\./)).toBeOnTheScreen();
    expect(screen.getByText(/^Das Gewerk fehlt\./)).toBeOnTheScreen();
    // The issue stands in place of the hint that such a number cannot be called.
    expect(
      screen.getByText(/^Der Text ist 81 Zeichen lang, erlaubt sind höchstens 80\./),
    ).toBeOnTheScreen();
    expect(screen.queryByText(/später nicht anrufen/)).toBeNull();
    expect(screen.getByLabelText('Name').props.accessibilityHint).toMatch(/^Der Name fehlt\./);
    const refused = 'Nicht gespeichert. Diese Angaben prüfen: Name, Gewerk, Telefon.';
    expect(screen.getByText(refused)).toBeOnTheScreen();
    expect(announce).toHaveBeenLastCalledWith(refused);
    expect(store.writeCalls()).toBe(0);

    await type('Name', 'Muster GmbH');
    await choose('Dach');
    expect(screen.queryByText(/fehlt\./)).toBeNull();
    expect(screen.getByText(/Diese Angaben prüfen: Telefon\./)).toBeOnTheScreen();
    await type('Telefon', '030 23125000');
    expect(screen.queryByText(/Diese Angaben prüfen/)).toBeNull();

    await press('Speichern');
    expect(store.contacts()).toHaveLength(1);
  });

  it.each([
    ['Telefon', '030 23125000 (abends)', /später nicht anrufen/, '030 23125000'],
    ['E-Mail', 'post(at)example.org', /später keine E-Mail schreiben/, 'post@example.org'],
    ['Website', 'javascript:alert(1)', /Website später nicht öffnen/, 'example.org'],
  ])('hints at %s that cannot be opened later, and saves it', async (label, odd, hint, fine) => {
    const store = newStore();
    await open(store, NEW_ROUTE);
    await type('Name', 'Muster GmbH');
    await choose('Sonstiges');

    await type(label, odd);
    // Not while the user is still typing.
    expect(screen.queryByText(hint)).toBeNull();
    await fireEvent(screen.getByLabelText(label), 'blur');
    expect(screen.getByText(hint)).toBeOnTheScreen();
    expect(screen.getByLabelText(label).props.accessibilityHint).toMatch(hint);
    await type(label, fine);
    expect(screen.queryByText(hint)).toBeNull();
    await type(label, odd);
    await press('Speichern');

    expect(Object.values(store.contacts()[0] ?? {})).toContain(odd);
  });

  it('gives phone, e-mail and website their keyboard, without corrections or autofill', async () => {
    await open(newStore(), NEW_ROUTE);

    for (const [label, keyboardType] of [
      ['Telefon', 'phone-pad'],
      ['E-Mail', 'email-address'],
      ['Website', 'url'],
    ] as const) {
      expect(screen.getByLabelText(label).props).toMatchObject({
        keyboardType,
        autoCapitalize: 'none',
        autoCorrect: false,
        autoComplete: 'off',
        importantForAutofill: 'no',
      });
    }
  });

  it('lists every trade by its German name, "Sonstiges" last', () => {
    expect([...TRADE_CHOICES].sort()).toEqual([...CONTACT_TRADES].sort());
    const names = TRADE_CHOICES.map((trade) => de.contactTrade[trade]);
    expect(names.at(-1)).toBe('Sonstiges');
    expect(names.slice(0, -1)).toEqual(names.slice(0, -1).sort(compareNames));
  });

  it('keeps the input after a failed save and stores it on "Erneut versuchen"', async () => {
    const store = newStore();
    store.queueFailure({ kind: 'throw', error: new WritesBlockedError() });
    await open(store, NEW_ROUTE);
    await type('Name', 'Muster GmbH');
    await choose('Heizung');
    await type('Notiz', 'Notdienst');

    await press('Speichern');

    expect(screen.getByRole('header', { name: 'Nicht gespeichert' })).toBeOnTheScreen();
    expect(screen.getByText(/Warten, bis der Vorgang abgeschlossen ist/)).toBeOnTheScreen();
    expect(valueOf('Notiz')).toBe('Notdienst');
    expect(store.contacts()).toEqual([]);

    await press('Erneut versuchen');
    expect(store.contacts()).toMatchObject([{ name: 'Muster GmbH', note: 'Notdienst' }]);
  });

  it('after an uncertain save that landed, "Neu laden" goes back without a second contact', async () => {
    const store = newStore();
    const alert = spyOnAlert();
    store.queueFailure({ kind: 'landThenFail', error: COMMIT_FAILED });
    const rendered = await open(store, NEW_ROUTE);
    await type('Name', 'Muster GmbH');
    await choose('Heizung');
    await press('Speichern');
    expect(screen.queryByRole('button', { name: 'Speichern' })).toBeNull();

    // Leaving now: the question must not say that nothing is stored.
    await goBack();
    expect(alert.last().message).toMatch(/^Vielleicht sind die Eingaben schon gespeichert/);
    await alert.press('Weiter bearbeiten');
    await press('Neu laden');

    expect(rendered.getPathname()).toBe('/documents');
    expect(store.contacts()).toHaveLength(1);
    expect(store.writeCalls()).toBe(1);
    expect(alert.shown()).toHaveLength(1);
  });

  it('says so when an uncertain save did not land, also after a failed read', async () => {
    const store = newStore();
    store.queueFailure({ kind: 'throw', error: COMMIT_FAILED });
    await open(store, NEW_ROUTE);
    await type('Name', 'Muster GmbH');
    await choose('Heizung');
    await press('Speichern');
    store.queueReadFailure(new DatabaseError({ code: 'read-failed', entity: 'contact' }));
    await press('Neu laden');
    expect(screen.getByRole('header', { name: 'Daten nicht geladen' })).toBeOnTheScreen();

    // Reads again, never saves.
    await press('Erneut versuchen');

    expect(store.writeCalls()).toBe(1);
    expect(
      screen.getByText(/^Heimro hat nachgesehen: Hier stehen Eingaben, die noch nicht/),
    ).toBeOnTheScreen();
    await press('Speichern');
    expect(store.contacts()).toHaveLength(1);
  });

  it('keeps the input of a contact that landed and went to the trash, until it is restored', async () => {
    const store = newStore();
    store.queueFailure({ kind: 'landThenFail', error: COMMIT_FAILED });
    const rendered = await open(store, NEW_ROUTE);
    await type('Name', 'Muster GmbH');
    await choose('Heizung');
    await press('Speichern');
    const id = store.contacts()[0]?.id ?? '';
    store.removeContact(id);
    await type('Notiz', 'Notdienst');

    await press('Neu laden');
    expect(screen.getByText(DELETED)).toBeOnTheScreen();
    // The save landed.
    expect(screen.queryByText(/nichts? (gespeichert|geändert|übernommen)/i)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Speichern' })).toBeNull();
    expect(valueOf('Notiz')).toBe('Notdienst');

    store.restoreContact(id);
    await press('Neu laden');
    await press('Speichern');

    expect(rendered.getPathname()).toBe('/documents');
    expect(store.contacts()).toMatchObject([{ id, note: 'Notdienst' }]);
  });

  it('says on "Neu laden" that the home is deleted, and keeps the input (#760)', async () => {
    const store = newStore();
    const rendered = await open(store, NEW_ROUTE);
    store.removeProperty(HOUSE_ID);
    await type('Name', 'Muster GmbH');
    await choose('Heizung');
    await press('Speichern');
    await press('Neu laden');

    expect(rendered.getPathname()).toBe('/documents/contact/new');
    expect(screen.getByRole('header', { name: 'Zuhause gelöscht' })).toBeOnTheScreen();
    expect(valueOf('Name')).toBe('Muster GmbH');
    expect(store.contacts()).toEqual([]);
  });

  it('leaves an untouched form without a question', async () => {
    const alert = spyOnAlert();
    const rendered = await open(newStore(), NEW_ROUTE);

    await goBack();

    expect(alert.shown()).toEqual([]);
    expect(rendered.getPathname()).toBe('/documents');
  });

  it('asks before unsaved input is dropped, once at a time, and keeps it unless told', async () => {
    const store = newStore();
    const alert = spyOnAlert();
    const rendered = await open(store, NEW_ROUTE);
    await type('Name', 'Muster GmbH');

    await goBack();
    await goBack();

    expect(alert.shown()).toHaveLength(1);
    expect(alert.last()).toMatchObject({
      title: 'Eingaben verwerfen?',
      message: expect.stringMatching(/noch nicht gespeichert/),
    });
    await alert.dismiss();
    expect(rendered.getPathname()).toBe('/documents/contact/new');
    expect(valueOf('Name')).toBe('Muster GmbH');

    await goBack();
    await alert.press('Verwerfen');

    expect(alert.shown()).toHaveLength(2);
    expect(rendered.getPathname()).toBe('/documents');
    expect(store.writeCalls()).toBe(0);
  });

  it('keeps "Speichern" reachable above the keyboard on Android', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    await open(newStore(), NEW_ROUTE);

    expect(screen.getByTestId(KEYBOARD_AVOIDING_TEST_ID)).toBeOnTheScreen();
    expect(screen.getByTestId(FORM_SCROLL_TEST_ID).props.keyboardDismissMode).toBe('on-drag');
  });

  it('hands the new contact to a form that opened it', async () => {
    const store = newStore();
    const onSaved = jest.fn();
    await renderRouter({
      index: () => <NewContactForm propertyId={HOUSE_ID} access={store.access} onSaved={onSaved} />,
    });
    await type('Name', 'Muster GmbH');
    await choose('Fenster');
    await press('Speichern');

    expect(onSaved.mock.calls).toEqual([[store.contacts()[0]]]);
  });
});

describe('Kontakt bearbeiten', () => {
  it('starts with the stored values and saves the change', async () => {
    const store = newStore([PLUMBER]);
    const rendered = await open(store, EDIT_ROUTE);

    expect(['Name', 'Firma', 'Telefon', 'E-Mail', 'Website', 'Notiz'].map(valueOf)).toEqual([
      'Muster GmbH',
      'Muster Holding',
      '030 23125000',
      'post@example.org',
      'www.example.org',
      'Notdienst',
    ]);
    expect(screen.getByRole('radio', { name: 'Sanitär', checked: true })).toBeOnTheScreen();
    await type('Telefon', '');
    await choose('Heizung');
    await press('Speichern');

    expect(store.contacts()).toEqual([{ ...PLUMBER, phone: null, trade: 'heating' }]);
    expect(rendered.getPathname()).toBe('/documents');
  });

  it('shows the hint for a stored value right away', async () => {
    await open(newStore([{ ...PLUMBER, website: null, phone: 'siehe Rechnung' }]), EDIT_ROUTE);

    expect(screen.getByText(/später nicht anrufen/)).toBeOnTheScreen();
    expect(screen.queryByText(/Website später nicht öffnen/)).toBeNull();
  });

  it('says that the contact is gone and leads back to the list', async () => {
    const rendered = await open(newStore(), EDIT_ROUTE);

    expect(screen.getByRole('header', { name: 'Kontakt nicht gefunden' })).toBeOnTheScreen();
    await press('Zurück zur Liste');

    expect(rendered.getPathname()).toBe('/documents');
  });

  it('keeps the input while the contact is in the trash, and saves it once restored', async () => {
    const store = newStore([PLUMBER]);
    const alert = spyOnAlert();
    const rendered = await open(store, EDIT_ROUTE);
    store.removeContact(CONTACT_ID);
    await type('Name', 'Anders');
    await press('Speichern');

    await press('Neu laden');
    expect(rendered.getPathname()).toBe('/documents/contact/edit');
    expect(screen.getByText(DELETED)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Speichern' })).toBeNull();
    expect(valueOf('Name')).toBe('Anders');
    // The input is not stored, so leaving still asks.
    await goBack();
    expect(alert.last().title).toBe('Eingaben verwerfen?');
    await alert.press('Weiter bearbeiten');

    store.restoreContact(CONTACT_ID);
    await press('Neu laden');
    await press('Speichern');

    expect(rendered.getPathname()).toBe('/documents');
    expect(store.contacts()).toEqual([{ ...PLUMBER, name: 'Anders' }]);
    expect(alert.shown()).toHaveLength(1);
  });

  it('says that the contact was deleted for good, and keeps the input (#763)', async () => {
    const store = newStore([PLUMBER]);
    const alert = spyOnAlert();
    const rendered = await open(store, EDIT_ROUTE);
    store.removeContact(CONTACT_ID);
    store.purgeContact(CONTACT_ID);
    await type('Name', 'Anders');
    await press('Speichern');

    await press('Neu laden');

    expect(rendered.getPathname()).toBe('/documents/contact/edit');
    expect(screen.getByText(DELETED)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Speichern' })).toBeNull();
    expect(valueOf('Name')).toBe('Anders');
    await goBack();
    expect(alert.last().title).toBe('Eingaben verwerfen?');
    await alert.press('Verwerfen');
    expect(rendered.getPathname()).toBe('/documents');
    expect(store.contacts()).toEqual([]);
  });
});

// What counts is what is stored, not what the form started with.
describe('leaving after an uncertain save, with every value back at the start (#600)', () => {
  const EDIT = '/documents/contact/edit';
  const NOT_SAVED = /^Heimro hat nachgesehen: Hier stehen Eingaben, die noch nicht/;
  const MAYBE_SAVED = /^Vielleicht sind die Eingaben schon gespeichert/;
  /** Saves another name, which fails with `error`, and types the first one again. */
  const saveAndTakeBack = async (
    store: FakeContactStore,
    kind: 'landThenFail' | 'throw',
    error = COMMIT_FAILED,
  ) => {
    store.queueFailure({ kind, error });
    const rendered = await open(store, EDIT_ROUTE);
    await type('Name', 'Neu');
    await press('Speichern');
    await type('Name', PLUMBER.name);
    return rendered;
  };

  it.each([
    ['a landed commit', 'landThenFail', COMMIT_FAILED],
    ['a lost commit', 'throw', COMMIT_FAILED],
    // It can follow a commit that lands later; the form has no "Neu laden" then.
    ['a failed rollback', 'throw', ROLLBACK_FAILED],
  ] as const)('asks while the outcome is open (%s)', async (_name, kind, error) => {
    const alert = spyOnAlert();
    const rendered = await saveAndTakeBack(newStore([PLUMBER]), kind, error);

    await goBack();

    expect(alert.last().title).toBe('Eingaben verwerfen?');
    expect(alert.last().message).toMatch(MAYBE_SAVED);
    expect(rendered.getPathname()).toBe(EDIT);
    await alert.press('Verwerfen');
    expect(rendered.getPathname()).toBe('/documents');
  });

  it('asks once "Neu laden" found the other name stored, and not for that name', async () => {
    const alert = spyOnAlert();
    const store = newStore([PLUMBER]);
    const rendered = await saveAndTakeBack(store, 'landThenFail');
    await press('Neu laden');
    expect(screen.getByText(NOT_SAVED)).toBeOnTheScreen();

    await goBack();
    expect(alert.last().message).toMatch(/^Hier stehen Eingaben, die noch nicht gespeichert sind/);
    await alert.press('Weiter bearbeiten');
    expect(rendered.getPathname()).toBe(EDIT);

    await type('Name', 'Neu');
    await goBack();
    expect(alert.shown()).toHaveLength(1);
    expect(rendered.getPathname()).toBe('/documents');
    expect(store.contacts()).toEqual([{ ...PLUMBER, name: 'Neu' }]);
  });

  it('never says that nothing is stored after a save that landed, if more was typed (#750)', async () => {
    const claims =
      /^Nicht gespeichert|Daten sind unverändert|Die Eingaben sind noch nicht|nichts? geändert/;
    const alert = spyOnAlert();
    const store = newStore([PLUMBER]);
    store.queueFailure({ kind: 'landThenFail', error: COMMIT_FAILED });
    await open(store, EDIT_ROUTE);
    await type('Telefon', '030 23125001');
    await press('Speichern');
    await type('Notiz', 'Neu');

    store.queueReadFailure(new DatabaseError({ code: 'read-failed', entity: 'contact' }));
    await press('Neu laden');
    expect(screen.getByText(/^Beim Lesen der Daten/)).toBeOnTheScreen();
    expect(screen.queryByText(claims)).toBeNull();

    await press('Erneut versuchen');
    expect(store.contacts()).toEqual([{ ...PLUMBER, phone: '030 23125001' }]);
    expect(screen.getByText(NOT_SAVED)).toBeOnTheScreen();
    expect(screen.queryByText(claims)).toBeNull();
    await goBack();
    expect(alert.last().message).not.toMatch(claims);
  });

  it('asks for an emptied form whose new contact landed, and not for what is stored', async () => {
    const alert = spyOnAlert();
    const store = newStore();
    store.queueFailure({ kind: 'landThenFail', error: COMMIT_FAILED });
    const rendered = await open(store, NEW_ROUTE);
    await type('Name', 'Muster GmbH');
    await choose('Heizung');
    await press('Speichern');
    await type('Name', '');
    await press('Neu laden');
    expect(screen.getByText(NOT_SAVED)).toBeOnTheScreen();

    await goBack();
    expect(alert.last().message).toMatch(/^Hier stehen Eingaben, die noch nicht gespeichert sind/);
    await alert.press('Weiter bearbeiten');
    expect(rendered.getPathname()).toBe('/documents/contact/new');

    // The trade cannot be taken back, so only this tells the stored state from the empty start.
    await type('Name', 'Muster GmbH');
    await goBack();
    expect(alert.shown()).toHaveLength(1);
    expect(rendered.getPathname()).toBe('/documents');
    expect(store.contacts()).toMatchObject([{ name: 'Muster GmbH', trade: 'heating' }]);
  });

  it('asks if what is stored could not be read after "Neu laden"', async () => {
    const alert = spyOnAlert();
    const store = newStore([PLUMBER]);
    const rendered = await saveAndTakeBack(store, 'landThenFail');
    // "Neu laden" itself still reads; the read right after it fails.
    const { contact } = store.access.repositories;
    const { findById } = contact;
    jest.spyOn(contact, 'findById').mockImplementationOnce((id) => {
      const found = findById(id);
      store.queueReadFailure(new DatabaseError({ code: 'read-failed', entity: 'contact' }));
      return found;
    });
    await press('Neu laden');
    expect(screen.getByText(NOT_SAVED)).toBeOnTheScreen();

    await goBack();

    expect(alert.last().title).toBe('Eingaben verwerfen?');
    expect(rendered.getPathname()).toBe(EDIT);
  });

  it('asks nothing once "Neu laden" found that the save did not land', async () => {
    const alert = spyOnAlert();
    const store = newStore([PLUMBER]);
    const rendered = await saveAndTakeBack(store, 'throw');

    // The first name is what is stored, so there is nothing left to save.
    await press('Neu laden');

    expect(alert.shown()).toEqual([]);
    expect(rendered.getPathname()).toBe('/documents');
    expect(store.contacts()).toEqual([PLUMBER]);
  });
});

describe('the contacts of the Documents tab', () => {
  it('lead to the form of a new contact and the page of a stored one, and show what was saved', async () => {
    const store = newStore([PLUMBER]);
    const rendered = await open(store, '/documents');
    await fireEvent.press(screen.getByRole('tab', { name: 'Kontakte' }));

    await press('Kontakt anlegen');
    expect(rendered.getPathname()).toBe('/documents/contact/new');
    expect(rendered.getSearchParams()).toEqual({ propertyId: HOUSE_ID });
    await type('Name', 'Ali Beispiel');
    await choose('Elektro');
    await press('Speichern');
    expect(await screen.findByLabelText('Ali Beispiel, Elektro')).toBeOnTheScreen();

    await press('Muster GmbH, Muster Holding, Sanitär');
    expect(rendered.getPathname()).toBe(`/documents/contact/${CONTACT_ID}`);
    expect(rendered.getSearchParams()).toEqual({ contactId: CONTACT_ID });
  });
});
