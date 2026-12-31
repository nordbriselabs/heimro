// Deleting a contact, a device and a document from their pages, and the way back from the trash
// (#481), over home-core's repositories, real SQLite and real files in a temp folder, with the real
// routes in the real tabs. Only the platform modules are replaced. Synthetic data only.
import { afterAll, afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  DatabaseError,
  type CascadeRoot,
  type DeviceInput,
  type DocumentInput,
  type EntityId,
  type Result,
  type SyncedEntity,
} from '@nordbrise/home-core';
import { sql } from 'drizzle-orm';
import { router, Slot } from 'expo-router';
import { act, fireEvent, renderRouter, screen } from 'expo-router/testing-library';
import { Text } from 'react-native';

import type { ReadyDataAccess } from '../../../services/data-access/data-access';
import { spyOnAlert, type AlertSpy } from '../../../test-support/alert-spy';
import {
  makeFolder,
  writeBytes,
  type NodeContainer,
} from '../../../test-support/node-expo-platform';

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
// The copies of a document's file need a native module (tested in expo-make-document-copy.test.ts).
jest.mock('../../../services/documents/expo-document-copies', () => ({
  discardLiveDocumentCopies: () => Promise.resolve(),
  removeLiveDocumentCopies: () => undefined,
}));

const { liveDataAccess } = jest.requireActual<
  typeof import('../../../services/data-access/live-data-access')
>('../../../services/data-access/live-data-access');
const { DataAccessProvider } = jest.requireActual<
  typeof import('../../../services/data-access/data-access-context')
>('../../../services/data-access/data-access-context');
const { heldDatabase } = jest.requireActual<
  typeof import('../../../services/database/live-database-slot')
>('../../../services/database/live-database-slot');
const { default: TabLayout } = jest.requireActual<typeof import('../../../app/(tabs)/_layout')>(
  '../../../app/(tabs)/_layout',
);
const HomeStackLayout = jest.requireActual<typeof import('../../../app/(tabs)/(home)/_layout')>(
  '../../../app/(tabs)/(home)/_layout',
);
const { default: RoomDetailRoute } = jest.requireActual<
  typeof import('../../../app/(tabs)/(home)/room/[roomId]')
>('../../../app/(tabs)/(home)/room/[roomId]');
const { default: EditFloorsRoute } = jest.requireActual<
  typeof import('../../../app/(tabs)/(home)/floor/edit')
>('../../../app/(tabs)/(home)/floor/edit');
const { default: EditPropertyRoute } = jest.requireActual<
  typeof import('../../../app/(tabs)/(home)/property/edit')
>('../../../app/(tabs)/(home)/property/edit');
const DocumentsStackLayout = jest.requireActual<
  typeof import('../../../app/(tabs)/(documents)/_layout')
>('../../../app/(tabs)/(documents)/_layout');
const { default: DocumentsTab } = jest.requireActual<
  typeof import('../../../app/(tabs)/(documents)/documents/index')
>('../../../app/(tabs)/(documents)/documents/index');
const { default: DocumentDetailRoute } = jest.requireActual<
  typeof import('../../../app/(tabs)/(home,documents)/documents/document/[documentId]')
>('../../../app/(tabs)/(home,documents)/documents/document/[documentId]');
const { default: DeviceDetailRoute } = jest.requireActual<
  typeof import('../../../app/(tabs)/(home,documents)/documents/device/[deviceId]')
>('../../../app/(tabs)/(home,documents)/documents/device/[deviceId]');
const { default: ContactDetailRoute } = jest.requireActual<
  typeof import('../../../app/(tabs)/(home,documents)/documents/contact/[contactId]')
>('../../../app/(tabs)/(home,documents)/documents/contact/[contactId]');
const MoreStackLayout = jest.requireActual<typeof import('../../../app/(tabs)/more/_layout')>(
  '../../../app/(tabs)/more/_layout',
);
const { default: TrashRoute } = jest.requireActual<typeof import('../../../app/(tabs)/more/trash')>(
  '../../../app/(tabs)/more/trash',
);

