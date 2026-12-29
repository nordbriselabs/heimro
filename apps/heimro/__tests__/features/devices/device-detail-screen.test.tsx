// The page of a device (#474) with the real lists, form and routes in Expo Router's test navigator,
// over in-memory repositories. Synthetic data only.
import { describe, expect, it } from '@jest/globals';
import { DatabaseError, type Device } from '@nordbrise/home-core';
import { router, Stack } from 'expo-router';
import { act, fireEvent, renderRouter, screen } from 'expo-router/testing-library';

import DocumentsTab from '../../../app/(tabs)/(documents)/documents/index';
import ContactDetailRoute from '../../../app/(tabs)/(home,documents)/documents/contact/[contactId]';
import DeviceDetailRoute from '../../../app/(tabs)/(home,documents)/documents/device/[deviceId]';
import EditDeviceRoute from '../../../app/(tabs)/(home,documents)/documents/device/edit';
import { DataAccessProvider } from '../../../services/data-access/data-access-context';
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
const CONTACT_ID = '01900000-0000-7000-8000-0000000000c1';
const DEVICE_ID = '01900000-0000-7000-8000-0000000000d1';
const KITCHEN_ID = '01900000-0000-7000-8000-0000000000e1';
const BATH_ID = '01900000-0000-7000-8000-0000000000e2';
const UPPER_BATH_ID = '01900000-0000-7000-8000-0000000000e3';
const DETAIL_ROUTE = `/documents/device/${DEVICE_ID}`;
const READ_FAILED = new DatabaseError({ code: 'read-failed', entity: 'device' });

const HEATING: Device = {
  ...syntheticDevice(DEVICE_ID, HOUSE_ID, 'Heizung', KITCHEN_ID),
  manufacturer: 'Beispielwerk',
  model: 'B 200',
  serialNumber: 'SN-0001',
  installedAt: '2020-02-03',
  contactId: CONTACT_ID,
  note: 'Wartung im Herbst',
};

function newStore(
  device: Partial<Device> = {},
  data: Partial<FakeDeviceStoreData> = {},
): FakeDeviceStore {
  return fakeDeviceStore({
    properties: [syntheticProperty(HOUSE_ID, 'Haus')],
    floors: [
      syntheticFloor(GROUND_ID, HOUSE_ID, 'Erdgeschoss', 0),
      syntheticFloor(UPPER_ID, HOUSE_ID, 'Obergeschoss', 1),
    ],
    rooms: [
      syntheticRoom(KITCHEN_ID, 'Küche', GROUND_ID),
      syntheticRoom(BATH_ID, 'Bad', GROUND_ID),
      syntheticRoom(UPPER_BATH_ID, 'Bad', UPPER_ID),
    ],
    contacts: [
      syntheticContact(CONTACT_ID, 'Muster GmbH', { company: 'Muster Holding', trade: 'heating' }),
    ],
    devices: [{ ...HEATING, ...device }],
    ...data,
  });
}

/** Opens the list and then `route` on top of it. */
async function open(store: FakeDeviceStore, route = DETAIL_ROUTE) {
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
      'documents/device/[deviceId]': DeviceDetailRoute,
      'documents/device/edit': EditDeviceRoute,
    },
    { initialUrl: '/documents' },
  );
  await act(() => router.push(route as '/documents'));
  return rendered;
}

const press = (name: string | RegExp) => fireEvent.press(screen.getByRole('button', { name }));

