// "Gerät anlegen" and "Gerät bearbeiten" (#474) with the real list, forms and routes in Expo
// Router's test navigator, over in-memory repositories. Synthetic data only.
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { DatabaseError } from '@nordbrise/home-core';
import { router, Stack } from 'expo-router';
import { act, fireEvent, renderRouter, screen } from 'expo-router/testing-library';
import { AccessibilityInfo } from 'react-native';

import DocumentsTab from '../../../app/(tabs)/(documents)/documents/index';
import CreateContactRoute from '../../../app/(tabs)/(home,documents)/documents/contact/new';
import DeviceDetailRoute from '../../../app/(tabs)/(home,documents)/documents/device/[deviceId]';
import EditDeviceRoute from '../../../app/(tabs)/(home,documents)/documents/device/edit';
import CreateDeviceRoute from '../../../app/(tabs)/(home,documents)/documents/device/new';
import { deliverNewContact } from '../../../features/contacts/new-contact-request';
import { DataAccessProvider } from '../../../services/data-access/data-access-context';
import { WritesBlockedError } from '../../../services/data-access/guarded-repositories';
import { spyOnAlert } from '../../../test-support/alert-spy';
import {
  fakeDeviceStore,
  type FakeDeviceStore,
  type FakeDeviceStoreData,
} from '../../../test-support/fake-device-store';
import {
  syntheticContact,
  syntheticDevice,
  syntheticDocument,
  syntheticFloor,
  syntheticProperty,
  syntheticRoom,
} from '../../../test-support/fake-read-access';

const HOUSE_ID = '01900000-0000-7000-8000-0000000000a1';
const GROUND_ID = '01900000-0000-7000-8000-0000000000b1';
const UPPER_ID = '01900000-0000-7000-8000-0000000000b2';
const ATTIC_ID = '01900000-0000-7000-8000-0000000000b3';
const CONTACT_ID = '01900000-0000-7000-8000-0000000000c1';
const TILER_ID = '01900000-0000-7000-8000-0000000000c2';
const DEVICE_ID = '01900000-0000-7000-8000-0000000000d1';
const KITCHEN_ID = '01900000-0000-7000-8000-0000000000e1';
const BATH_ID = '01900000-0000-7000-8000-0000000000e2';
const UPPER_BATH_ID = '01900000-0000-7000-8000-0000000000e3';
const NEW_ROUTE = `/documents/device/new?propertyId=${HOUSE_ID}`;
const EDIT_ROUTE = `/documents/device/edit?deviceId=${DEVICE_ID}`;
const COMMIT_FAILED = new DatabaseError({
  code: 'write-failed',
  step: 'commit',
  reason: 'error',
  entity: null,
});
const ROLLBACK_FAILED = new DatabaseError({ code: 'rollback-failed' });
const READ_FAILED = new DatabaseError({ code: 'read-failed', entity: 'device' });
const HEATING = {
  ...syntheticDevice(DEVICE_ID, HOUSE_ID, 'Heizung', KITCHEN_ID),
  manufacturer: 'Beispielwerk',
  model: 'B 200',
  serialNumber: 'SN-0001',
  installedAt: '2020-02-03',
  contactId: CONTACT_ID,
  note: 'Wartung im Herbst',
};

function newStore(data: Partial<FakeDeviceStoreData> = {}): FakeDeviceStore {
  return fakeDeviceStore({
    properties: [syntheticProperty(HOUSE_ID, 'Haus')],
    floors: [
      syntheticFloor(GROUND_ID, HOUSE_ID, 'Erdgeschoss', 0),
      syntheticFloor(UPPER_ID, HOUSE_ID, 'Obergeschoss', 1),
      syntheticFloor(ATTIC_ID, HOUSE_ID, 'Dachboden', 2),
    ],
    rooms: [
      syntheticRoom(KITCHEN_ID, 'Küche', GROUND_ID),
      syntheticRoom(BATH_ID, 'Bad', GROUND_ID),
      syntheticRoom(UPPER_BATH_ID, 'Bad', UPPER_ID),
    ],
    contacts: [
      syntheticContact(TILER_ID, 'Zimmer Fliesen', { trade: 'tiling' }),
      syntheticContact(CONTACT_ID, 'Muster GmbH', { company: 'Muster Holding', trade: 'heating' }),
    ],
    ...data,
  });
}

