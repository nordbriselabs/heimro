// The page of a document and "Dokument bearbeiten" (#475) with the real lists, form and routes in
// Expo Router's test navigator, over in-memory repositories. Synthetic data only.
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { DatabaseError, type Document } from '@nordbrise/home-core';
import { router, Stack } from 'expo-router';
import { act, fireEvent, renderRouter, screen } from 'expo-router/testing-library';
import { AccessibilityInfo } from 'react-native';

import DocumentsTab from '../../../app/(tabs)/(documents)/documents/index';
import ContactDetailRoute from '../../../app/(tabs)/(home,documents)/documents/contact/[contactId]';
import DeviceDetailRoute from '../../../app/(tabs)/(home,documents)/documents/device/[deviceId]';
import DocumentDetailRoute from '../../../app/(tabs)/(home,documents)/documents/document/[documentId]';
import EditDocumentRoute from '../../../app/(tabs)/(home,documents)/documents/document/edit';
import { DataAccessProvider } from '../../../services/data-access/data-access-context';
import { WritesBlockedError } from '../../../services/data-access/guarded-repositories';
import { spyOnAlert } from '../../../test-support/alert-spy';
import {
  fakeDocumentStore,
  type FakeDocumentStore,
} from '../../../test-support/fake-document-store';
import {
  syntheticContact,
  syntheticDevice,
  syntheticDocument,
  syntheticFloor,
  syntheticProperty,
  syntheticRoom,
} from '../../../test-support/fake-read-access';

// Leaving the page deletes the copy of its file on the device (`document-pdf.test.tsx`).
jest.mock('../../../services/documents/expo-document-copies', () => ({
  discardLiveDocumentCopies: () => Promise.resolve(),
}));

const HOUSE_ID = '01900000-0000-7000-8000-0000000000a1';
const FLOOR_ID = '01900000-0000-7000-8000-0000000000b1';
const CONTACT_ID = '01900000-0000-7000-8000-0000000000c1';
const DEVICE_ID = '01900000-0000-7000-8000-0000000000d1';
const ROOM_ID = '01900000-0000-7000-8000-0000000000e1';
const DOCUMENT_ID = '01900000-0000-7000-8000-0000000000f1';
const PAGE = `/documents/document/${DOCUMENT_ID}`;
const CONTACT_PAGE = `/documents/contact/${CONTACT_ID}`;
const DEVICE_PAGE = `/documents/device/${DEVICE_ID}`;
const EDIT = '/documents/document/edit';
const EDIT_ROUTE = `${EDIT}?documentId=${DOCUMENT_ID}`;
const NBSP = '\u00A0';
const CONTACT_NAME = 'Erika Beispiel, Muster GmbH, Heizung';
const COMMIT_FAILED = new DatabaseError({
  code: 'write-failed',
  step: 'commit',
  reason: 'error',
  entity: null,
});
const READ_FAILED = new DatabaseError({ code: 'read-failed', entity: 'document' });

const INVOICE = syntheticDocument(DOCUMENT_ID, HOUSE_ID, {
  title: 'Rechnung Therme',
  kind: 'invoice',
  vendor: 'Muster GmbH',
  date: '2026-05-01',
  amountCents: 123456,
  warrantyUntil: '2028-05-01',
});
const LINKED: Document = {
  ...INVOICE,
  roomId: ROOM_ID,
  deviceId: DEVICE_ID,
  contactId: CONTACT_ID,
};

function newStore(document: Document | null = LINKED): FakeDocumentStore {
  return fakeDocumentStore({
    properties: [syntheticProperty(HOUSE_ID, 'Haus')],
    floors: [syntheticFloor(FLOOR_ID, HOUSE_ID, 'Keller', 0)],
    rooms: [syntheticRoom(ROOM_ID, 'Heizraum', FLOOR_ID)],
    contacts: [
      syntheticContact(CONTACT_ID, 'Erika Beispiel', { company: 'Muster GmbH', trade: 'heating' }),
    ],
    devices: [
      { ...syntheticDevice(DEVICE_ID, HOUSE_ID, 'Therme', ROOM_ID), contactId: CONTACT_ID },
    ],
    documents: document === null ? [] : [document],
  });
}

