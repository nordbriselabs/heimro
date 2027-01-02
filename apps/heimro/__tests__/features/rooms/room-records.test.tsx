// The documents and devices of a room (#479) over home-core's repositories and real SQLite in a temp
// folder, with the real routes in the real tabs: which entries the room shows, that back leads to it
// again from everything it opens, and that it then shows the new state. "+ Dokument" up to the saved
// file is tested in new-document-screen.test.tsx. Synthetic data only.
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';
import {
  DatabaseError,
  type DeviceInput,
  type DocumentInput,
  type EntityId,
  type Result,
} from '@nordbrise/home-core';
import { router } from 'expo-router';
import { act, fireEvent, renderRouter, screen } from 'expo-router/testing-library';
import { AccessibilityInfo, Text } from 'react-native';

import type { ReadyDataAccess } from '../../../services/data-access/data-access';
import { spyOnAlert } from '../../../test-support/alert-spy';
import type { NodeContainer } from '../../../test-support/node-expo-platform';

type Platform = typeof import('../../../test-support/node-expo-platform');

const mockCurrent: { container: NodeContainer | null } = { container: null };
const mockRandom = { next: 0 };

jest.mock('expo', () => {
  const actual = jest.requireActual<typeof import('expo')>('expo');
  return {
    ...actual,
    requireNativeModule: (name: string) => {
      if (name !== 'StoredFileStat' && name !== 'BackupExclusion') {
        return actual.requireNativeModule(name);
      }
      const platform = jest.requireActual<Platform>('../../../test-support/node-expo-platform');
      if (mockCurrent.container === null) throw new Error('test: no container');
      return platform.createNodeNativeModules(mockCurrent.container)(name);
    },
  };
});
jest.mock('expo-file-system', () => {
  const platform = jest.requireActual<Platform>('../../../test-support/node-expo-platform');
  mockCurrent.container ??= platform.createNodeContainer();
  return platform.createNodeFileSystem(mockCurrent.container);
});
jest.mock('expo-sqlite', () => {
  const platform = jest.requireActual<Platform>('../../../test-support/node-expo-platform');
  mockCurrent.container ??= platform.createNodeContainer();
  return platform.createNodeSqlite(mockCurrent.container);
});
jest.mock('expo-crypto', () => ({
  // Not all the same: IDs of one millisecond differ only in these bytes.
  getRandomValues: (array: Uint8Array) => array.fill((mockRandom.next += 1)),
  randomUUID: () => {
    mockRandom.next += 1;
    return `3b241101-e2bb-4255-8caf-${String(mockRandom.next).padStart(12, '0')}`;
  },
}));
// Leaving a document deletes its copy with a native module (tested in expo-make-document-copy.test.ts).
jest.mock('../../../services/documents/expo-document-copies', () => ({
  discardLiveDocumentCopies: () => Promise.resolve(),
}));

const { liveDataAccess } = jest.requireActual<
  typeof import('../../../services/data-access/live-data-access')
>('../../../services/data-access/live-data-access');
const { DataAccessProvider } = jest.requireActual<
  typeof import('../../../services/data-access/data-access-context')
>('../../../services/data-access/data-access-context');
const { purgeTrashGroupLive } = jest.requireActual<
  typeof import('../../../services/trash/live-manual-purge')
>('../../../services/trash/live-manual-purge');
const { findRoomDetail } = jest.requireActual<typeof import('../../../features/rooms/room-detail')>(
  '../../../features/rooms/room-detail',
);
const { default: TabLayout } = jest.requireActual<typeof import('../../../app/(tabs)/_layout')>(
  '../../../app/(tabs)/_layout',
);
const HomeStackLayout = jest.requireActual<typeof import('../../../app/(tabs)/(home)/_layout')>(
  '../../../app/(tabs)/(home)/_layout',
);
const { default: RoomDetailRoute } = jest.requireActual<
  typeof import('../../../app/(tabs)/(home)/room/[roomId]')