/** Opens the list and then `route` on top of it, as a tap in the list does. */
async function open(store: FakeDeviceStore, route: string) {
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
      'documents/contact/new': CreateContactRoute,
      'documents/device/[deviceId]': DeviceDetailRoute,
      'documents/device/new': CreateDeviceRoute,
      'documents/device/edit': EditDeviceRoute,
    },
    { initialUrl: '/documents' },
  );
  await act(() => router.push(route as '/documents'));
  return rendered;
}

const type = (label: string, text: string) =>
  fireEvent.changeText(screen.getByLabelText(label), text);
const press = (name: string | RegExp) => fireEvent.press(screen.getByRole('button', { name }));
const choose = (name: string) => fireEvent.press(screen.getByRole('radio', { name }));
const valueOf = (label: string): unknown => screen.getByLabelText(label).props.value;
const goBack = () => act(() => router.back());
const button = (name: string) => screen.queryByRole('button', { name });

afterEach(() => {
  jest.restoreAllMocks();
});

describe('Gerät anlegen', () => {
  it('stores the name alone for the home shown, once, and goes back', async () => {
    const store = newStore();
    const alert = spyOnAlert();
    const rendered = await open(store, NEW_ROUTE);

    await type('Name', 'Waschmaschine');
    const save = screen.getByRole('button', { name: 'Speichern' });
    // Both taps before the next render.
    await act(() => {
      save.props.onClick({ stopPropagation: () => undefined });
      save.props.onClick({ stopPropagation: () => undefined });
    });

    expect(store.devices()).toMatchObject([
      { propertyId: HOUSE_ID, name: 'Waschmaschine', roomId: null, contactId: null, model: null },
    ]);
    expect(store.writeCalls()).toBe(1);
    expect(rendered.getPathname()).toBe('/documents');
    expect(alert.shown()).toEqual([]);
  });

  it('stores every field, the day typed as a German date', async () => {
    const store = newStore();
    await open(store, NEW_ROUTE);

    await type('Name', 'Heizung');
    await type('Hersteller', 'Beispielwerk');
    await type('Modell', 'B 200');
    await type('Seriennummer', 'SN-0001');
    await type('Einbaudatum', '3.2.2020');
    await press('Raum: Kein Raum');
    await choose('Küche, Erdgeschoss');
    await press('Eingebaut von: Kein Kontakt');
    await choose('Muster GmbH, Muster Holding, Heizung');
    await type('Notiz', 'Wartung im Herbst');
    await press('Speichern');

    const [stored] = store.devices();
    expect(stored).toEqual({ ...HEATING, id: stored?.id });
  });

  it('offers the rooms by floor, tells two of one name apart, and closes on a choice', async () => {
    await open(newStore(), NEW_ROUTE);
    expect(screen.queryByRole('radio')).toBeNull();

    await press('Raum: Kein Raum');

    expect(screen.getByRole('button', { name: 'Raum: Kein Raum', expanded: true })).toBeVisible();
    expect(screen.getAllByRole('radio').map((entry) => entry.props.accessibilityLabel)).toEqual([
      'Kein Raum',
      'Küche, Erdgeschoss',
      'Bad, Erdgeschoss',
      'Bad, Obergeschoss',
    ]);
    // A floor without a room is no heading.
    expect(screen.queryByText('Dachboden')).toBeNull();
    await choose('Bad, Obergeschoss');
    expect(screen.queryByRole('radio')).toBeNull();
    expect(button('Raum: Bad, Obergeschoss')).toBeOnTheScreen();

    await press('Raum: Bad, Obergeschoss');
    expect(
      screen.getByRole('radio', { name: 'Bad, Obergeschoss', checked: true }),
    ).toBeOnTheScreen();
    await choose('Kein Raum');
    expect(button('Raum: Kein Raum')).toBeOnTheScreen();
  });

  it('says where rooms and contacts come from when there are none', async () => {
    await open(newStore({ rooms: [], contacts: [] }), NEW_ROUTE);

    await press('Raum: Kein Raum');
    await press('Eingebaut von: Kein Kontakt');

    expect(screen.getByText(/^Noch keine Räume\. Unter „Home“/)).toBeOnTheScreen();
    expect(screen.getByText(/^Noch keine Kontakte\. Mit „Neuer Kontakt“/)).toBeOnTheScreen();
  });

  it('chooses the contact made with "Neuer Kontakt" and keeps every other input', async () => {
    const store = newStore();
    const rendered = await open(store, NEW_ROUTE);
    await type('Name', 'Heizung');
    await type('Einbaudatum', '3.2.2020');
    await press('Raum: Kein Raum');
    await choose('Küche, Erdgeschoss');
    await press('Eingebaut von: Kein Kontakt');

    await press('Neuer Kontakt');
    expect(rendered.getPathname()).toBe('/documents/contact/new');
    await type('Name', 'Ali Beispiel');
    await choose('Elektro');
    await press('Speichern');

    expect(rendered.getPathname()).toBe('/documents/device/new');
    expect(button('Eingebaut von: Ali Beispiel, Elektro')).toBeOnTheScreen();
    expect(button('Raum: Küche, Erdgeschoss')).toBeOnTheScreen();
    expect([valueOf('Name'), valueOf('Einbaudatum')]).toEqual(['Heizung', '3.2.2020']);

    await press('Speichern');
    const created = store.contacts().find(({ name }) => name === 'Ali Beispiel');
    expect(created?.propertyId).toBe(HOUSE_ID);
    expect(store.devices()).toMatchObject([
      { name: 'Heizung', roomId: KITCHEN_ID, contactId: created?.id },
    ]);
  });

  it('keeps the choice when "Neuer Kontakt" is left without saving', async () => {
    const store = newStore();
    const rendered = await open(store, NEW_ROUTE);
    await type('Name', 'Heizung');
    await press('Eingebaut von: Kein Kontakt');
    await press('Neuer Kontakt');

    await goBack();

    expect(rendered.getPathname()).toBe('/documents/device/new');
    expect(valueOf('Name')).toBe('Heizung');
    expect(button('Eingebaut von: Kein Kontakt')).toBeOnTheScreen();
    // A request that is not the open one reaches nobody.
    await act(() => deliverNewContact('unknown', syntheticContact('k9', 'Fremd')));
    expect(button('Eingebaut von: Kein Kontakt')).toBeOnTheScreen();
  });

  it('opens one contact form for a double tap, closes the list, and opens another later', async () => {
    const rendered = await open(newStore(), NEW_ROUTE);
    await press('Eingebaut von: Kein Kontakt');
    const create = screen.getByRole('button', { name: 'Neuer Kontakt' });
    // Both taps before the next render.
    await act(() => {
      create.props.onClick({ stopPropagation: () => undefined });
      create.props.onClick({ stopPropagation: () => undefined });
    });
    expect(rendered.getPathname()).toBe('/documents/contact/new');

    await goBack();
    expect(rendered.getPathname()).toBe('/documents/device/new');
    expect(screen.queryByRole('radio')).toBeNull();
    expect(button('Neuer Kontakt')).toBeNull();

    await press('Eingebaut von: Kein Kontakt');
    await press('Neuer Kontakt');
    expect(rendered.getPathname()).toBe('/documents/contact/new');
  });

  it('explains an invalid day at the field once the user is done with it', async () => {
    await open(newStore(), NEW_ROUTE);
    const day = () => screen.getByLabelText('Einbaudatum');
    expect(day().props.accessibilityHint).toMatch(/zum Beispiel 03\.02\.2027/);

    await type('Einbaudatum', '31.2.2020');
    expect(screen.queryByText(/im Kalender nicht/)).toBeNull();
    await fireEvent(day(), 'blur');
    expect(screen.getByText(/^Diesen Tag gibt es im Kalender nicht/)).toBeOnTheScreen();
    expect(day().props.accessibilityHint).toMatch(/^Diesen Tag gibt es/);

    await type('Einbaudatum', '3.2.20');
    expect(screen.queryByText(/im Kalender nicht/)).toBeNull();
    await fireEvent(day(), 'blur');
    expect(screen.getByText(/^Das Jahr hat nur zwei Ziffern/)).toBeOnTheScreen();

    await type('Einbaudatum', '');
    await fireEvent(day(), 'blur');
    expect(day().props.accessibilityHint).toMatch(/zum Beispiel 03\.02\.2027/);
  });

  it('marks every refused field at once, says which, and clears each when it changes', async () => {
    const store = newStore();
    const announce = jest
      .spyOn(AccessibilityInfo, 'announceForAccessibility')
      .mockImplementation(() => {});
    await open(store, NEW_ROUTE);
    await type('Einbaudatum', 'gestern');

    await press('Speichern');

    expect(screen.getByText(/^Der Name fehlt\./)).toBeOnTheScreen();
    expect(screen.getByText(/^Heimro kann dieses Datum nicht lesen/)).toBeOnTheScreen();
    const refused = 'Nicht gespeichert. Diese Angaben prüfen: Name, Einbaudatum.';
    expect(screen.getByText(refused)).toBeOnTheScreen();
    expect(announce).toHaveBeenLastCalledWith(refused);
    expect(store.writeCalls()).toBe(0);

    await type('Name', 'Heizung');
    expect(screen.getByText(/Diese Angaben prüfen: Einbaudatum\./)).toBeOnTheScreen();
    await type('Einbaudatum', '');
    expect(screen.queryByText(/Diese Angaben prüfen/)).toBeNull();
    await press('Speichern');
    expect(store.devices()).toHaveLength(1);
  });

  it('keeps the input after a failed save and stores it on "Erneut versuchen"', async () => {
    const store = newStore();
    store.queueFailure({ kind: 'throw', error: new WritesBlockedError() });
    await open(store, NEW_ROUTE);
    await type('Name', 'Heizung');
    await type('Notiz', 'Keller');

    await press('Speichern');

    expect(screen.getByRole('header', { name: 'Nicht gespeichert' })).toBeOnTheScreen();
    expect(valueOf('Notiz')).toBe('Keller');
    expect(store.devices()).toEqual([]);
    await press('Erneut versuchen');
    expect(store.devices()).toMatchObject([{ name: 'Heizung', note: 'Keller' }]);
  });

  it('after an uncertain save that landed, "Neu laden" goes back without a second device', async () => {
    const store = newStore();
    store.queueFailure({ kind: 'landThenFail', error: COMMIT_FAILED });
    const rendered = await open(store, NEW_ROUTE);
    await type('Name', 'Heizung');
    await press('Speichern');
    expect(button('Speichern')).toBeNull();

    await press('Neu laden');

    expect(rendered.getPathname()).toBe('/documents');
    expect(store.devices()).toHaveLength(1);
    expect(store.writeCalls()).toBe(1);
  });

  it('says on "Neu laden" that the home is deleted, and keeps the input (#763)', async () => {
    const store = newStore();
    store.queueFailure({ kind: 'throw', error: COMMIT_FAILED });
    const rendered = await open(store, NEW_ROUTE);
    const path = rendered.getPathname();
    await type('Name', 'Heizung');
    await press('Speichern');
    store.remove('property', HOUSE_ID);

    await press('Neu laden');

    expect(rendered.getPathname()).toBe(path);
    expect(screen.getByRole('header', { name: 'Zuhause gelöscht' })).toBeOnTheScreen();
    expect(button('Speichern')).toBeNull();
    expect(valueOf('Name')).toBe('Heizung');
  });

  it('says so when an uncertain save did not land, also after a failed read', async () => {
    const store = newStore();
    store.queueFailure({ kind: 'throw', error: COMMIT_FAILED });
    await open(store, NEW_ROUTE);
    await type('Name', 'Heizung');
    await press('Speichern');
    store.failReads('device', READ_FAILED);
    await press('Neu laden');
    expect(screen.getByRole('header', { name: 'Daten nicht geladen' })).toBeOnTheScreen();
    store.failReads('device', null);

    // Reads again, never saves.
    await press('Erneut versuchen');

    expect(store.writeCalls()).toBe(1);
    expect(
      screen.getByText(/^Heimro hat nachgesehen: Hier stehen Eingaben, die noch nicht/),
    ).toBeOnTheScreen();
    await press('Speichern');
    expect(store.devices()).toHaveLength(1);
  });

  it('explains that the home is gone and keeps the input', async () => {
    const store = newStore();
    const rendered = await open(store, NEW_ROUTE);
    store.remove('property', HOUSE_ID);
    await type('Name', 'Heizung');

    await press('Speichern');

    expect(screen.getByText(/Das Zuhause wurde inzwischen gelöscht/)).toBeOnTheScreen();
    expect(rendered.getPathname()).toBe('/documents/device/new');
    expect(valueOf('Name')).toBe('Heizung');
  });

  it('asks before unsaved input is dropped, and not for an untouched form', async () => {
    const store = newStore();
    const alert = spyOnAlert();
    const rendered = await open(store, NEW_ROUTE);
    await press('Raum: Kein Raum');
    await choose('Küche, Erdgeschoss');

    await goBack();
    expect(alert.last().title).toBe('Eingaben verwerfen?');
    await alert.press('Weiter bearbeiten');
    expect(rendered.getPathname()).toBe('/documents/device/new');

    await press('Raum: Küche, Erdgeschoss');
    await choose('Kein Raum');
    await goBack();
    expect(alert.shown()).toHaveLength(1);
    expect(rendered.getPathname()).toBe('/documents');
  });
});