/** Opens the list and then `route` on top of it, as a tap in the list does. */
async function open(store: FakeDocumentStore, route: string) {
  const Layout = () => (
    <DataAccessProvider value={store.access}>
      <Stack />
    </DataAccessProvider>
  );
  const rendered = await renderRouter(
    {
      _layout: Layout,
      index: () => null,
      'room/[roomId]': () => null,
      'documents/index': DocumentsTab,
      'documents/contact/[contactId]': ContactDetailRoute,
      'documents/device/[deviceId]': DeviceDetailRoute,
      'documents/document/[documentId]': DocumentDetailRoute,
      'documents/document/edit': EditDocumentRoute,
    },
    { initialUrl: '/documents' },
  );
  if (route !== '/documents') await act(() => router.push(route as '/documents'));
  return rendered;
}

const press = (name: string | RegExp) => fireEvent.press(screen.getByRole('button', { name }));
const button = (name: string) => screen.queryByRole('button', { name });
const type = (label: string, text: string) =>
  fireEvent.changeText(screen.getByLabelText(label), text);
const blur = (label: string) => fireEvent(screen.getByLabelText(label), 'blur');
const valueOf = (label: string): unknown => screen.getByLabelText(label).props.value;
const choose = (name: string) => fireEvent.press(screen.getByRole('radio', { name }));
const goBack = () => act(() => router.back());
type Button = ReturnType<typeof screen.getByRole>;
/** Taps both, which may be the same one, before the next render. */
const tapBoth = (first: Button, second: Button) =>
  act(() => {
    first.props.onClick({ stopPropagation: () => undefined });
    second.props.onClick({ stopPropagation: () => undefined });
  });

afterEach(() => {
  jest.restoreAllMocks();
});