>('../../../app/(tabs)/(home)/room/[roomId]');
const DocumentsStackLayout = jest.requireActual<
  typeof import('../../../app/(tabs)/(documents)/_layout')
>('../../../app/(tabs)/(documents)/_layout');
const { default: DocumentsTab } = jest.requireActual<
  typeof import('../../../app/(tabs)/(documents)/documents/index')
>('../../../app/(tabs)/(documents)/documents/index');
const { default: DocumentDetailRoute } = jest.requireActual<
  typeof import('../../../app/(tabs)/(home,documents)/documents/document/[documentId]')
>('../../../app/(tabs)/(home,documents)/documents/document/[documentId]');
const { default: EditDocumentRoute } = jest.requireActual<
  typeof import('../../../app/(tabs)/(home,documents)/documents/document/edit')
>('../../../app/(tabs)/(home,documents)/documents/document/edit');
const { default: DeviceDetailRoute } = jest.requireActual<
  typeof import('../../../app/(tabs)/(home,documents)/documents/device/[deviceId]')
>('../../../app/(tabs)/(home,documents)/documents/device/[deviceId]');
const { default: CreateDeviceRoute } = jest.requireActual<
  typeof import('../../../app/(tabs)/(home,documents)/documents/device/new')
>('../../../app/(tabs)/(home,documents)/documents/device/new');
const { default: ContactDetailRoute } = jest.requireActual<
  typeof import('../../../app/(tabs)/(home,documents)/documents/contact/[contactId]')
>('../../../app/(tabs)/(home,documents)/documents/contact/[contactId]');
const { default: EditContactRoute } = jest.requireActual<
  typeof import('../../../app/(tabs)/(home,documents)/documents/contact/edit')
>('../../../app/(tabs)/(home,documents)/documents/contact/edit');

/** Hands the running app a link, as the system does; Expo Router's test setup drops every link. */
const links: { open: (event: { url: string }) => void } = {
  open: () => {
    throw new Error('test: nobody listens for links');
  },
};
Object.assign(jest.requireMock<object>('expo-linking'), {
  addEventListener: (_type: 'url', listener: typeof links.open) => {
    links.open = listener;
    return { remove: () => undefined };
  },
});

let access: ReadyDataAccess;
let propertyId: EntityId;
let floorId: EntityId;

function valueOf<Value>(result: Result<Value, unknown>): Value {
  if (!result.ok) throw new Error('test: the fixture was refused');
  return result.value;
}

/** Stores a new entity and returns its ID. */
const create = {
  room: (name: string): EntityId =>
    valueOf(access.repositories.room.create(access.newId(), { floorId, name })).id,
  device: (name: string, fields: Partial<DeviceInput> = {}): EntityId =>
    valueOf(access.repositories.device.create(access.newId(), { propertyId, name, ...fields })).id,
  document: (title: string, fields: Partial<DocumentInput> = {}): EntityId => {
    const id = access.newId();
    const file = { filePath: `document/${id}.jpg`, fileType: 'image' } as const;
    return valueOf(
      access.repositories.document.create(id, { propertyId, title, ...file, ...fields }),
    ).id;
  },
};

beforeAll(() => {
  const live = liveDataAccess();
  if (live.kind !== 'ready') throw new Error('test: the database did not start');
  access = live;
  const { property, floor } = access.repositories;
  propertyId = valueOf(property.create(access.newId(), { name: 'Testhaus' })).id;
  floorId = valueOf(floor.create(access.newId(), { propertyId, name: 'Keller' })).id;
});

beforeEach(() => {
  jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
});

afterAll(() => {
  if (mockCurrent.container === null) return;
  for (const close of [...mockCurrent.container.connections]) close();
  mockCurrent.container.remove();
});

