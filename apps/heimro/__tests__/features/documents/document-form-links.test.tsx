// Contact, room, device and the quick warranty choices in "Dokument bearbeiten" (#475) with the real
// forms and routes in Expo Router's test navigator, over in-memory repositories. Synthetic data only.
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { DatabaseError, type Device, type Document } from '@nordbrise/home-core';
import { router, Stack } from 'expo-router';
import { act, fireEvent, renderRouter, screen } from 'expo-router/testing-library';
import { AccessibilityInfo } from 'react-native';

import CreateContactRoute from '../../../app/(tabs)/(home,documents)/documents/contact/new';
import CreateDeviceRoute from '../../../app/(tabs)/(home,documents)/documents/device/new';
import EditDocumentRoute from '../../../app/(tabs)/(home,documents)/documents/document/edit';
import { colors } from '../../../features/ui/theme';
import { DataAccessProvider } from '../../../services/data-access/data-access-context';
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

const HOUSE_ID = '01900000-0000-7000-8000-0000000000a1';
const FLOOR_ID = '01900000-0000-7000-8000-0000000000b1';
const HEATING_ID = '01900000-0000-7000-8000-0000000000c1';
const TILER_ID = '01900000-0000-7000-8000-0000000000c2';
const BOILER_ID = '01900000-0000-7000-8000-0000000000d1';
const METER_ID = '01900000-0000-7000-8000-0000000000d2';
const BOILER_ROOM_ID = '01900000-0000-7000-8000-0000000000e1';
const KITCHEN_ID = '01900000-0000-7000-8000-0000000000e2';
const DOCUMENT_ID = '01900000-0000-7000-8000-0000000000f1';
const EDIT = '/documents/document/edit';
const READ_FAILED = new DatabaseError({ code: 'read-failed', entity: 'device' });
const COMMIT_FAILED = new DatabaseError({
  code: 'write-failed',
  step: 'commit',
  reason: 'error',
  entity: null,
});

const PLAIN = syntheticDocument(DOCUMENT_ID, HOUSE_ID, {
  title: 'Rechnung Therme',
  vendor: 'Getippt',
  date: '2024-02-29',
});
const LINKED: Document = {
  ...PLAIN,
  vendor: 'Alte Firma',
  contactId: HEATING_ID,
  roomId: BOILER_ROOM_ID,
  deviceId: BOILER_ID,
};
const BOILER = syntheticDevice(BOILER_ID, HOUSE_ID, 'Therme', BOILER_ROOM_ID);

function newStore(
  document: Document = PLAIN,
  devices: readonly Device[] = [BOILER, syntheticDevice(METER_ID, HOUSE_ID, 'Zähler', null)],
): FakeDocumentStore {
  return fakeDocumentStore({
    properties: [syntheticProperty(HOUSE_ID, 'Haus')],
    floors: [syntheticFloor(FLOOR_ID, HOUSE_ID, 'Keller', 0)],
    rooms: [
      syntheticRoom(BOILER_ROOM_ID, 'Heizraum', FLOOR_ID),
      syntheticRoom(KITCHEN_ID, 'Küche', FLOOR_ID),
    ],
    contacts: [
      // Renamed since LINKED was linked, whose vendor still has the old name.
      syntheticContact(HEATING_ID, 'Erika Beispiel', { company: 'Muster GmbH', trade: 'heating' }),
      syntheticContact(TILER_ID, 'Ali Fliesen', { trade: 'tiling' }),
    ],
    devices,
    documents: [document],
  });
}

/** Opens the form on top of an empty list. */
async function open(store: FakeDocumentStore) {
  const Layout = () => (
    <DataAccessProvider value={store.access}>
      <Stack />
    </DataAccessProvider>
  );
  const rendered = await renderRouter(
    {
      _layout: Layout,
      index: () => null,
      'documents/index': () => null,
      'documents/contact/new': CreateContactRoute,
      'documents/device/new': CreateDeviceRoute,
      'documents/document/edit': EditDocumentRoute,
    },
    { initialUrl: '/documents' },
  );
  await act(() => router.push(`${EDIT}?documentId=${DOCUMENT_ID}` as '/documents'));
  return rendered;
}