function valueOf<Value>(result: Result<Value, unknown>): Value {
  if (!result.ok) throw new Error('test: the fixture was refused');
  return result.value;
}

function readyAccess(): ReadyDataAccess {
  const live = liveDataAccess();
  if (live.kind !== 'ready') throw new Error('test: the database did not start');
  return live;
}

const access = readyAccess();
const { repositories } = access;

function container(): NodeContainer {
  if (mockCurrent.container === null) throw new Error('test: no container');
  return mockCurrent.container;
}

/** Runs `statement` on the live database. */
function execute(statement: ReturnType<typeof sql>): unknown[] {
  const connection = heldDatabase()?.connection;
  if (connection == null) throw new Error('test: no connection');
  return connection.database.all(statement);
}

let propertyId: EntityId;
let floorId: EntityId;
let alerts: AlertSpy;

/** Stores a new entity of the test's own home and returns its ID. */
const create = {
  room: (name: string): EntityId =>
    valueOf(repositories.room.create(access.newId(), { floorId, name })).id,
  contact: (name: string, company: string | null = null): EntityId =>
    valueOf(
      repositories.contact.create(access.newId(), { propertyId, name, company, trade: 'heating' }),
    ).id,
  device: (name: string, fields: Partial<DeviceInput> = {}): EntityId =>
    valueOf(repositories.device.create(access.newId(), { propertyId, name, ...fields })).id,
  /** With its file, unless `fields` names one. */
  document: (title: string, fields: Partial<DocumentInput> = {}): EntityId => {
    const id = access.newId();
    const filePath = `document/${id}.jpg`;
    if (fields.filePath === undefined) {
      writeBytes(storedPath(filePath), Uint8Array.of(1, 2, 3));
    }
    const file = { filePath, fileType: 'image' } as const;
    return valueOf(repositories.document.create(id, { propertyId, title, ...file, ...fields })).id;
  },
  /** By SQL: there is no repository for reminders and events yet. */
  reminder: (documentId: EntityId): void => {
    execute(
      sql`INSERT INTO reminder (id, document_id, remind_at, created_at, updated_at) VALUES (${access.newId()}, ${documentId}, '2027-01-01', 1, 1)`,
    );
  },
};

const storedPath = (filePath: string) => `${container().documents}/data/files/${filePath}`;
const hasFile = (filePath: string) =>
  container().documentEntries().includes(`data/files/${filePath}`);

makeFolder(`${container().documents}/data/files`);
makeFolder(`${container().documents}/data/files/document`);

beforeEach(() => {
  propertyId = valueOf(repositories.property.create(access.newId(), { name: 'Testhaus' })).id;
  floorId = valueOf(repositories.floor.create(access.newId(), { propertyId, name: 'Keller' })).id;
  alerts = spyOnAlert();
});

afterEach(() => {
  jest.restoreAllMocks();
  // Every test starts with an empty trash.
  for (const entity of [
    'reminder',
    'document',
    'device',
    'contact',
    'room',
    'floor',
    'property',
  ] as const) {
    execute(sql`DELETE FROM ${sql.identifier(entity)}`);
  }
});

afterAll(() => {
  for (const close of [...container().connections]) close();
  container().remove();
});

/** Opens `route` on top of `first` in the tabs. */
async function open(route: string, first = '/documents') {
  const view = await renderRouter(
    {
      _layout: () => (
        <DataAccessProvider value={access}>
          <Slot />
        </DataAccessProvider>
      ),
      '(tabs)/_layout': TabLayout,
      '(tabs)/(home)/_layout': HomeStackLayout,
      '(tabs)/(home)/index': () => <Text>Übersicht</Text>,
      '(tabs)/(home)/room/[roomId]': RoomDetailRoute,
      '(tabs)/(home)/floor/edit': EditFloorsRoute,
      '(tabs)/(home)/property/edit': EditPropertyRoute,
      '(tabs)/search': () => null,
      '(tabs)/(documents)/_layout': DocumentsStackLayout,
      '(tabs)/(documents)/documents/index': DocumentsTab,
      '(tabs)/(home,documents)/documents/document/[documentId]': DocumentDetailRoute,
      '(tabs)/(home,documents)/documents/device/[deviceId]': DeviceDetailRoute,
      '(tabs)/(home,documents)/documents/contact/[contactId]': ContactDetailRoute,
      '(tabs)/more/_layout': MoreStackLayout,
      '(tabs)/more/index': () => null,
      '(tabs)/more/trash': TrashRoute,
    },
    { initialUrl: first },
  );
  await act(() => router.push(route as '/documents'));
  return view;
}