/** The page of the room `roomId` in the tabs, if any; `first` is where the app was before. */
async function openRoom(roomId: EntityId | null, first = '/') {
  const view = await renderRouter(
    {
      _layout: () => (
        <DataAccessProvider value={access}>
          <TabLayout />
        </DataAccessProvider>
      ),
      '(home)/_layout': HomeStackLayout,
      '(home)/index': () => <Text>Übersicht</Text>,
      '(home)/room/[roomId]': RoomDetailRoute,
      search: () => null,
      '(documents)/_layout': DocumentsStackLayout,
      '(documents)/documents/index': DocumentsTab,
      '(home,documents)/documents/document/[documentId]': DocumentDetailRoute,
      '(home,documents)/documents/document/edit': EditDocumentRoute,
      '(home,documents)/documents/document/new': () => <Text>Weg zur Datei</Text>,
      '(home,documents)/documents/device/[deviceId]': DeviceDetailRoute,
      '(home,documents)/documents/device/new': CreateDeviceRoute,
      '(home,documents)/documents/contact/[contactId]': ContactDetailRoute,
      '(home,documents)/documents/contact/edit': EditContactRoute,
      more: () => null,
    },
    { initialUrl: first },
  );
  if (roomId !== null) await act(() => router.push(`/room/${roomId}`));
  return view;
}

const button = (name: string | RegExp) => screen.getByRole('button', { name });
const press = (name: string | RegExp) => fireEvent.press(button(name));
const goBack = () => act(() => router.back());
/** The labels of the rows that open a document or a device, from top to bottom. */
const rows = (kind: 'Dokument' | 'Gerät'): unknown[] =>
  screen
    .getAllByRole('button')
    .filter(({ props }) => props.accessibilityHint === `Öffnet das ${kind}.`)
    .map(({ props }) => props.accessibilityLabel);