describe('the page of a document', () => {
  it('shows every detail, to be selected for copying', async () => {
    await open(newStore(), PAGE);

    expect(screen.getByRole('header', { name: 'Rechnung Therme' })).toBeOnTheScreen();
    for (const [label, value] of [
      ['Art', 'Rechnung'],
      ['Händler oder Handwerker', CONTACT_NAME],
      ['Datum', '01.05.2026'],
      ['Betrag', `1.234,56${NBSP}€`],
      ['Garantie bis', '01.05.2028'],
      ['Raum', 'Heizraum'],
      ['Gerät', 'Therme'],
    ] as const) {
      expect(screen.getByText(label)).toBeOnTheScreen();
      expect(screen.getByText(value).props.selectable).toBe(true);
    }
  });

  it('leaves out what is not filled in', async () => {
    const store = newStore(syntheticDocument(DOCUMENT_ID, HOUSE_ID, { title: 'Zettel' }));
    // Nothing is linked, so these reads must not matter.
    store.linked.failReads('floor', READ_FAILED);
    store.linked.failReads('device', READ_FAILED);
    store.linked.failReads('contact', READ_FAILED);
    await open(store, PAGE);

    expect(screen.getByText('Sonstiges')).toBeOnTheScreen();
    for (const label of [
      'Händler oder Handwerker',
      'Datum',
      'Betrag',
      'Garantie bis',
      'Raum',
      'Gerät',
    ]) {
      expect(screen.queryByText(label)).toBeNull();
    }
    expect(screen.getAllByRole('button')).toHaveLength(4);
    expect(button('Dokument löschen')).toBeOnTheScreen();
    expect(button('PDF öffnen')).toBeOnTheScreen();
    expect(button('Dokument teilen')).toBeOnTheScreen();
    expect(button('Bearbeiten')).toBeOnTheScreen();
  });

  it.each([
    ['Kontakt öffnen', `/documents/contact/${CONTACT_ID}`],
    ['Raum öffnen', `/room/${ROOM_ID}`],
    ['Gerät öffnen', `/documents/device/${DEVICE_ID}`],
  ])('leads with "%s" to its page and back', async (name, path) => {
    const rendered = await open(newStore(), PAGE);

    await press(name);
    expect(rendered.getPathname()).toBe(path);
    await goBack();

    expect(rendered.getPathname()).toBe(PAGE);
  });

  it('shows the stored company for a contact in the trash, no room or device in it', async () => {
    const store = newStore();
    store.linked.remove('contact', CONTACT_ID);
    store.linked.remove('room', ROOM_ID);
    store.linked.remove('device', DEVICE_ID);
    await open(store, PAGE);

    expect(screen.getByText('Händler oder Handwerker')).toBeOnTheScreen();
    expect(screen.getByText('Muster GmbH')).toBeOnTheScreen();
    expect(screen.queryByText('Raum')).toBeNull();
    expect(screen.queryByText('Gerät')).toBeNull();
    // For the file, to the form and to delete, none to what is in the trash.
    expect(screen.getAllByRole('button')).toHaveLength(4);
    expect(button('Dokument löschen')).toBeOnTheScreen();
    expect(button('PDF öffnen')).toBeOnTheScreen();
    expect(button('Dokument teilen')).toBeOnTheScreen();
    expect(button('Bearbeiten')).toBeOnTheScreen();
  });

  it.each([
    ['contact', 'Kontakt', 'Kontakt öffnen'],
    ['floor', 'Raum', 'Raum öffnen'],
    ['device', 'Gerät', 'Gerät öffnen'],
  ] as const)(
    'keeps the rest in reach when the %s cannot be read, and reads again',
    async (entity, title, way) => {
      const store = newStore();
      store.linked.failReads(entity, READ_FAILED);
      await open(store, PAGE);

      expect(screen.getByText('01.05.2026')).toBeOnTheScreen();
      expect(screen.getByRole('header', { name: title })).toBeOnTheScreen();
      expect(screen.getByText(/^Beim Lesen der Daten/)).toBeOnTheScreen();
      // The stored name stays while the contact is unknown.
      expect(screen.queryByText('Muster GmbH') !== null).toBe(entity === 'contact');
      store.linked.failReads(entity, null);
      await press('Erneut versuchen');

      expect(button(way)).toBeOnTheScreen();
      expect(screen.queryByText(/^Beim Lesen der Daten/)).toBeNull();
    },
  );

  it('leads to the form with the ID alone and shows what was changed there', async () => {
    const rendered = await open(newStore(), PAGE);

    await press('Bearbeiten');
    expect(rendered.getPathname()).toBe(EDIT);
    expect(rendered.getSearchParams()).toEqual({ documentId: DOCUMENT_ID });
    await type('Titel', 'Rechnung Heizung');
    await press('Speichern');

    expect(rendered.getPathname()).toBe(PAGE);
    expect(screen.getByRole('header', { name: 'Rechnung Heizung' })).toBeOnTheScreen();
  });

  it('opens one form for a double tap on "Bearbeiten", and another one later', async () => {
    const rendered = await open(newStore(), PAGE);
    const edit = screen.getByRole('button', { name: 'Bearbeiten' });
    // Both taps before the next render.
    await act(() => {
      edit.props.onClick({ stopPropagation: () => undefined });
      edit.props.onClick({ stopPropagation: () => undefined });
    });
    expect(rendered.getPathname()).toBe(EDIT);
    await type('Titel', 'Rechnung Heizung');
    await press('Speichern');

    // No second form with the old values below the first one.
    expect(rendered.getPathname()).toBe(PAGE);
    expect(screen.getByRole('header', { name: 'Rechnung Heizung' })).toBeOnTheScreen();

    await press('Bearbeiten');
    expect(rendered.getPathname()).toBe(EDIT);
  });

  it.each([
    ['Kontakt öffnen', 'Kontakt öffnen', `/documents/contact/${CONTACT_ID}`],
    ['Raum öffnen', 'Raum öffnen', `/room/${ROOM_ID}`],
    ['Gerät öffnen', 'Gerät öffnen', `/documents/device/${DEVICE_ID}`],
    // Quick taps on two ways open the first one alone.
    ['Kontakt öffnen', 'Gerät öffnen', `/documents/contact/${CONTACT_ID}`],
    ['Raum öffnen', 'Bearbeiten', `/room/${ROOM_ID}`],
  ])(
    'opens one page for quick taps on "%s" and "%s", and another one later (#594)',
    async (first, second, path) => {
      const rendered = await open(newStore(), PAGE);

      await tapBoth(
        screen.getByRole('button', { name: first }),
        screen.getByRole('button', { name: second }),
      );
      expect(rendered.getPathname()).toBe(path);
      // One step back: no second page below the first one.
      await goBack();
      expect(rendered.getPathname()).toBe(PAGE);

      await press(first);
      expect(rendered.getPathname()).toBe(path);
    },
  );
});