const press = (name: string | RegExp) => fireEvent.press(screen.getByRole('button', { name }));
const button = (name: string) => screen.queryByRole('button', { name });
const type = (label: string, text: string) =>
  fireEvent.changeText(screen.getByLabelText(label), text);
const valueOf = (label: string): unknown => screen.getByLabelText(label).props.value;
const choose = (name: string) => fireEvent.press(screen.getByRole('radio', { name }));
const goBack = () => act(() => router.back());

const VENDOR = 'Händler oder Handwerker';
const HEATING_NAME = 'Erika Beispiel, Muster GmbH, Heizung';
const IN_TRASH = /^Der bisherige Eintrag ist gelöscht/;
const OTHER_ROOM = /^Das Gerät steht in einem anderen Raum/;

afterEach(() => {
  jest.restoreAllMocks();
});

describe('the contact of a document', () => {
  it('is assigned with two taps', async () => {
    const store = newStore();
    await open(store);
    let taps = 0;
    const tap = async (element: Parameters<typeof fireEvent.press>[0]) => {
      taps += 1;
      await fireEvent.press(element);
    };

    await tap(screen.getByRole('button', { name: 'Kontakt: Kein Kontakt' }));
    await tap(screen.getByRole('radio', { name: HEATING_NAME }));

    expect(taps).toBeLessThanOrEqual(2);
    expect(button(`Kontakt: ${HEATING_NAME}`)).toBeOnTheScreen();
    // The name it brings, before saving; no text to type while it is linked.
    expect(screen.getByText('Muster GmbH')).toBeOnTheScreen();
    expect(screen.queryByLabelText(VENDOR)).toBeNull();

    await press('Speichern');
    expect(store.documents()).toEqual([{ ...PLAIN, contactId: HEATING_ID, vendor: 'Muster GmbH' }]);
  });

  it('leaves its name as a text that can be changed when the link is removed', async () => {
    const store = newStore(LINKED);
    await open(store);

    await press(`Kontakt: ${HEATING_NAME}`);
    await choose('Kein Kontakt');
    expect(valueOf(VENDOR)).toBe('Alte Firma');
    await type(VENDOR, 'Alte Firma & Co.');
    await press('Speichern');

    expect(store.documents()).toEqual([{ ...LINKED, contactId: null, vendor: 'Alte Firma & Co.' }]);
  });

  it('leaves the name also for a contact in the trash, and unchanged', async () => {
    const store = newStore(LINKED);
    store.linked.remove('contact', HEATING_ID);
    await open(store);
    expect(screen.getByText(IN_TRASH)).toBeOnTheScreen();

    await press('Kontakt: Nicht verfügbar');
    await choose('Kein Kontakt');
    await press('Speichern');

    expect(store.documents()).toEqual([{ ...LINKED, contactId: null }]);
  });

  it('is as before when it is chosen again, so nothing is asked on the way back', async () => {
    const alert = spyOnAlert();
    const store = newStore(LINKED);
    const rendered = await open(store);

    await press(`Kontakt: ${HEATING_NAME}`);
    await choose('Kein Kontakt');
    await type(VENDOR, 'Anders');
    await press('Kontakt: Kein Kontakt');
    await choose(HEATING_NAME);
    expect(screen.getByText('Alte Firma')).toBeOnTheScreen();
    await goBack();

    expect(alert.shown()).toEqual([]);
    expect(rendered.getPathname()).toBe('/documents');
  });

  it('can be made with "Neuer Kontakt" and every input stays', async () => {
    const store = newStore();
    const rendered = await open(store);
    await type('Titel', 'Neu');
    await type('Betrag in Euro', '1,5');
    await press('Kontakt: Kein Kontakt');

    await press('Neuer Kontakt');
    expect(rendered.getPathname()).toBe('/documents/contact/new');
    await type('Name', 'Mia Beispiel');
    await choose('Elektro');
    await press('Speichern');

    expect(rendered.getPathname()).toBe(EDIT);
    expect(button('Kontakt: Mia Beispiel, Elektro')).toBeOnTheScreen();
    expect([valueOf('Titel'), valueOf('Betrag in Euro')]).toEqual(['Neu', '1,5']);
    await press('Speichern');
    const created = store.linked.contacts().find(({ name }) => name === 'Mia Beispiel');
    expect(store.documents()).toEqual([
      {
        ...PLAIN,
        title: 'Neu',
        amountCents: 150,
        contactId: created?.id,
        vendor: 'Mia Beispiel',
      },
    ]);
  });

  it('says that it was deleted meanwhile, writes nothing and keeps the input', async () => {
    const store = newStore();
    await open(store);
    await type('Titel', 'Neu');
    await press('Kontakt: Kein Kontakt');
    await choose(HEATING_NAME);
    store.linked.remove('contact', HEATING_ID);

    await press('Speichern');

    expect(screen.getByText(/^Diesen Kontakt gibt es nicht mehr/)).toBeOnTheScreen();
    expect(screen.getByText('Nicht gespeichert. Diese Angaben prüfen: Kontakt.')).toBeOnTheScreen();
    expect(store.documents()).toEqual([PLAIN]);
    await press('Kontakt: Nicht verfügbar');
    // No longer offered.
    expect(screen.queryByRole('radio', { name: HEATING_NAME })).toBeNull();
    await choose('Kein Kontakt');
    await press('Speichern');
    expect(store.documents()).toEqual([{ ...PLAIN, title: 'Neu', vendor: 'Muster GmbH' }]);
  });
});