describe('the documents and devices of a room', () => {
  it('are all of the room, those at its devices included, and no others', async () => {
    const roomId = create.room('Heizraum');
    const otherRoomId = create.room('Flur');
    const pump = create.device('Pumpe', { roomId });
    const heater = create.device('Heizung', { roomId, manufacturer: 'Muster', model: 'B 200' });
    const goneDevice = create.device('Alter Kessel', { roomId });
    const otherDevice = create.device('Lampe', { roomId: otherRoomId });
    create.device('Leiter');
    create.document('Ohne Datum', { roomId });
    create.document('Alt', { roomId, date: '2020-02-03' });
    create.document('Neu am Gerät', {
      deviceId: heater,
      roomId,
      date: '2026-11-22',
      kind: 'invoice',
    });
    create.document('Älter am Gerät', { deviceId: pump, roomId, date: '2019-01-01' });
    create.document('Im Flur', { roomId: otherRoomId, date: '2026-12-01' });
    create.document('An der Lampe', { deviceId: otherDevice, roomId: otherRoomId });
    create.document('Ohne Raum');
    const gone = create.document('Gelöscht', { roomId });
    const { trash } = access.repositories;
    trash.moveToTrash({ entity: 'document', id: gone });
    trash.moveToTrash({ entity: 'device', id: goneDevice });

    await openRoom(roomId);

    expect(rows('Dokument')).toEqual([
      'Neu am Gerät, Rechnung, 22.11.2026',
      'Alt, Sonstiges, 03.02.2020',
      'Älter am Gerät, Sonstiges, 01.01.2019',
      'Ohne Datum, Sonstiges, Ohne Datum',
    ]);
    expect(rows('Gerät')).toEqual(['Heizung, Muster, B 200', 'Pumpe']);
    expect(screen.queryByRole('button', { name: /anzeigen$/ })).toBeNull();
  });

  it('follow a device that moves to another room', () => {
    const roomId = create.room('Bad');
    const otherRoomId = create.room('Gästebad');
    const device = create.device('Boiler', { roomId });
    create.document('Anleitung Boiler', { deviceId: device, roomId });
    valueOf(access.repositories.device.change(device, { roomId: otherRoomId }));

    const titles = (id: EntityId) => {
      const documents = findRoomDetail(access.repositories, id)?.documents;
      return documents?.kind === 'read' ? documents.value.map(({ title }) => title) : null;
    };
    expect(titles(roomId)).toEqual([]);
    expect(titles(otherRoomId)).toEqual(['Anleitung Boiler']);
  });

  it('say that there are none yet, and how to add the first', async () => {
    await openRoom(create.room('Leer'));

    expect(screen.getByRole('header', { name: 'Dokumente' })).toBeOnTheScreen();
    expect(
      screen.getByText(
        'In diesem Raum gibt es noch keine Dokumente. Mit „+ Dokument“ das erste hinzufügen.',
      ),
    ).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: 'Geräte' })).toBeOnTheScreen();
    expect(
      screen.getByText(
        'In diesem Raum gibt es noch keine Geräte. Mit „+ Gerät“ das erste anlegen.',
      ),
    ).toBeOnTheScreen();
  });

  it('show the first five of many, and all of them after a tap', async () => {
    const roomId = create.room('Voll');
    for (let day = 1; day <= 7; day += 1) {
      create.document(`Beleg ${day}`, { roomId, date: `2026-01-0${day}` });
      create.device(`Lampe ${day}`, { roomId });
    }
    await openRoom(roomId);
    expect(rows('Dokument')).toHaveLength(5);
    expect(rows('Dokument')[0]).toBe('Beleg 7, Sonstiges, 07.01.2026');
    expect(rows('Gerät')).toHaveLength(5);

    await press('Alle 7 Dokumente anzeigen');
    expect(rows('Dokument')).toHaveLength(7);
    expect(rows('Gerät')).toHaveLength(5);
    await press('Alle 7 Geräte anzeigen');
    expect(rows('Gerät')).toHaveLength(7);

    await press('Weniger Dokumente anzeigen');
    expect(rows('Dokument')).toHaveLength(5);
  });

  it.each([
    ['document', 'Dokumente', 'Pumpe'],
    ['device', 'Geräte', 'Rechnung, Sonstiges, Ohne Datum'],
  ] as const)(
    'explain a failed read of the %ss in place, with a retry',
    async (entity, title, other) => {
      const roomId = create.room('Lesefehler');
      create.device('Pumpe', { roomId });
      create.document('Rechnung', { roomId });
      const read = jest.spyOn(access.repositories[entity], 'listByRoom').mockImplementation(() => {
        throw new DatabaseError({ code: 'read-failed', entity });
      });
      await openRoom(roomId);

      expect(screen.getByRole('header', { name: title })).toBeOnTheScreen();
      expect(screen.getByText('Daten nicht geladen')).toBeOnTheScreen();
      expect(button(other)).toBeOnTheScreen();
      expect(button('Wand anlegen')).toBeOnTheScreen();

      read.mockRestore();
      await press('Erneut versuchen');

      expect(screen.queryByText('Daten nicht geladen')).toBeNull();
      expect(rows('Dokument')).toHaveLength(1);
      expect(rows('Gerät')).toHaveLength(1);
    },
  );
});