describe('the ways to the page of a document', () => {
  it.each([
    ['the list', '/documents'],
    ['the page of its contact', `/documents/contact/${CONTACT_ID}`],
    ['the page of its device', `/documents/device/${DEVICE_ID}`],
  ])('open it once for a double tap in %s, and again later (#594)', async (_name, route) => {
    const rendered = await open(newStore(), route);
    const row = () => screen.getByRole('button', { name: /^Rechnung Therme, Rechnung/ });

    await tapBoth(row(), row());
    expect(rendered.getPathname()).toBe(PAGE);
    await goBack();
    expect(rendered.getPathname()).toBe(route);

    await fireEvent.press(row());
    expect(rendered.getPathname()).toBe(PAGE);
  });

  it.each([
    ['the list', '/documents'],
    ['the page of its contact', `/documents/contact/${CONTACT_ID}`],
    ['the page of its device', `/documents/device/${DEVICE_ID}`],
  ])('lead there from %s and back', async (_name, route) => {
    const rendered = await open(newStore(), route);
    const row = screen.getByRole('button', { name: /^Rechnung Therme, Rechnung, 01\.05\.2026/ });
    expect(row.props.accessibilityHint).toBe('Öffnet das Dokument.');

    await fireEvent.press(row);
    expect(rendered.getPathname()).toBe(PAGE);
    await goBack();

    expect(rendered.getPathname()).toBe(route);
  });

  it.each([
    ['a device in the list', '/documents', 'Geräte', /^Therme, /, /^Therme, /, DEVICE_PAGE],
    ['a contact in the list', '/documents', 'Kontakte', /^Erika /, /^Erika /, CONTACT_PAGE],
    ['a device of a contact', CONTACT_PAGE, null, /^Therme, /, /^Therme, /, DEVICE_PAGE],
    // Quick taps on two ways open the first one alone.
    ['a device and "+ Gerät"', '/documents', 'Geräte', /^Therme, /, 'Gerät anlegen', DEVICE_PAGE],
    ['a contact and "+"', '/documents', 'Kontakte', /^Erika /, 'Kontakt anlegen', CONTACT_PAGE],
    ['a device and the form', CONTACT_PAGE, null, /^Therme, /, 'Bearbeiten', DEVICE_PAGE],
  ])(
    'open one page for quick taps on %s, and another one later (#597)',
    async (_name, route, tab, first, second, path) => {
      const rendered = await open(newStore(), route);
      if (tab !== null) await fireEvent.press(screen.getByRole('tab', { name: tab }));

      await tapBoth(
        screen.getByRole('button', { name: first }),
        screen.getByRole('button', { name: second }),
      );
      expect(rendered.getPathname()).toBe(path);
      // One step back: no second page below the first one.
      await goBack();
      expect(rendered.getPathname()).toBe(route);

      await press(first);
      expect(rendered.getPathname()).toBe(path);
    },
  );

  it.each([PAGE, EDIT_ROUTE])(
    'say that there is no such document and lead back to the list (%s)',
    async (route) => {
      const rendered = await open(newStore(null), route);

      expect(screen.getByRole('header', { name: 'Dokument nicht gefunden' })).toBeOnTheScreen();
      await press('Zurück zur Liste');

      expect(rendered.getPathname()).toBe('/documents');
    },
  );
});