// Which company name is stored for the contact chosen again depends on whether the save landed:
// `home-core` keeps the name of a link that stays and takes today's for a new one.
describe('the company name after an uncertain save (#594)', () => {
  const TILER_NAME = 'Ali Fliesen, Fliesen';
  const NOT_SAVED = /^Heimro hat nachgesehen: Hier stehen Eingaben, die noch nicht/;
  const chooseContact = async (from: string, to: string) => {
    await press(`Kontakt: ${from}`);
    await choose(to);
  };

  it.each([TILER_NAME, 'Kein Kontakt'])(
    'is the one of today for the first contact, once "%s" was stored',
    async (other) => {
      const store = newStore(LINKED);
      store.queueFailure({ kind: 'landThenFail', error: COMMIT_FAILED });
      await open(store);
      await chooseContact(HEATING_NAME, other);
      await press('Speichern');

      await chooseContact(other, HEATING_NAME);
      expect(screen.getByText('Muster GmbH')).toBeOnTheScreen();
      expect(screen.queryByText('Alte Firma')).toBeNull();
      await press('Neu laden');
      expect(screen.getByText(NOT_SAVED)).toBeOnTheScreen();
      expect(screen.getByText('Muster GmbH')).toBeOnTheScreen();
      await press('Speichern');

      expect(store.documents()).toEqual([{ ...LINKED, vendor: 'Muster GmbH' }]);
    },
  );

  it('is the stored one for the first contact, if the save did not land', async () => {
    const store = newStore(LINKED);
    store.queueFailure({ kind: 'throw', error: COMMIT_FAILED });
    await open(store);
    await type('Titel', 'Neu');
    await chooseContact(HEATING_NAME, TILER_NAME);
    await press('Speichern');

    await chooseContact(TILER_NAME, HEATING_NAME);
    expect(screen.getByText('Alte Firma')).toBeOnTheScreen();
    await press('Neu laden');
    expect(screen.getByText('Alte Firma')).toBeOnTheScreen();
    await press('Speichern');

    expect(store.documents()).toEqual([{ ...LINKED, title: 'Neu' }]);
  });

  it('is put right by "Neu laden", if nothing could be read when it was chosen', async () => {
    const store = newStore(LINKED);
    store.queueFailure({ kind: 'landThenFail', error: COMMIT_FAILED });
    await open(store);
    await chooseContact(HEATING_NAME, TILER_NAME);
    // The save itself reads the document first, so the reads fail from its end on.
    const { change } = store.access.repositories.document;
    jest.spyOn(store.access.repositories.document, 'change').mockImplementation((id, given) => {
      store.failReads(READ_FAILED);
      return change(id, given);
    });
    await press('Speichern');
    await chooseContact(TILER_NAME, HEATING_NAME);
    await press('Neu laden');
    expect(screen.getByRole('header', { name: 'Daten nicht geladen' })).toBeOnTheScreen();
    jest.restoreAllMocks();
    store.failReads(null);

    await press('Erneut versuchen');

    expect(screen.getByText(NOT_SAVED)).toBeOnTheScreen();
    expect(screen.getByText('Muster GmbH')).toBeOnTheScreen();
    await press('Speichern');
    expect(store.documents()).toEqual([{ ...LINKED, vendor: 'Muster GmbH' }]);
  });

  it('stays as typed without a contact', async () => {
    const store = newStore(LINKED);
    store.queueFailure({ kind: 'throw', error: COMMIT_FAILED });
    await open(store);
    await chooseContact(HEATING_NAME, 'Kein Kontakt');
    await type(VENDOR, 'Getippt');
    await press('Speichern');
    await press('Neu laden');

    expect(valueOf(VENDOR)).toBe('Getippt');
    await press('Speichern');
    expect(store.documents()).toEqual([{ ...LINKED, contactId: null, vendor: 'Getippt' }]);
  });
});