const openTrash = () => open('/more/trash', '/more');
const press = (name: string | RegExp) => fireEvent.press(screen.getByRole('button', { name }));
/** Lets the data lock and the file step run on; Expo Router's test setup fakes the timers. */
const settle = () => act(() => jest.advanceTimersByTimeAsync(30));
const pageOf = (entity: 'contact' | 'device' | 'document', id: EntityId) =>
  `/documents/${entity}/${id}`;

/** The three kinds, each with its button, its row in the trash and an entry of its own. */
const KINDS = [
  {
    entity: 'contact',
    button: 'Kontakt löschen',
    title: 'Kontakt Muster GmbH',
    seed: () => create.contact('Muster GmbH'),
  },
  {
    entity: 'device',
    button: 'Gerät löschen',
    title: 'Gerät Therme',
    seed: () => create.device('Therme'),
  },
  {
    entity: 'document',
    button: 'Dokument löschen',
    title: 'Dokument Rechnung Therme',
    seed: () => create.document('Rechnung Therme'),
  },
] as const;

describe.each(KINDS)('a $entity', ({ entity, button, title, seed }) => {
  it('goes to the trash after the confirmation, and the page back to the lists', async () => {
    const id = seed();
    const view = await open(pageOf(entity, id));

    await press(button);
    expect(alerts.last().message).toContain('wiederherstellen');
    expect(repositories[entity].findById(id)).not.toBeNull();
    await alerts.press('Löschen');

    expect(view.getPathname()).toBe('/documents');
    expect(repositories[entity].findById(id)).toBeNull();
    await act(() => router.push('/more/trash'));
    expect(screen.getByText(title)).toBeOnTheScreen();
  });

  it('stays as it is after "Abbrechen"', async () => {
    const id = seed();
    const before = repositories[entity].findById(id);
    const view = await open(pageOf(entity, id));

    await press(button);
    await alerts.press('Abbrechen');

    expect(view.getPathname()).toBe(pageOf(entity, id));
    expect(repositories[entity].findById(id)).toEqual(before);
    expect(repositories.trash.listGroups()).toEqual([]);
  });

  it('stays on its page when deleting fails, and goes after "Erneut versuchen"', async () => {
    const id = seed();
    const view = await open(pageOf(entity, id));
    jest.spyOn(repositories.trash, 'moveToTrash').mockImplementationOnce(() => {
      throw new DatabaseError({ code: 'write-failed', step: 'statement', reason: 'error', entity });
    });

    await press(button);
    await alerts.press('Löschen');
    expect(alerts.last().title).toBe('Nicht gelöscht');
    expect(view.getPathname()).toBe(pageOf(entity, id));
    expect(repositories[entity].findById(id)).not.toBeNull();

    await alerts.press('Erneut versuchen');
    await alerts.press('Löschen');
    expect(view.getPathname()).toBe('/documents');
    expect(repositories.trash.listGroups()).toHaveLength(1);
  });

  it('deleted elsewhere meanwhile, says so and shows that it is gone', async () => {
    const id = seed();
    await open(pageOf(entity, id));
    repositories.trash.moveToTrash({ entity, id });

    await press(button);
    expect(alerts.last().message).toMatch(/^Der Eintrag ist schon gelöscht/);
    await alerts.press('Neu laden');

    expect(screen.getByRole('header', { name: /nicht gefunden$/ })).toBeOnTheScreen();
  });

  it('comes back from the trash as it was', async () => {
    const id = seed();
    const before = repositories[entity].findById(id);
    repositories.trash.moveToTrash({ entity, id });
    await openTrash();

    await press(`${title} wiederherstellen`);

    expect(screen.getByText('Der Papierkorb ist leer')).toBeOnTheScreen();
    expect(repositories[entity].findById(id)).toEqual({
      ...before,
      updatedAt: expect.any(Number),
    });
    expect(alerts.shown()).toEqual([]);
  });

  it('is gone for good after "Endgültig löschen"', async () => {
    const id = seed();
    repositories.trash.moveToTrash({ entity, id });
    await openTrash();

    await press(`${title} endgültig löschen`);
    await alerts.press('Endgültig löschen');
    await settle();

    expect(screen.getByText('Der Papierkorb ist leer')).toBeOnTheScreen();
    expect(execute(sql`SELECT id FROM ${sql.identifier(entity)} WHERE id = ${id}`)).toEqual([]);
  });

  it('opens from the trash on its page in the Documents tab, with the lists below', async () => {
    const id = seed();
    const roomId = create.room('Küche');
    repositories.trash.moveToTrash({ entity: 'room', id: roomId });
    jest.spyOn(repositories.trash, 'restore').mockImplementation(() => {
      throw new DatabaseError({
        code: 'restore-blocked',
        entity: 'room',
        id: roomId,
        reference: null,
        blockedBy: { state: 'active', entity, id },
      });
    });
    const view = await openTrash();

    await press('Raum Küche wiederherstellen');
    await alerts.press('Öffnen');

    expect(view.getPathname()).toBe(pageOf(entity, id));
    expect(view.getSegments()).toContain('(documents)');
    await act(() => router.back());
    expect(view.getPathname()).toBe('/documents');
  });
});