describe('Dokument bearbeiten', () => {
  it('starts with the stored values and saves every field', async () => {
    const store = newStore(INVOICE);
    const rendered = await open(store, EDIT_ROUTE);

    expect(
      ['Titel', 'Händler oder Handwerker', 'Datum', 'Betrag in Euro', 'Garantie bis'].map(valueOf),
    ).toEqual(['Rechnung Therme', 'Muster GmbH', '01.05.2026', '1234,56', '01.05.2028']);
    expect(screen.getByRole('radio', { name: 'Rechnung', checked: true })).toBeOnTheScreen();
    await type('Titel', 'Wartung');
    await choose('Vertrag');
    await type('Händler oder Handwerker', 'Ali Beispiel');
    await type('Datum', '3.2.2027');
    await type('Betrag in Euro', '1.234,50');
    await type('Garantie bis', '3.2.2029');
    await press('Speichern');

    expect(store.documents()).toEqual([
      {
        ...INVOICE,
        title: 'Wartung',
        kind: 'contract',
        vendor: 'Ali Beispiel',
        date: '2027-02-03',
        amountCents: 123450,
        warrantyUntil: '2029-02-03',
      },
    ]);
    expect(rendered.getPathname()).toBe('/documents');
  });

  it('needs the title alone', async () => {
    const store = newStore(INVOICE);
    await open(store, EDIT_ROUTE);
    for (const label of ['Händler oder Handwerker', 'Datum', 'Betrag in Euro', 'Garantie bis']) {
      await type(label, '');
    }

    await press('Speichern');

    expect(store.documents()).toEqual([
      { ...INVOICE, vendor: null, date: null, amountCents: null, warrantyUntil: null },
    ]);
  });

  it.each([true, false])(
    'keeps contact, room and device while other values change (contact in the trash: %s)',
    async (inTrash) => {
      const store = newStore();
      if (inTrash) store.linked.remove('contact', CONTACT_ID);
      await open(store, EDIT_ROUTE);

      // The name comes from the contact: shown, not typed.
      expect(screen.getByText('Muster GmbH')).toBeOnTheScreen();
      expect(screen.queryByLabelText('Händler oder Handwerker')).toBeNull();
      expect(screen.getByText(/^Der Name kommt vom verknüpften Kontakt/)).toBeOnTheScreen();
      await type('Betrag in Euro', '5');
      await press('Speichern');

      expect(store.documents()).toEqual([{ ...LINKED, amountCents: 500 }]);
    },
  );

  it('saves once for a double tap', async () => {
    const store = newStore();
    await open(store, EDIT_ROUTE);
    await type('Titel', 'Neu');
    const save = screen.getByRole('button', { name: 'Speichern' });
    // Both taps before the next render.
    await act(() => {
      save.props.onClick({ stopPropagation: () => undefined });
      save.props.onClick({ stopPropagation: () => undefined });
    });

    expect(store.patches()).toEqual([{ title: 'Neu' }]);
  });

  it('explains an amount at the field once the user is done with it', async () => {
    await open(newStore(), EDIT_ROUTE);
    const hint = () => screen.getByLabelText('Betrag in Euro').props.accessibilityHint;
    expect(hint()).toMatch(/^Cent mit Komma/);

    await type('Betrag in Euro', '1.234');
    expect(hint()).toMatch(/^Cent mit Komma/);
    await blur('Betrag in Euro');
    expect(screen.getByText(/^Dieser Betrag lässt sich verschieden lesen/)).toBeOnTheScreen();
    expect(hint()).toMatch(/^Dieser Betrag/);

    await type('Betrag in Euro', '1.234,00');
    await blur('Betrag in Euro');
    expect(hint()).toMatch(/^Cent mit Komma/);
  });

  it('says at the warranty that it ends before the date, whichever of the two changed', async () => {
    const text = /^Das Garantieende liegt vor dem Datum des Dokuments/;
    const store = newStore();
    await open(store, EDIT_ROUTE);

    await type('Garantie bis', '1.1.2026');
    await blur('Garantie bis');
    expect(screen.getByLabelText('Garantie bis').props.accessibilityHint).toMatch(text);
    await type('Garantie bis', '1.1.2027');
    expect(screen.queryByText(text)).toBeNull();

    await type('Datum', '1.1.2030');
    await blur('Datum');
    expect(screen.getByLabelText('Garantie bis').props.accessibilityHint).toMatch(text);
    await press('Speichern');
    expect(
      screen.getByText('Nicht gespeichert. Diese Angaben prüfen: Garantie bis.'),
    ).toBeVisible();
    expect(store.documents()).toEqual([LINKED]);

    // An earlier date fixes it as well.
    await type('Datum', '1.1.2020');
    expect(screen.queryByText(/Diese Angaben prüfen/)).toBeNull();
    expect(screen.queryByText(text)).toBeNull();
    await press('Speichern');
    expect(store.documents()).toMatchObject([{ date: '2020-01-01', warrantyUntil: '2027-01-01' }]);
  });

  it('marks every refused field at once, says which, and clears each when it changes', async () => {
    const announce = jest
      .spyOn(AccessibilityInfo, 'announceForAccessibility')
      .mockImplementation(() => {});
    const store = newStore();
    await open(store, EDIT_ROUTE);
    await type('Titel', ' ');
    await type('Betrag in Euro', 'viel');

    await press('Speichern');

    expect(screen.getByText(/^Der Titel fehlt\./)).toBeOnTheScreen();
    expect(screen.getByText(/^Heimro kann diesen Betrag nicht lesen/)).toBeOnTheScreen();
    const refused = 'Nicht gespeichert. Diese Angaben prüfen: Titel, Betrag in Euro.';
    expect(screen.getByText(refused)).toBeOnTheScreen();
    expect(announce).toHaveBeenLastCalledWith(refused);
    expect(store.patches()).toEqual([]);

    await type('Titel', 'Neu');
    expect(screen.getByText(/Diese Angaben prüfen: Betrag in Euro\./)).toBeOnTheScreen();
    await type('Betrag in Euro', '');
    expect(screen.queryByText(/Diese Angaben prüfen/)).toBeNull();
  });

  it('keeps the input after a failed save and stores it on "Erneut versuchen"', async () => {
    const store = newStore();
    store.queueFailure({ kind: 'throw', error: new WritesBlockedError() });
    const rendered = await open(store, EDIT_ROUTE);
    await type('Titel', 'Neu');
    await type('Betrag in Euro', '5');

    await press('Speichern');

    expect(screen.getByRole('header', { name: 'Nicht gespeichert' })).toBeOnTheScreen();
    expect([valueOf('Titel'), valueOf('Betrag in Euro')]).toEqual(['Neu', '5']);
    expect(store.documents()).toEqual([LINKED]);
    await press('Erneut versuchen');
    expect(store.documents()).toEqual([{ ...LINKED, title: 'Neu', amountCents: 500 }]);
    expect(rendered.getPathname()).toBe('/documents');
  });

  it('after an uncertain save that landed, "Neu laden" goes back', async () => {
    const store = newStore();
    store.queueFailure({ kind: 'landThenFail', error: COMMIT_FAILED });
    const rendered = await open(store, EDIT_ROUTE);
    await type('Titel', 'Neu');
    await press('Speichern');
    expect(button('Speichern')).toBeNull();

    await press('Neu laden');

    expect(rendered.getPathname()).toBe('/documents');
    expect(store.patches()).toHaveLength(1);
  });

  it('says so when an uncertain save did not land, also after a failed read', async () => {
    const store = newStore();
    store.queueFailure({ kind: 'throw', error: COMMIT_FAILED });
    await open(store, EDIT_ROUTE);
    await type('Titel', 'Neu');
    await press('Speichern');
    store.failReads(READ_FAILED);
    await press('Neu laden');
    expect(screen.getByRole('header', { name: 'Daten nicht geladen' })).toBeOnTheScreen();
    store.failReads(null);

    // Reads again, never saves.
    await press('Erneut versuchen');

    expect(store.patches()).toHaveLength(1);
    expect(
      screen.getByText(/^Heimro hat nachgesehen: Hier stehen Eingaben, die noch nicht/),
    ).toBeOnTheScreen();
    await press('Speichern');
    expect(store.documents()).toEqual([{ ...LINKED, title: 'Neu' }]);
  });

  it('explains that the document is gone and saves the same input once it is restored', async () => {
    const store = newStore();
    const rendered = await open(store, EDIT_ROUTE);
    store.remove(DOCUMENT_ID);
    await type('Titel', 'Neu');

    await press('Speichern');
    expect(screen.getByText(/Dieses Dokument wurde inzwischen gelöscht/)).toBeOnTheScreen();
    expect(rendered.getPathname()).toBe(EDIT);
    expect(valueOf('Titel')).toBe('Neu');

    store.restore(LINKED);
    await press('Speichern');
    expect(store.documents()).toEqual([{ ...LINKED, title: 'Neu' }]);
  });

  it('never calls a save that landed not saved, if the document is in the trash by then', async () => {
    const store = newStore();
    store.queueFailure({ kind: 'landThenFail', error: COMMIT_FAILED });
    const rendered = await open(store, EDIT_ROUTE);
    await type('Titel', 'Neu');
    await press('Speichern');
    store.remove(DOCUMENT_ID);

    await press('Neu laden');

    expect(screen.getByText(/^Der Eintrag ist gelöscht.*Papierkorb/)).toBeOnTheScreen();
    expect(screen.queryByText(/nichts? (gespeichert|geändert|übernommen)/i)).toBeNull();
    expect(button('Speichern')).toBeNull();
    expect(valueOf('Titel')).toBe('Neu');

    store.restore({ ...LINKED, title: 'Neu' });
    await press('Neu laden');
    expect(rendered.getPathname()).toBe('/documents');
    expect(store.patches()).toHaveLength(1);
  });

  it('asks before unsaved input is dropped, and not for an untouched form', async () => {
    const alert = spyOnAlert();
    const store = newStore();
    const rendered = await open(store, EDIT_ROUTE);
    await type('Titel', 'Neu');

    await goBack();
    expect(alert.last().title).toBe('Eingaben verwerfen?');
    await alert.press('Weiter bearbeiten');
    expect(rendered.getPathname()).toBe(EDIT);
    expect(valueOf('Titel')).toBe('Neu');

    await type('Titel', LINKED.title);
    await goBack();
    expect(alert.shown()).toHaveLength(1);
    expect(rendered.getPathname()).toBe('/documents');
    expect(store.patches()).toEqual([]);
  });
});