describe('the room and the device of a document', () => {
  it('refuses "Kein Gerät" alone while the room is in the trash, and says the way out', async () => {
    const store = newStore(LINKED);
    // As the cascade does: the device goes to the trash with its room.
    store.linked.remove('room', BOILER_ROOM_ID);
    store.linked.remove('device', BOILER_ID);
    const rendered = await open(store);
    await type('Titel', 'Neu');
    await press('Gerät: Nicht verfügbar');
    await choose('Kein Gerät');

    await press('Speichern');

    // Next to the field, with what to choose instead.
    expect(screen.getByText(/^Diesen Raum gibt es nicht mehr.*„Kein Raum“/)).toBeOnTheScreen();
    expect(screen.getByText('Nicht gespeichert. Diese Angaben prüfen: Raum.')).toBeOnTheScreen();
    expect(store.documents()).toEqual([LINKED]);
    expect(rendered.getPathname()).toBe(EDIT);
    expect(valueOf('Titel')).toBe('Neu');
    expect(button('Gerät: Kein Gerät')).toBeOnTheScreen();
    expect(button('Raum: Nicht verfügbar')).toBeOnTheScreen();

    await press('Raum: Nicht verfügbar');
    await choose('Kein Raum');
    await press('Speichern');
    expect(store.documents()).toEqual([{ ...LINKED, title: 'Neu', roomId: null, deviceId: null }]);
  });

  it('stores a room alone', async () => {
    const store = newStore();
    await open(store);

    await press('Raum: Kein Raum');
    await choose('Küche, Keller');
    await press('Speichern');

    expect(store.documents()).toEqual([{ ...PLAIN, roomId: KITCHEN_ID }]);
  });

  it('takes the room of the chosen device, also none, and shows it', async () => {
    const store = newStore({ ...PLAIN, roomId: KITCHEN_ID });
    await open(store);

    await press('Gerät: Kein Gerät');
    await choose('Therme, Heizraum');
    expect(button('Raum: Heizraum, Keller')).toBeOnTheScreen();
    expect(screen.getByText(/^Vom Gerät übernommen/)).toBeOnTheScreen();
    await press('Gerät: Therme, Heizraum');
    await choose('Zähler');
    expect(button('Raum: Kein Raum')).toBeOnTheScreen();
    await press('Gerät: Zähler');
    await choose('Therme, Heizraum');
    await press('Speichern');

    expect(store.documents()).toEqual([{ ...PLAIN, roomId: BOILER_ROOM_ID, deviceId: BOILER_ID }]);
  });

  it('does not store a room that is not the one of the device, and says how to fix it', async () => {
    const store = newStore(LINKED);
    await open(store);

    await press('Raum: Heizraum, Keller');
    await choose('Küche, Keller');
    // At once, next to the field.
    expect(screen.getByText(OTHER_ROOM)).toBeOnTheScreen();
    await press('Speichern');
    expect(screen.getByText('Nicht gespeichert. Diese Angaben prüfen: Raum.')).toBeOnTheScreen();
    expect(store.documents()).toEqual([LINKED]);

    // The device again: its room.
    await press('Gerät: Therme, Heizraum');
    await choose('Therme, Heizraum');
    expect(screen.queryByText(OTHER_ROOM)).toBeNull();
    expect(screen.queryByText(/Diese Angaben prüfen/)).toBeNull();
    expect(button('Raum: Heizraum, Keller')).toBeOnTheScreen();

    // Or no device: the room stays.
    await press('Raum: Heizraum, Keller');
    await choose('Küche, Keller');
    await press('Speichern');
    await press('Gerät: Therme, Heizraum');
    await choose('Kein Gerät');
    expect(screen.queryByText(/Diese Angaben prüfen/)).toBeNull();
    await press('Speichern');
    expect(store.documents()).toEqual([{ ...LINKED, roomId: KITCHEN_ID, deviceId: null }]);
  });

  it('refuses the pair also while the devices cannot be read', async () => {
    const store = newStore(LINKED);
    store.linked.failReads('device', READ_FAILED);
    await open(store);

    await press('Raum: Heizraum, Keller');
    await choose('Küche, Keller');
    await press('Speichern');

    expect(screen.getByText(OTHER_ROOM)).toBeOnTheScreen();
    expect(store.documents()).toEqual([LINKED]);
    await press('Gerät: Nicht verfügbar');
    store.linked.failReads('device', null);
    await press('Erneut versuchen');
    expect(screen.getByRole('radio', { name: 'Therme, Heizraum' })).toBeOnTheScreen();
  });

  it('keeps all three links in the trash while another value changes', async () => {
    const store = newStore(LINKED);
    store.linked.remove('contact', HEATING_ID);
    store.linked.remove('room', BOILER_ROOM_ID);
    store.linked.remove('device', BOILER_ID);
    await open(store);

    expect(screen.getAllByText(IN_TRASH)).toHaveLength(3);
    await type('Titel', 'Neu');
    await press('Speichern');

    expect(store.documents()).toEqual([{ ...LINKED, title: 'Neu' }]);
  });

  it('changes a document whose device stands in another room, and says so', async () => {
    // As after a restore: the device moved while the document was in the trash.
    const stored = { ...LINKED, roomId: KITCHEN_ID };
    const store = newStore(stored);
    await open(store);

    expect(screen.getByText(OTHER_ROOM)).toBeOnTheScreen();
    await type('Titel', 'Neu');
    await press('Speichern');

    expect(store.documents()).toEqual([{ ...stored, title: 'Neu' }]);
  });

  it('says that a device in the trash cannot go with another room', async () => {
    const store = newStore(LINKED);
    store.linked.remove('device', BOILER_ID);
    await open(store);

    await press('Raum: Heizraum, Keller');
    await choose('Küche, Keller');
    await press('Speichern');

    expect(screen.getByText(/^Dieses Gerät gibt es nicht mehr/)).toBeOnTheScreen();
    expect(store.documents()).toEqual([LINKED]);
  });

  it('can be made with "Neues Gerät", with its room, and every input stays', async () => {
    const store = newStore(PLAIN, []);
    const rendered = await open(store);
    await type('Titel', 'Neu');
    await press('Gerät: Kein Gerät');
    expect(screen.getByText(/^Noch keine Geräte\./)).toBeOnTheScreen();

    await press('Neues Gerät');
    expect(rendered.getPathname()).toBe('/documents/device/new');
    await type('Name', 'Herd');
    await press('Raum: Kein Raum');
    await choose('Küche, Keller');
    // A new contact for the device goes to the device, not to the document below.
    await press('Eingebaut von: Kein Kontakt');
    await press('Neuer Kontakt');
    await type('Name', 'Mia Beispiel');
    await choose('Elektro');
    await press('Speichern');
    expect(button('Eingebaut von: Mia Beispiel, Elektro')).toBeOnTheScreen();
    await press('Speichern');

    expect(rendered.getPathname()).toBe(EDIT);
    expect(valueOf('Titel')).toBe('Neu');
    expect(button('Kontakt: Kein Kontakt')).toBeOnTheScreen();
    expect(button('Gerät: Herd, Küche')).toBeOnTheScreen();
    expect(button('Raum: Küche, Keller')).toBeOnTheScreen();
    await press('Speichern');
    const [created] = store.linked.devices();
    expect(store.documents()).toEqual([
      { ...PLAIN, title: 'Neu', roomId: KITCHEN_ID, deviceId: created?.id },
    ]);
  });

  it('stays as it is when "Neues Gerät" is left without saving', async () => {
    const store = newStore(LINKED);
    const rendered = await open(store);
    await type('Titel', 'Neu');
    await press('Gerät: Therme, Heizraum');
    await press('Neues Gerät');

    await goBack();

    expect(rendered.getPathname()).toBe(EDIT);
    expect(valueOf('Titel')).toBe('Neu');
    expect(button('Gerät: Therme, Heizraum')).toBeOnTheScreen();
  });
});