it('deleted on the Home tab, leads to the lists and leaves its room there, not its page', async () => {
  const roomId = create.room('Küche');
  create.device('Herd', { roomId });
  const view = await open(`/room/${roomId}`, '/');
  await press('Herd');
  expect(view.getSegments()).toContain('(home)');

  await press('Gerät löschen');
  await alerts.press('Löschen');

  expect(view.getPathname()).toBe('/documents');
  await fireEvent.press(screen.getByLabelText('Home'));
  expect(view.getPathname()).toBe(`/room/${roomId}`);
  expect(screen.queryByRole('button', { name: 'Herd' })).toBeNull();
});

describe('what is linked', () => {
  it('stays when its contact is deleted, and shows the contact again after the restore', async () => {
    const contactId = create.contact('Erika Beispiel', 'Muster GmbH');
    const deviceId = create.device('Therme', { contactId });
    const documentId = create.document('Rechnung', { contactId });
    await open(pageOf('contact', contactId));

    await press('Kontakt löschen');
    expect(alerts.last().title).toBe('„Erika Beispiel“ löschen?');
    expect(alerts.last().message).toMatch(/Dokumente und Geräte.* bleiben.*Firmenname als Text/);
    await alerts.press('Löschen');
    await act(() => router.push(pageOf('document', documentId) as '/documents'));
    expect(screen.getByText('Muster GmbH')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Kontakt öffnen' })).toBeNull();
    expect(repositories.device.findById(deviceId)).not.toBeNull();

    await act(() => router.push('/more/trash'));
    await press('Kontakt Erika Beispiel wiederherstellen');
    await act(() => router.push(pageOf('contact', contactId) as '/documents'));

    expect(screen.getByRole('button', { name: /^Rechnung, / })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: /^Therme, / })).toBeOnTheScreen();
  });

  it('keeps the company name on the document when the contact is deleted for good', async () => {
    const contactId = create.contact('Erika Beispiel', 'Muster GmbH');
    const documentId = create.document('Rechnung', { contactId });
    repositories.trash.moveToTrash({ entity: 'contact', id: contactId });
    await openTrash();

    await press('Kontakt Erika Beispiel endgültig löschen');
    await alerts.press('Endgültig löschen');
    await settle();
    await act(() => router.push(pageOf('document', documentId) as '/documents'));

    expect(repositories.document.findById(documentId)).toMatchObject({ contactId: null });
    expect(screen.getByText('Muster GmbH')).toBeOnTheScreen();
  });

  it('is counted before a device is deleted, and is at the device again after the restore', async () => {
    const roomId = create.room('Heizraum');
    const deviceId = create.device('Therme', { roomId });
    const titles = ['Anleitung', 'Rechnung'];
    for (const title of titles) create.document(title, { deviceId, roomId });
    const gone = create.document('Alt', { deviceId, roomId });
    repositories.trash.moveToTrash({ entity: 'document', id: gone });
    await open(pageOf('device', deviceId));

    await press('Gerät löschen');
    expect(alerts.last().message).toContain('2 Dokumente, die mit ihm verknüpft sind, bleiben.');
    await alerts.press('Löschen');
    expect(repositories.document.listByRoom(roomId)).toHaveLength(2);

    await act(() => router.push('/more/trash'));
    await press('Gerät Therme wiederherstellen');
    await act(() => router.push(pageOf('device', deviceId) as '/documents'));
    for (const title of titles) {
      expect(screen.getByRole('button', { name: new RegExp(`^${title}, `) })).toBeOnTheScreen();
    }
    expect(screen.getByText('Heizraum')).toBeOnTheScreen();
  });

  it('names the reminder that goes along with a document, and brings it back', async () => {
    const documentId = create.document('Rechnung');
    create.reminder(documentId);
    await open(pageOf('document', documentId));

    await press('Dokument löschen');
    expect(alerts.last().message).toContain('1 Erinnerung');
    await alerts.press('Löschen');
    await act(() => router.push('/more/trash'));
    expect(screen.getByText('1 Erinnerung')).toBeOnTheScreen();
    await press('Dokument Rechnung wiederherstellen');

    const reminders = execute(
      sql`SELECT id FROM reminder WHERE document_id = ${documentId} AND deleted_at IS NULL AND trash_group_id IS NULL`,
    );
    expect(reminders).toHaveLength(1);
  });
});