describe('Gerät bearbeiten', () => {
  it('starts with the stored values and saves the change', async () => {
    const store = newStore({ devices: [HEATING] });
    const rendered = await open(store, EDIT_ROUTE);

    expect(
      ['Name', 'Hersteller', 'Modell', 'Seriennummer', 'Einbaudatum', 'Notiz'].map(valueOf),
    ).toEqual(['Heizung', 'Beispielwerk', 'B 200', 'SN-0001', '03.02.2020', 'Wartung im Herbst']);
    expect(button('Raum: Küche, Erdgeschoss')).toBeOnTheScreen();
    await type('Name', 'Therme');
    await type('Modell', '');
    await press('Eingebaut von: Muster GmbH, Muster Holding, Heizung');
    await choose('Kein Kontakt');
    await press('Speichern');

    expect(store.devices()).toEqual([{ ...HEATING, name: 'Therme', model: null, contactId: null }]);
    expect(rendered.getPathname()).toBe('/documents');
  });

  it('keeps the link to a contact in the trash while other values change, and says so', async () => {
    const store = newStore({ devices: [HEATING], contacts: [] });
    await open(store, EDIT_ROUTE);

    expect(button('Eingebaut von: Nicht verfügbar')).toBeOnTheScreen();
    expect(screen.getByText(/^Der bisherige Kontakt ist gelöscht/)).toBeOnTheScreen();
    await type('Name', 'Therme');
    await press('Speichern');

    expect(store.devices()).toEqual([{ ...HEATING, name: 'Therme' }]);
  });

  it.each([
    [1, /wechselt 1 Dokument dieses Geräts mit/],
    [2, /wechseln 2 Dokumente dieses Geräts mit/],
  ])('says before saving that %d document(s) move to the new room', async (count, text) => {
    const documents = Array.from({ length: count }, (_, index) =>
      syntheticDocument(`t${index}`, HOUSE_ID, { deviceId: DEVICE_ID }),
    );
    await open(newStore({ devices: [HEATING], documents }), EDIT_ROUTE);
    expect(screen.queryByText(text)).toBeNull();

    await press('Raum: Küche, Erdgeschoss');
    await choose('Bad, Obergeschoss');
    expect(screen.getByText(text)).toBeOnTheScreen();

    await press('Raum: Bad, Obergeschoss');
    await choose('Küche, Erdgeschoss');
    expect(screen.queryByText(text)).toBeNull();
  });

  it('says nothing about documents without any, and stays vague if they are unreadable', async () => {
    const store = newStore({ devices: [HEATING] });
    await open(store, EDIT_ROUTE);
    await press('Raum: Küche, Erdgeschoss');
    await choose('Kein Raum');
    expect(screen.queryByText(/beim Speichern/i)).toBeNull();

    store.failReads('document', READ_FAILED);
    await press('Raum: Kein Raum');
    await choose('Küche, Erdgeschoss');
    await press('Raum: Küche, Erdgeschoss');
    await choose('Kein Raum');

    expect(screen.getByText(/^Hat dieses Gerät Dokumente, wechseln sie/)).toBeOnTheScreen();
  });

  it('compares with the stored room, not the first one, once an uncertain save landed', async () => {
    const moves = /wechselt 1 Dokument dieses Geräts mit/;
    const store = newStore({
      devices: [HEATING],
      documents: [syntheticDocument('t1', HOUSE_ID, { deviceId: DEVICE_ID })],
    });
    store.queueFailure({ kind: 'landThenFail', error: COMMIT_FAILED });
    await open(store, EDIT_ROUTE);
    await press('Raum: Küche, Erdgeschoss');
    await choose('Bad, Obergeschoss');
    expect(screen.getByText(moves)).toBeOnTheScreen();
    await press('Speichern');
    // Another change, so "Neu laden" stays on the form.
    await type('Name', 'Therme');
    await press('Neu laden');

    // The document moved already.
    expect(store.devices()).toMatchObject([{ roomId: UPPER_BATH_ID }]);
    expect(screen.queryByText(moves)).toBeNull();

    // Saving now would move it back.
    await press('Raum: Bad, Obergeschoss');
    await choose('Küche, Erdgeschoss');
    expect(screen.getByText(moves)).toBeOnTheScreen();
  });

  it('explains a room and a contact deleted meanwhile, keeps the input and saves another', async () => {
    const store = newStore({ devices: [{ ...HEATING, contactId: null }] });
    await open(store, EDIT_ROUTE);
    await type('Name', 'Therme');
    await press('Raum: Küche, Erdgeschoss');
    await choose('Bad, Erdgeschoss');
    await press('Eingebaut von: Kein Kontakt');
    await choose('Zimmer Fliesen, Fliesen');
    store.remove('room', BATH_ID);
    store.remove('contact', TILER_ID);

    await press('Speichern');
    expect(screen.getByText(/^Diesen Raum gibt es nicht mehr/)).toBeOnTheScreen();
    expect(screen.getByText(/Diese Angaben prüfen: Raum\./)).toBeOnTheScreen();
    expect(valueOf('Name')).toBe('Therme');
    // Only what is there is offered.
    await press('Raum: Nicht verfügbar');
    expect(screen.queryByRole('radio', { name: 'Bad, Erdgeschoss' })).toBeNull();
    await choose('Bad, Obergeschoss');

    await press('Speichern');
    expect(screen.getByText(/^Diesen Kontakt gibt es nicht mehr/)).toBeOnTheScreen();
    await press('Eingebaut von: Nicht verfügbar');
    await choose('Kein Kontakt');

    await press('Speichern');
    expect(store.devices()).toMatchObject([
      { name: 'Therme', roomId: UPPER_BATH_ID, contactId: null },
    ]);
  });

  it('explains that the device is gone and saves the same input once it is restored', async () => {
    const store = newStore({ devices: [HEATING] });
    const rendered = await open(store, EDIT_ROUTE);
    store.remove('device', DEVICE_ID);
    await type('Name', 'Therme');

    await press('Speichern');
    expect(screen.getByText(/Dieses Gerät wurde inzwischen gelöscht/)).toBeOnTheScreen();
    expect(rendered.getPathname()).toBe('/documents/device/edit');
    expect(valueOf('Name')).toBe('Therme');

    store.restoreDevice(HEATING);
    await press('Speichern');
    expect(store.devices()).toEqual([{ ...HEATING, name: 'Therme' }]);
  });

  it('never calls a save that landed not saved, if the device is in the trash by then', async () => {
    const store = newStore({ devices: [HEATING] });
    store.queueFailure({ kind: 'landThenFail', error: COMMIT_FAILED });
    const rendered = await open(store, EDIT_ROUTE);
    await type('Name', 'Therme');
    await press('Speichern');
    store.remove('device', DEVICE_ID);

    await press('Neu laden');

    expect(screen.getByText(/^Der Eintrag ist gelöscht.*Papierkorb/)).toBeOnTheScreen();
    expect(screen.queryByText(/nichts? (gespeichert|geändert|übernommen)/i)).toBeNull();
    expect(button('Speichern')).toBeNull();
    expect(valueOf('Name')).toBe('Therme');

    store.restoreDevice({ ...HEATING, name: 'Therme' });
    await press('Neu laden');
    expect(rendered.getPathname()).toBe('/documents');
    expect(store.writeCalls()).toBe(1);
  });

  it('compares the deleted contact with the stored one, once an uncertain save landed', async () => {
    const gone = /^Der bisherige Kontakt ist gelöscht/;
    const plumber = 'Muster GmbH, Muster Holding, Heizung';
    /** Deletes the contact; the way to another screen and back reads the list again. */
    const deleteContact = async (id: string, name: string) => {
      store.remove('contact', id);
      await press(`Eingebaut von: ${name}`);
      await press('Neuer Kontakt');
      await goBack();
    };
    const store = newStore({ devices: [HEATING] });
    store.queueFailure({ kind: 'landThenFail', error: COMMIT_FAILED });
    await open(store, EDIT_ROUTE);
    await press(`Eingebaut von: ${plumber}`);
    await choose('Zimmer Fliesen, Fliesen');
    await press('Speichern');
    await type('Name', 'Therme');
    await press('Neu laden');
    await deleteContact(TILER_ID, 'Zimmer Fliesen, Fliesen');
    // The link that is stored by now stays.
    expect(screen.getByText(gone)).toBeOnTheScreen();

    await press('Eingebaut von: Nicht verfügbar');
    await choose(plumber);
    await deleteContact(CONTACT_ID, plumber);
    // The first contact is no longer linked, so saving refuses it.
    expect(button('Eingebaut von: Nicht verfügbar')).toBeOnTheScreen();
    expect(screen.queryByText(gone)).toBeNull();
    await press('Speichern');
    expect(screen.getByText(/^Diesen Kontakt gibt es nicht mehr/)).toBeOnTheScreen();
  });

  it('keeps rooms and contacts apart when one cannot be read, and reads it again', async () => {
    const store = newStore({ devices: [HEATING] });
    store.failReads('contact', READ_FAILED);
    await open(store, EDIT_ROUTE);
    // Nobody knows whether the contact is in the trash.
    expect(screen.queryByText(/^Der bisherige Kontakt ist gelöscht/)).toBeNull();
    expect(button('Raum: Küche, Erdgeschoss')).toBeOnTheScreen();
    await press('Eingebaut von: Nicht verfügbar');
    expect(screen.getByText(/^Beim Lesen der Daten/)).toBeOnTheScreen();

    store.failReads('contact', null);
    await press('Erneut versuchen');

    expect(button('Eingebaut von: Muster GmbH, Muster Holding, Heizung')).toBeOnTheScreen();
  });

  it('offers no retry where reading the list again cannot help', async () => {
    const store = newStore({ devices: [HEATING] });
    store.failReads(
      'floor',
      new DatabaseError({
        code: 'write-failed',
        step: 'statement',
        reason: 'storage-full',
        entity: 'floor',
      }),
    );
    await open(store, EDIT_ROUTE);
    await press('Raum: Nicht verfügbar');

    expect(screen.getByText(/kein Speicher mehr frei/)).toBeOnTheScreen();
    expect(button('Erneut versuchen')).toBeNull();
  });

  it('says that there is no such device and leads back to the list', async () => {
    const rendered = await open(newStore(), EDIT_ROUTE);

    expect(screen.getByRole('header', { name: 'Gerät nicht gefunden' })).toBeOnTheScreen();
    await press('Zurück zur Liste');

    expect(rendered.getPathname()).toBe('/documents');
  });
});