// What counts is what is stored, not what the form started with.
describe('the hints at the links once an uncertain save landed (#750)', () => {
  const TILER_NAME = 'Ali Fliesen, Fliesen';
  /** Saves, which lands but fails, and stays on the form, as the title differs by then. */
  const saveUnconfirmed = async (store: FakeDocumentStore) => {
    store.queueFailure({ kind: 'landThenFail', error: COMMIT_FAILED });
    await press('Speichern');
    await type('Titel', 'Neu');
    await press('Neu laden');
  };
  /** To another screen and back, which reads the lists again. */
  const leaveAndReturn = async (contact: string) => {
    await press(`Kontakt: ${contact}`);
    await press('Neuer Kontakt');
    await goBack();
  };

  it('say of the stored contact alone that its link stays', async () => {
    const store = newStore(LINKED);
    await open(store);
    await press(`Kontakt: ${HEATING_NAME}`);
    await choose(TILER_NAME);
    await saveUnconfirmed(store);
    store.linked.remove('contact', TILER_ID);
    await leaveAndReturn(TILER_NAME);
    expect(screen.getByText(IN_TRASH)).toBeOnTheScreen();

    await press('Kontakt: Nicht verfügbar');
    await choose(HEATING_NAME);
    store.linked.remove('contact', HEATING_ID);
    await leaveAndReturn(HEATING_NAME);
    expect(button('Kontakt: Nicht verfügbar')).toBeOnTheScreen();
    expect(screen.queryByText(IN_TRASH)).toBeNull();
    await press('Speichern');
    expect(screen.getByText(/^Diesen Kontakt gibt es nicht mehr/)).toBeOnTheScreen();
  });

  it('do not refuse the stored device and room after the device moved', async () => {
    const store = newStore();
    await open(store);
    await press('Gerät: Kein Gerät');
    await choose('Therme, Heizraum');
    await saveUnconfirmed(store);
    store.linked.remove('device', BOILER_ID);
    store.linked.restoreDevice({ ...BOILER, roomId: KITCHEN_ID });
    await leaveAndReturn('Kein Kontakt');

    expect(screen.getByText(OTHER_ROOM)).not.toHaveStyle({ color: colors.textDanger });
    await press('Speichern');
    expect(store.documents()).toEqual([
      { ...PLAIN, title: 'Neu', roomId: BOILER_ROOM_ID, deviceId: BOILER_ID },
    ]);
  });

  it('refuse the first device and room, which do not match, once others are stored', async () => {
    const store = newStore({ ...LINKED, roomId: KITCHEN_ID });
    await open(store);
    expect(screen.getByText(OTHER_ROOM)).not.toHaveStyle({ color: colors.textDanger });
    await press('Gerät: Therme, Heizraum');
    await choose('Kein Gerät');
    await saveUnconfirmed(store);

    await press('Gerät: Kein Gerät');
    await choose('Therme, Heizraum');
    await press('Raum: Heizraum, Keller');
    await choose('Küche, Keller');

    expect(screen.getByText(OTHER_ROOM)).toHaveStyle({ color: colors.textDanger });
    await press('Speichern');
    expect(screen.getByText('Nicht gespeichert. Diese Angaben prüfen: Raum.')).toBeOnTheScreen();
  });
});