describe('a restore without the place it was at', () => {
  it.each([
    ['device', 'Gerät Therme', () => create.device('Therme', { roomId: create.room('Küche') })],
    [
      'document',
      'Dokument Rechnung',
      () => create.document('Rechnung', { roomId: create.room('Küche') }),
    ],
  ] as const)('names the room of the %s and where it lies', async (entity, title, seed) => {
    const id = seed();
    const roomId = repositories[entity].findById(id)?.roomId ?? '';
    repositories.trash.moveToTrash({ entity, id });
    repositories.trash.moveToTrash({ entity: 'room', id: roomId });
    await openTrash();

    await press(`${title} wiederherstellen`);

    const note = `${title} ist jetzt ohne Raum. Der Raum liegt im Papierkorb bei Raum Küche.`;
    expect(screen.getByText(note)).toBeOnTheScreen();
    expect(repositories[entity].findById(id)).toMatchObject({ roomId: null });
  });

  it('says that a contact without its home is there for every home now', async () => {
    const contactId = create.contact('Muster GmbH');
    repositories.trash.moveToTrash({ entity: 'contact', id: contactId });
    repositories.trash.moveToTrash({ entity: 'property', id: propertyId });
    await openTrash();

    await press('Kontakt Muster GmbH wiederherstellen');

    expect(
      screen.getByText(
        'Kontakt Muster GmbH gehört jetzt zu keinem Zuhause mehr und gilt für alle. Das Zuhause liegt im Papierkorb bei Zuhause Testhaus.',
      ),
    ).toBeOnTheScreen();
    expect(repositories.contact.findById(contactId)).toMatchObject({ propertyId: null });
  });
});