describe('the page of a device', () => {
  it('shows every detail with its room and contact, to be selected for copying', async () => {
    await open(newStore());

    expect(screen.getByRole('header', { name: 'Heizung' })).toBeOnTheScreen();
    for (const [label, value] of [
      ['Hersteller', 'Beispielwerk'],
      ['Modell', 'B 200'],
      ['Seriennummer', 'SN-0001'],
      ['Einbaudatum', '03.02.2020'],
      ['Raum', 'Küche'],
      ['Eingebaut von', 'Muster GmbH, Muster Holding, Heizung'],
      ['Notiz', 'Wartung im Herbst'],
    ] as const) {
      expect(screen.getByText(label)).toBeOnTheScreen();
      expect(screen.getByText(value).props.selectable).toBe(true);
    }
  });

  it('leaves out what is not filled in', async () => {
    const store = newStore({
      manufacturer: null,
      model: null,
      serialNumber: null,
      installedAt: null,
      roomId: null,
      contactId: null,
      note: null,
    });
    // Nothing is linked, so these reads must not matter.
    store.failReads('floor', READ_FAILED);
    store.failReads('contact', READ_FAILED);
    await open(store);

    expect(screen.getByRole('header', { name: 'Heizung' })).toBeOnTheScreen();
    for (const label of [
      'Hersteller',
      'Modell',
      'Seriennummer',
      'Einbaudatum',
      'Raum',
      'Eingebaut von',
      'Notiz',
    ]) {
      expect(screen.queryByText(label)).toBeNull();
    }
    expect(screen.getByText('Mit diesem Gerät ist kein Dokument verknüpft.')).toBeOnTheScreen();
  });

  it('names the floor where two rooms share a name', async () => {
    await open(newStore({ roomId: UPPER_BATH_ID }));

    expect(screen.getByText('Bad (Obergeschoss)')).toBeOnTheScreen();
  });

  it('shows no contact and no room that is in the trash, and keeps the link', async () => {
    const store = newStore();
    store.remove('contact', CONTACT_ID);
    store.remove('room', KITCHEN_ID);
    await open(store);

    expect(screen.queryByText('Eingebaut von')).toBeNull();
    expect(screen.queryByText('Raum')).toBeNull();
    expect(screen.getByText('Beispielwerk')).toBeOnTheScreen();
    expect(store.devices()).toEqual([HEATING]);
  });

  it('lists the documents of the device alone', async () => {
    const documents = [
      syntheticDocument('t1', HOUSE_ID, {
        deviceId: DEVICE_ID,
        title: 'Handbuch',
        kind: 'manual',
        date: '2020-02-03',
      }),
      syntheticDocument('t2', HOUSE_ID, { title: 'Fremd' }),
    ];
    await open(newStore({}, { documents }));

    expect(screen.getByLabelText('Handbuch, Anleitung, 03.02.2020')).toBeOnTheScreen();
    expect(screen.queryByText('Fremd')).toBeNull();
    expect(screen.queryByText(/kein Dokument verknüpft/)).toBeNull();
  });

  it('leads to the form with the ID alone and shows what was changed there', async () => {
    const rendered = await open(newStore());

    await press('Bearbeiten');
    expect(rendered.getPathname()).toBe('/documents/device/edit');
    expect(rendered.getSearchParams()).toEqual({ deviceId: DEVICE_ID });
    await fireEvent.changeText(screen.getByLabelText('Modell'), 'B 300');
    await press('Speichern');

    expect(rendered.getPathname()).toBe(DETAIL_ROUTE);
    expect(screen.getByText('B 300')).toBeOnTheScreen();
    expect(screen.queryByText('B 200')).toBeNull();
  });

  it('opens one form for a double tap on "Bearbeiten", and another one later', async () => {
    const rendered = await open(newStore());
    const edit = screen.getByRole('button', { name: 'Bearbeiten' });
    // Both taps before the next render.
    await act(() => {
      edit.props.onClick({ stopPropagation: () => undefined });
      edit.props.onClick({ stopPropagation: () => undefined });
    });
    expect(rendered.getPathname()).toBe('/documents/device/edit');
    await fireEvent.changeText(screen.getByLabelText('Modell'), 'B 300');
    await press('Speichern');

    // No second form with the old values below the first one.
    expect(rendered.getPathname()).toBe(DETAIL_ROUTE);
    expect(screen.getByText('B 300')).toBeOnTheScreen();

    await press('Bearbeiten');
    expect(rendered.getPathname()).toBe('/documents/device/edit');
  });

  it.each([
    ['contact', 'Eingebaut von', 'Muster GmbH, Muster Holding, Heizung'],
    ['floor', 'Raum', 'Küche'],
    ['document', 'Dokumente', 'Mit diesem Gerät ist kein Dokument verknüpft.'],
  ] as const)(
    'keeps the rest in reach when the %s cannot be read, and reads again',
    async (entity, title, value) => {
      const store = newStore();
      store.failReads(entity, READ_FAILED);
      await open(store);

      expect(screen.getByText('SN-0001')).toBeOnTheScreen();
      expect(screen.getByRole('header', { name: title })).toBeOnTheScreen();
      expect(screen.queryByText(value)).toBeNull();
      expect(screen.getByText(/^Beim Lesen der Daten/)).toBeOnTheScreen();
      store.failReads(entity, null);
      await press('Erneut versuchen');

      expect(screen.getByText(value)).toBeOnTheScreen();
      expect(screen.queryByText(/^Beim Lesen der Daten/)).toBeNull();
    },
  );

  it('leads back to the list when the device is gone', async () => {
    const rendered = await open(newStore({}, { devices: [] }));

    expect(screen.getByRole('header', { name: 'Gerät nicht gefunden' })).toBeOnTheScreen();
    await press('Zurück zur Liste');

    expect(rendered.getPathname()).toBe('/documents');
  });
});

describe('the ways to the page of a device', () => {
  it('leads there from the list and back', async () => {
    const rendered = await open(newStore(), '/documents');
    await fireEvent.press(screen.getByRole('tab', { name: 'Geräte' }));
    const row = screen.getByRole('button', { name: 'Heizung, Küche' });
    expect(row.props.accessibilityHint).toBe('Öffnet das Gerät.');

    await fireEvent.press(row);
    expect(rendered.getPathname()).toBe(DETAIL_ROUTE);
    await act(() => router.back());

    expect(rendered.getPathname()).toBe('/documents');
  });

  it('leads there from the page of its contact and back', async () => {
    const contactRoute = `/documents/contact/${CONTACT_ID}`;
    const rendered = await open(newStore(), contactRoute);

    await press('Heizung, Küche');
    expect(rendered.getPathname()).toBe(DETAIL_ROUTE);
    expect(screen.getByText('SN-0001')).toBeOnTheScreen();
    await act(() => router.back());

    expect(rendered.getPathname()).toBe(contactRoute);
  });
});