describe('the quick choices for the end of the warranty', () => {
  it('count from the date of the document, and the day stays open to change', async () => {
    const store = newStore();
    await open(store);
    expect(screen.queryByRole('radio', { name: '2 Jahre', checked: true })).toBeNull();

    // 29 February becomes the 28th.
    await choose('2 Jahre');
    expect(valueOf('Garantie bis')).toBe('28.02.2026');
    expect(screen.getByRole('radio', { name: '2 Jahre', checked: true })).toBeOnTheScreen();
    await type('Datum', '1.5.2024');
    expect(screen.queryByRole('radio', { name: '2 Jahre', checked: true })).toBeNull();
    await choose('5 Jahre');
    expect(valueOf('Garantie bis')).toBe('01.05.2029');
    await type('Garantie bis', '2.5.2029');
    expect(screen.queryByRole('radio', { name: '5 Jahre', checked: true })).toBeNull();
    await press('Speichern');

    expect(store.documents()).toEqual([
      { ...PLAIN, date: '2024-05-01', warrantyUntil: '2029-05-02' },
    ]);
  });

  it('say that the date is missing or no day, and fill in nothing', async () => {
    const announce = jest
      .spyOn(AccessibilityInfo, 'announceForAccessibility')
      .mockImplementation(() => {});
    const missing =
      'Das Datum des Dokuments fehlt. Es oben eingeben und die Dauer dann erneut wählen.';
    await open(newStore({ ...PLAIN, date: null }));

    await choose('3 Jahre');
    expect(screen.getByText(missing)).toBeOnTheScreen();
    expect(screen.getByRole('radio', { name: '3 Jahre' }).props.accessibilityHint).toBe(missing);
    expect(announce).toHaveBeenLastCalledWith(missing);
    expect(valueOf('Garantie bis')).toBe('');

    await type('Datum', '31.2.2024');
    expect(screen.queryByText(missing)).toBeNull();
    await choose('3 Jahre');
    expect(screen.getByText(/^Das Datum des Dokuments stimmt noch nicht/)).toBeOnTheScreen();
    expect(valueOf('Garantie bis')).toBe('');

    await type('Datum', '28.2.2024');
    await choose('3 Jahre');
    expect(valueOf('Garantie bis')).toBe('28.02.2027');
    expect(screen.queryByText(/^Das Datum des Dokuments/)).toBeNull();
  });
});