// What counts is what is stored, not what the form started with.
describe('leaving after an uncertain save, with every value back at the start (#600)', () => {
  const EDIT = '/documents/device/edit';
  const NOT_SAVED = /^Heimro hat nachgesehen: Hier stehen Eingaben, die noch nicht/;
  const MAYBE_SAVED = /^Vielleicht sind die Eingaben schon gespeichert/;
  /** Saves another name, which fails with `error`, and types the first one again. */
  const saveAndTakeBack = async (
    store: FakeDeviceStore,
    kind: 'landThenFail' | 'throw',
    error = COMMIT_FAILED,
  ) => {
    store.queueFailure({ kind, error });
    const rendered = await open(store, EDIT_ROUTE);
    await type('Name', 'Neu');
    await press('Speichern');
    await type('Name', HEATING.name);
    return rendered;
  };

  it.each([
    ['a landed commit', 'landThenFail', COMMIT_FAILED],
    ['a lost commit', 'throw', COMMIT_FAILED],
    // It can follow a commit that lands later; the form has no "Neu laden" then.
    ['a failed rollback', 'throw', ROLLBACK_FAILED],
  ] as const)('asks while the outcome is open (%s)', async (_name, kind, error) => {
    const alert = spyOnAlert();
    const rendered = await saveAndTakeBack(newStore({ devices: [HEATING] }), kind, error);

    await goBack();

    expect(alert.last().title).toBe('Eingaben verwerfen?');
    expect(alert.last().message).toMatch(MAYBE_SAVED);
    expect(rendered.getPathname()).toBe(EDIT);
    await alert.press('Verwerfen');
    expect(rendered.getPathname()).toBe('/documents');
  });

  it('asks once "Neu laden" found the other name stored, and not for that name', async () => {
    const alert = spyOnAlert();
    const store = newStore({ devices: [HEATING] });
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
    expect(store.devices()).toEqual([{ ...HEATING, name: 'Neu' }]);
  });

  it('never says that nothing is stored after a save that landed, if more was typed (#750)', async () => {
    const claims =
      /^Nicht gespeichert|Daten sind unverändert|Die Eingaben sind noch nicht|nichts? geändert/;
    const alert = spyOnAlert();
    const store = newStore();
    store.queueFailure({ kind: 'landThenFail', error: COMMIT_FAILED });
    await open(store, NEW_ROUTE);
    await type('Name', 'Heizung');
    await press('Speichern');
    await type('Notiz', 'Neu');

    store.failReads('device', READ_FAILED);
    await press('Neu laden');
    expect(screen.getByText(/^Beim Lesen der Daten/)).toBeOnTheScreen();
    expect(screen.queryByText(claims)).toBeNull();

    store.failReads('device', null);
    await press('Erneut versuchen');
    expect(store.devices()).toMatchObject([{ name: 'Heizung', note: null }]);
    expect(screen.getByText(NOT_SAVED)).toBeOnTheScreen();
    expect(screen.queryByText(claims)).toBeNull();
    await goBack();
    expect(alert.last().message).not.toMatch(claims);
  });

  it('asks for an emptied form whose new device landed, and not if it did not', async () => {
    const alert = spyOnAlert();
    const store = newStore();
    const rendered = await open(store, NEW_ROUTE);
    const saveAndEmpty = async (kind: 'landThenFail' | 'throw') => {
      store.queueFailure({ kind, error: COMMIT_FAILED });
      await type('Name', 'Heizung');
      await press('Speichern');
      await type('Name', '');
      await press('Neu laden');
      expect(screen.getByText(NOT_SAVED)).toBeOnTheScreen();
      await goBack();
    };

    await saveAndEmpty('landThenFail');
    expect(store.devices()).toHaveLength(1);
    expect(alert.shown()).toHaveLength(1);
    await alert.press('Verwerfen');
    expect(rendered.getPathname()).toBe('/documents');

    await act(() => router.push(NEW_ROUTE as '/documents'));
    await saveAndEmpty('throw');
    expect(alert.shown()).toHaveLength(1);
    expect(rendered.getPathname()).toBe('/documents');
  });

  it('asks if what is stored could not be read after "Neu laden"', async () => {
    const alert = spyOnAlert();
    const store = newStore({ devices: [HEATING] });
    const rendered = await saveAndTakeBack(store, 'landThenFail');
    // "Neu laden" itself still reads; the read right after it fails.
    const { device } = store.access.repositories;
    const { findById } = device;
    jest.spyOn(device, 'findById').mockImplementationOnce((id) => {
      const found = findById(id);
      store.failReads('device', READ_FAILED);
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
    const store = newStore({ devices: [HEATING] });
    const rendered = await saveAndTakeBack(store, 'throw');

    // The first name is what is stored, so there is nothing left to save.
    await press('Neu laden');

    expect(alert.shown()).toEqual([]);
    expect(rendered.getPathname()).toBe('/documents');
    expect(store.devices()).toEqual([HEATING]);
  });
});

describe('the devices of the Documents tab', () => {
  it('lead to the form of a new device, show what was saved, and open a page', async () => {
    const store = newStore({ devices: [HEATING] });
    const rendered = await open(store, '/documents');
    await fireEvent.press(screen.getByRole('tab', { name: 'Geräte' }));

    await press('Gerät anlegen');
    expect(rendered.getPathname()).toBe('/documents/device/new');
    expect(rendered.getSearchParams()).toEqual({ propertyId: HOUSE_ID });
    await type('Name', 'Waschmaschine');
    await press('Speichern');
    expect(await screen.findByLabelText('Waschmaschine, Keinem Raum zugeordnet')).toBeOnTheScreen();

    await press('Heizung, Küche');
    expect(rendered.getPathname()).toBe(`/documents/device/${DEVICE_ID}`);
  });
});