describe('the ways from a room and back', () => {
  // With the Documents tab open before: its own list must not get between the page and the room.
  it.each(['/', '/documents'])(
    'lead over the page of a document to its form and back, after a start on %s',
    async (first) => {
      const roomId = create.room('Küche');
      const documentId = create.document('Rechnung', { roomId });
      const view = await openRoom(roomId, first);

      await press('Rechnung, Sonstiges, Ohne Datum');
      expect(view.getPathname()).toBe(`/documents/document/${documentId}`);
      await press('Bearbeiten');
      expect(view.getPathname()).toBe('/documents/document/edit');
      await fireEvent.changeText(screen.getByLabelText('Titel'), 'Rechnung Herd');
      await press('Speichern');
      expect(view.getPathname()).toBe(`/documents/document/${documentId}`);
      await goBack();

      expect(view.getPathname()).toBe(`/room/${roomId}`);
      expect(
        await screen.findByRole('button', { name: 'Rechnung Herd, Sonstiges, Ohne Datum' }),
      ).toBeOnTheScreen();
    },
  );

  it('lead over a device to its document and back, step by step', async () => {
    const roomId = create.room('Werkstatt');
    const deviceId = create.device('Säge', { roomId });
    const documentId = create.document('Anleitung', { deviceId, roomId });
    const view = await openRoom(roomId);

    await press('Säge');
    expect(view.getPathname()).toBe(`/documents/device/${deviceId}`);
    await press('Anleitung, Sonstiges, Ohne Datum');
    expect(view.getPathname()).toBe(`/documents/document/${documentId}`);
    await goBack();
    expect(view.getPathname()).toBe(`/documents/device/${deviceId}`);
    await goBack();
    expect(view.getPathname()).toBe(`/room/${roomId}`);
  });

  it('lead from a document over "Raum öffnen" to the room and back to the document', async () => {
    const roomId = create.room('Büro');
    const documentId = create.document('Vertrag', { roomId });
    const view = await openRoom(roomId);
    await press('Vertrag, Sonstiges, Ohne Datum');

    await press('Raum öffnen');
    expect(view.getPathname()).toBe(`/room/${roomId}`);
    await goBack();

    expect(view.getPathname()).toBe(`/documents/document/${documentId}`);
  });

  it('show no entry any more that was deleted meanwhile', async () => {
    const roomId = create.room('Diele');
    const documentId = create.document('Angebot', { roomId });
    await openRoom(roomId);
    await press('Angebot, Sonstiges, Ohne Datum');

    access.repositories.trash.moveToTrash({ entity: 'document', id: documentId });
    await goBack();

    expect(rows('Dokument')).toEqual([]);
  });

  it('create a device in the room, which then shows it', async () => {
    const roomId = create.room('Waschküche');
    const view = await openRoom(roomId);

    await press('Gerät anlegen');
    expect(view.getPathname()).toBe('/documents/device/new');
    expect(button('Raum: Waschküche, Keller')).toBeOnTheScreen();
    await fireEvent.changeText(screen.getByLabelText('Name'), 'Trockner');
    await press('Speichern');

    expect(view.getPathname()).toBe(`/room/${roomId}`);
    expect(await screen.findByRole('button', { name: 'Trockner' })).toBeOnTheScreen();
  });

  it('let the user choose another room for the new device', async () => {
    const roomId = create.room('Abstellraum');
    const otherRoomId = create.room('Dachkammer');
    await openRoom(roomId);

    await press('Gerät anlegen');
    await fireEvent.changeText(screen.getByLabelText('Name'), 'Ventilator');
    await press('Raum: Abstellraum, Keller');
    await fireEvent.press(screen.getByRole('radio', { name: /^Dachkammer/ }));
    await press('Speichern');

    expect(rows('Gerät')).toEqual([]);
    expect(access.repositories.device.listByRoom(otherRoomId)).toMatchObject([
      { name: 'Ventilator' },
    ]);
  });

  it('open the new document with home and room, once for quick taps on two buttons', async () => {
    const roomId = create.room('Garage');
    const view = await openRoom(roomId);
    const tap = (name: string) => button(name).props.onClick as (event: object) => void;
    const [document, device] = [tap('Dokument hinzufügen'), tap('Gerät anlegen')];

    // Both taps before the next render.
    await act(() => {
      document({ stopPropagation: () => undefined });
      device({ stopPropagation: () => undefined });
    });

    expect(view.getPathname()).toBe('/documents/document/new');
    expect(view.getSearchParams()).toEqual({ propertyId, roomId });
    await goBack();
    expect(view.getPathname()).toBe(`/room/${roomId}`);
  });
});