// What counts is what is stored, not what the form started with.
describe('leaving after an uncertain save, with every value back at the start (#597)', () => {
  const NOT_SAVED = /^Heimro hat nachgesehen: Hier stehen Eingaben, die noch nicht/;
  /** Saves another title, whose outcome stays open, and types the first one again. */
  const saveAndTakeBack = async (store: FakeDocumentStore, kind: 'landThenFail' | 'throw') => {
    store.queueFailure({ kind, error: COMMIT_FAILED });
    const rendered = await open(store, EDIT_ROUTE);
    await type('Titel', 'Neu');
    await press('Speichern');
    await type('Titel', LINKED.title);
    return rendered;
  };

  it.each(['landThenFail', 'throw'] as const)(
    'asks while the outcome is open (%s)',
    async (kind) => {
      const alert = spyOnAlert();
      const rendered = await saveAndTakeBack(newStore(), kind);

      await goBack();

      expect(alert.last().title).toBe('Eingaben verwerfen?');
      expect(alert.last().message).toMatch(/^Vielleicht sind die Eingaben schon gespeichert/);
      expect(rendered.getPathname()).toBe(EDIT);
      await alert.press('Verwerfen');
      expect(rendered.getPathname()).toBe('/documents');
    },
  );

  it('asks after a failed rollback, which can follow a commit that lands later (#600)', async () => {
    const alert = spyOnAlert();
    const store = newStore();
    store.queueFailure({ kind: 'throw', error: new DatabaseError({ code: 'rollback-failed' }) });
    const rendered = await open(store, EDIT_ROUTE);
    await type('Titel', 'Neu');
    await press('Speichern');
    await type('Titel', LINKED.title);

    await goBack();

    expect(alert.last().message).toMatch(/^Vielleicht sind die Eingaben schon gespeichert/);
    expect(rendered.getPathname()).toBe(EDIT);
  });

  it('asks once "Neu laden" found the other title stored, and not for that title', async () => {
    const alert = spyOnAlert();
    const store = newStore();
    const rendered = await saveAndTakeBack(store, 'landThenFail');
    await press('Neu laden');
    expect(screen.getByText(NOT_SAVED)).toBeOnTheScreen();

    await goBack();
    expect(alert.last().message).toMatch(/^Hier stehen Eingaben, die noch nicht gespeichert sind/);
    await alert.press('Weiter bearbeiten');
    expect(rendered.getPathname()).toBe(EDIT);

    await type('Titel', 'Neu');
    await goBack();
    expect(alert.shown()).toHaveLength(1);
    expect(rendered.getPathname()).toBe('/documents');
    expect(store.documents()).toEqual([{ ...LINKED, title: 'Neu' }]);
  });

  it('never says that nothing is stored after a save that landed, if more was typed (#750)', async () => {
    const claims =
      /^Nicht gespeichert|Daten sind unverändert|Die Eingaben sind noch nicht|nichts? geändert/;
    const alert = spyOnAlert();
    const store = newStore();
    store.queueFailure({ kind: 'landThenFail', error: COMMIT_FAILED });
    await open(store, EDIT_ROUTE);
    await type('Titel', 'Neu');
    await press('Speichern');
    await type('Betrag in Euro', '5');

    store.failReads(READ_FAILED);
    await press('Neu laden');
    expect(screen.getByText(/^Beim Lesen der Daten/)).toBeOnTheScreen();
    expect(screen.queryByText(claims)).toBeNull();

    store.failReads(null);
    await press('Erneut versuchen');
    expect(store.documents()).toEqual([{ ...LINKED, title: 'Neu' }]);
    expect(screen.getByText(NOT_SAVED)).toBeOnTheScreen();
    expect(screen.queryByText(claims)).toBeNull();
    await goBack();
    expect(alert.last().message).not.toMatch(claims);
  });

  it('asks if what is stored could not be read after "Neu laden"', async () => {
    const alert = spyOnAlert();
    const store = newStore();
    const rendered = await saveAndTakeBack(store, 'landThenFail');
    // "Neu laden" itself still reads; the read right after it fails.
    const { document } = store.access.repositories;
    const { findById } = document;
    jest.spyOn(document, 'findById').mockImplementationOnce((id) => {
      const found = findById(id);
      store.failReads(READ_FAILED);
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
    const store = newStore();
    const rendered = await saveAndTakeBack(store, 'throw');

    // The first title is what is stored, so there is nothing left to save.
    await press('Neu laden');

    expect(alert.shown()).toEqual([]);
    expect(rendered.getPathname()).toBe('/documents');
    expect(store.documents()).toEqual([LINKED]);
  });
});