describe('the file of a document', () => {
  it('stays with the document in the trash and goes when it is deleted for good', async () => {
    const documentId = create.document('Rechnung');
    const filePath = repositories.document.findById(documentId)?.filePath ?? '';
    repositories.trash.moveToTrash({ entity: 'document', id: documentId });
    await openTrash();
    expect(hasFile(filePath)).toBe(true);

    await press('Dokument Rechnung endgültig löschen');
    await alerts.press('Endgültig löschen');
    await settle();

    expect(hasFile(filePath)).toBe(false);
    expect(screen.queryByText(/bleibt vorerst auf dem Gerät/)).toBeNull();
  });

  it('stays while another document names it, with the calm note', async () => {
    const documentId = create.document('Rechnung');
    const filePath = repositories.document.findById(documentId)?.filePath ?? '';
    create.document('Kopie', { filePath });
    repositories.trash.moveToTrash({ entity: 'document', id: documentId });
    await openTrash();

    await press('Dokument Rechnung endgültig löschen');
    await alerts.press('Endgültig löschen');
    await settle();

    expect(hasFile(filePath)).toBe(true);
    expect(screen.getByText(/^1 Datei bleibt vorerst auf dem Gerät/)).toBeOnTheScreen();
  });
});

describe('the numbers in the dialog of a place', () => {
  /** How many rows went to the trash with `root`, as stored. */
  const movedWith = (root: CascadeRoot, entity: SyncedEntity): number =>
    execute(
      sql`SELECT id FROM ${sql.identifier(entity)} WHERE deleted_at IS NOT NULL AND trash_group_id = ${root.id}`,
    ).length;

  it.each([
    {
      place: 'room',
      route: (roomId: EntityId) => `/room/${roomId}`,
      button: 'Raum löschen',
      text: ': 2 Geräte, 3 Dokumente.',
      moved: { device: 2, document: 3, contact: 0 },
    },
    {
      place: 'floor',
      route: () => `/floor/edit?propertyId=${propertyId}`,
      button: 'Keller löschen',
      text: ': 2 Räume, 3 Geräte, 4 Dokumente.',
      moved: { device: 3, document: 4, contact: 0 },
    },
    {
      place: 'property',
      route: () => `/property/edit?propertyId=${propertyId}`,
      button: 'Zuhause löschen',
      text: ': 1 Geschoss, 2 Räume, 4 Geräte, 5 Dokumente, 2 Kontakte.',
      moved: { device: 4, document: 5, contact: 2 },
    },
  ] as const)('match what moves with a $place', async ({ place, route, button, text, moved }) => {
    const home = propertyId;
    const roomId = create.room('Küche');
    const otherRoomId = create.room('Bad');
    const contactId = create.contact('Erika Beispiel');
    create.contact('Max Muster');
    const deviceId = create.device('Herd', { roomId, contactId });
    create.device('Spülmaschine', { roomId });
    create.device('Boiler', { roomId: otherRoomId });
    create.device('Leiter');
    create.document('Anleitung Herd', { roomId, deviceId });
    create.document('Rechnung Herd', { roomId, contactId });
    create.document('Rechnung Küche', { roomId });
    create.document('Rechnung Bad', { roomId: otherRoomId });
    create.document('Kaufvertrag');
    // Neither counted nor moved: in the trash already, and in another home.
    const gone = create.document('Alt', { roomId });
    repositories.trash.moveToTrash({ entity: 'document', id: gone });
    const id = { room: roomId, floor: floorId, property: home }[place];
    propertyId = valueOf(repositories.property.create(access.newId(), { name: 'Anderes' })).id;
    create.device('Fremd');
    create.contact('Fremd');
    propertyId = home;
    await open(route(roomId), '/');

    await press(button);
    expect(alerts.last().message).toContain(text);
    await alerts.press('Löschen');

    const root = { entity: place, id };
    for (const entity of ['device', 'document', 'contact'] as const) {
      expect(movedWith(root, entity)).toBe(moved[entity]);
    }
  });
});