describe('the way out of an entry that is gone, from the Home tab', () => {
  const openTab = (title: string) => fireEvent.press(screen.getByLabelText(title));

  it.each([
    ['document', 'Quittung, Sonstiges, Ohne Datum', 'Dokument nicht gefunden'],
    ['device', 'Bohrer', 'Gerät nicht gefunden'],
  ] as const)('closes the page of the %s and leads to the lists', async (entity, row, notFound) => {
    const roomId = create.room('Hobbyraum');
    const id = {
      document: create.document('Quittung', { roomId }),
      device: create.device('Bohrer', { roomId }),
    }[entity];
    const view = await openRoom(roomId);
    access.repositories.trash.moveToTrash({ entity, id });
    await press(row);
    expect(screen.getByRole('header', { name: notFound })).toBeOnTheScreen();

    await press('Zurück zur Liste');
    expect(view.getPathname()).toBe('/documents');

    await openTab('Home');
    expect(view.getPathname()).toBe(`/room/${roomId}`);
  });

  it('keeps the input of a contact deleted for good after "Neu laden" (#763)', async () => {
    const contactId = valueOf(
      access.repositories.contact.create(access.newId(), {
        propertyId,
        name: 'Muster GmbH',
        trade: 'plumbing',
      }),
    ).id;
    const view = await openRoom(create.room('Speicher'));
    await act(() =>
      router.push({ pathname: '/documents/contact/[contactId]', params: { contactId } }),
    );
    await press('Bearbeiten');
    expect(view.getSegments()).toContain('(home)');
    access.repositories.trash.moveToTrash({ entity: 'contact', id: contactId });
    await fireEvent.changeText(screen.getByLabelText('Name'), 'Anders');
    await press('Speichern');

    // In the trash it can be restored, so the form stays with its input (#672).
    await press('Neu laden');
    expect(view.getPathname()).toBe('/documents/contact/edit');
    expect(screen.getByLabelText('Name').props.value).toBe('Anders');

    const group = access.repositories.trash.describeGroup({ entity: 'contact', id: contactId });
    expect(await purgeTrashGroupLive(group, access)).toMatchObject({ kind: 'purged' });
    await press('Neu laden');
    expect(view.getPathname()).toBe('/documents/contact/edit');
    expect(screen.getByRole('header', { name: 'Eintrag gelöscht' })).toBeOnTheScreen();
    expect(screen.getByLabelText('Name').props.value).toBe('Anders');

    // The contact's page below it is still there, and says that the contact is gone.
    const alert = spyOnAlert();
    await goBack();
    await alert.press('Verwerfen');
    expect(view.getPathname()).toBe(`/documents/contact/${contactId}`);
    expect(screen.getByRole('header', { name: 'Kontakt nicht gefunden' })).toBeOnTheScreen();
  });
});

describe('a link from outside', () => {
  it('opens the Documents tab when it starts the app', async () => {
    const documentId = create.document('Police');
    const view = await openRoom(null, `/documents/document/${documentId}`);

    expect(view.getPathname()).toBe(`/documents/document/${documentId}`);
    expect(view.getSegments()).toContain('(documents)');
  });

  it.each([
    ['Home', '(home)'],
    ['Dokumente', '(documents)'],
  ])('stays in the tab %s while the app runs', async (tab, group) => {
    const documentId = create.document('Police');
    const view = await openRoom(null);
    await fireEvent.press(screen.getAllByLabelText(tab)[0]!);

    await act(async () => links.open({ url: `heimro://documents/document/${documentId}` }));

    expect(view.getPathname()).toBe(`/documents/document/${documentId}`);
    expect(view.getSegments()).toContain(group);
  });
});

describe('findRoomDetail', () => {
  it('finds no room in the trash, nor one whose floor is gone', () => {
    const roomId = create.room('Alt');
    const floor = jest.spyOn(access.repositories.floor, 'findById').mockReturnValue(null);
    expect(findRoomDetail(access.repositories, roomId)).toBeNull();
    floor.mockRestore();
    expect(findRoomDetail(access.repositories, roomId)).not.toBeNull();

    access.repositories.trash.moveToTrash({ entity: 'room', id: roomId });
    expect(findRoomDetail(access.repositories, roomId)).toBeNull();
  });
});
