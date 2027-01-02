// Lives outside `app/` on purpose: Expo Router treats every file in `app/` as a route.
// The routes of `app/` with their real screens, rendered by Expo Router's test navigator: which
// screen opens at start, the four tabs of the spec, the room and wall routes with an ID, and the
// floor and room screens below the overview.
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { TRASH_RETENTION_MS } from '@nordbrise/home-core';
import { router } from 'expo-router';
import { act, fireEvent, renderRouter, screen, waitFor } from 'expo-router/testing-library';
import { Alert, Linking } from 'react-native';

import RootLayout from '../../app/_layout';
import TabLayout from '../../app/(tabs)/_layout';
import * as DocumentsStackLayout from '../../app/(tabs)/(documents)/_layout';
import DocumentsTab from '../../app/(tabs)/(documents)/documents/index';
import WarrantiesRoute from '../../app/(tabs)/(documents)/documents/warranties';
import ContactDetailRoute from '../../app/(tabs)/(home,documents)/documents/contact/[contactId]';
import EditContactRoute from '../../app/(tabs)/(home,documents)/documents/contact/edit';
import CreateContactRoute from '../../app/(tabs)/(home,documents)/documents/contact/new';
import DeviceDetailRoute from '../../app/(tabs)/(home,documents)/documents/device/[deviceId]';
import EditDeviceRoute from '../../app/(tabs)/(home,documents)/documents/device/edit';
import CreateDeviceRoute from '../../app/(tabs)/(home,documents)/documents/device/new';
import DocumentDetailRoute from '../../app/(tabs)/(home,documents)/documents/document/[documentId]';
import EditDocumentRoute from '../../app/(tabs)/(home,documents)/documents/document/edit';
import NewDocumentRoute from '../../app/(tabs)/(home,documents)/documents/document/new';
import DocumentPhotoRoute from '../../app/(tabs)/(home,documents)/documents/document/photo';
import * as MoreStackLayout from '../../app/(tabs)/more/_layout';
import BackupRoute from '../../app/(tabs)/more/backup';
import MoreTab from '../../app/(tabs)/more/index';
import TrashRoute from '../../app/(tabs)/more/trash';
import SearchTab from '../../app/(tabs)/search';
import * as HomeStackLayout from '../../app/(tabs)/(home)/_layout';
import EditFloorsRoute from '../../app/(tabs)/(home)/floor/edit';
import CreateFloorRoute from '../../app/(tabs)/(home)/floor/new';
import RenameFloorRoute from '../../app/(tabs)/(home)/floor/rename';
import HomeScreen from '../../app/(tabs)/(home)/index';
import EditPropertyRoute from '../../app/(tabs)/(home)/property/edit';
import CreateRoomRoute from '../../app/(tabs)/(home)/room/new';
import RenameRoomRoute from '../../app/(tabs)/(home)/room/rename';
import RoomDetailScreen from '../../app/(tabs)/(home)/room/[roomId]';
import CreateWallRoute from '../../app/(tabs)/(home)/wall/new';
import WallDetailScreen from '../../app/(tabs)/(home)/wall/[wallId]';
import AlignRoute from '../../app/(tabs)/(home)/wall/align';
import FineTuneRoute from '../../app/(tabs)/(home)/wall/fine-tune';
import OverlayRoute from '../../app/(tabs)/(home)/wall/overlay';
import PhotoViewerRoute from '../../app/(tabs)/(home)/photo/[photoId]';
import EditPhotoRoute from '../../app/(tabs)/(home)/photo/edit';
import NewPhotoRoute from '../../app/(tabs)/(home)/photo/new';
import PhotoEditorRoute from '../../app/(tabs)/(home)/photo/markings';
import { format } from '../../i18n/format';
import * as dataAccessContext from '../../services/data-access/data-access-context';
import type { DataAccess } from '../../services/data-access/data-access';
import { renewDataAccess } from '../../services/data-access/data-access-slot';
import { liveDataAccess } from '../../services/data-access/live-data-access';
import type { DatabaseStatus } from '../../services/database/start-database';
import { shareDocumentCopy } from '../../services/backup/expo-share-zip';
import { discardLiveDocumentCopies } from '../../services/documents/expo-document-copies';
import { makeLiveDocumentCopy } from '../../services/documents/expo-make-document-copy';
import type { DocumentCopy } from '../../services/documents/make-document-copy';
import { spyOnAlert } from '../../test-support/alert-spy';
import { fakeContactStore } from '../../test-support/fake-contact-store';
import { fakeDeviceStore } from '../../test-support/fake-device-store';
import { fakeDocumentStore } from '../../test-support/fake-document-store';
import {
  fakeReadAccess,
  syntheticContact,
  syntheticDocument,
  syntheticFloor,
  syntheticProperty,
  syntheticRoom,
} from '../../test-support/fake-read-access';
import { fakeRoomStore } from '../../test-support/fake-room-store';
import { fakeTrashList } from '../../test-support/fake-trash';

// The IDs of the synthetic room and wall in the start below.
const KITCHEN_ID = '01900000-0000-7000-8000-000000000001';
const NORTH_WALL_ID = '01900000-0000-7000-8000-000000000002';
const GUEST_ROOM_ID = '01900000-0000-7000-8000-000000000003';
const HOUSE_ID = '01900000-0000-7000-8000-0000000000a1';
const GROUND_FLOOR_ID = '01900000-0000-7000-8000-0000000000b1';
const MISSING_ID = '01900000-0000-7000-8000-0000000000ff';
const NORTH_WALL_PHOTO_ID = '01900000-0000-7000-8000-0000000000c1';

// The real start opens native modules (tested in live-data-access.test.ts); here the start is
// ready with one synthetic property, floor, two rooms and a wall. Rooms can be created and
// renamed in memory (`fake-room-store.ts`), walls created (`fake-wall-store.ts`), floors created,
// renamed and sorted (`fake-floor-store.ts`), the property edited (`fake-property-edit-store.ts`);
// the root layout reads the access once per file, so what one test saves is there in the later
// ones – the test that edits the property runs last. The factory runs before the imports above, so it builds its
// value through a require of its own.
jest.mock('../../services/data-access/live-data-access', () => {
  const fakes = jest.requireActual<typeof import('../../test-support/fake-read-access')>(
    '../../test-support/fake-read-access',
  );
  const roomFakes = jest.requireActual<typeof import('../../test-support/fake-room-store')>(
    '../../test-support/fake-room-store',
  );
  const floorFakes = jest.requireActual<typeof import('../../test-support/fake-floor-store')>(
    '../../test-support/fake-floor-store',
  );
  const wallFakes = jest.requireActual<typeof import('../../test-support/fake-wall-store')>(
    '../../test-support/fake-wall-store',
  );
  const editFakes = jest.requireActual<
    typeof import('../../test-support/fake-property-edit-store')
  >('../../test-support/fake-property-edit-store');
  const trashFakes = jest.requireActual<typeof import('../../test-support/fake-trash')>(
    '../../test-support/fake-trash',
  );
  const photoEditFakes = jest.requireActual<
    typeof import('../../test-support/fake-photo-edit-store')
  >('../../test-support/fake-photo-edit-store');
  const houseId = '01900000-0000-7000-8000-0000000000a1';
  const groundId = '01900000-0000-7000-8000-0000000000b1';
  const properties = [fakes.syntheticProperty(houseId, 'Haus Muster')];
  const floors = [fakes.syntheticFloor(groundId, houseId, 'Erdgeschoss', 0)];
  const walls = [
    fakes.syntheticWall(
      '01900000-0000-7000-8000-000000000002',
      '01900000-0000-7000-8000-000000000001',
      'Nordwand',
    ),
  ];
  const photos = [
    fakes.syntheticPhoto(
      '01900000-0000-7000-8000-0000000000c1',
      '01900000-0000-7000-8000-000000000002',
    ),
  ];
  const rooms = [
    fakes.syntheticRoom('01900000-0000-7000-8000-000000000001', 'Küche', groundId),
    fakes.syntheticRoom('01900000-0000-7000-8000-000000000003', 'Gästezimmer', groundId),
  ];
  let held: unknown;
  let documentReads = 0;
  return {
    // One per runtime, like the real one: every layout drawn here gets the same stores.
    liveDataAccess: jest.fn(() => {
      if (held !== undefined) return held;
      const store = roomFakes.fakeRoomStore({ properties, floors, rooms });
      const wallStore = wallFakes.fakeWallStore({ rooms, walls });
      const floorStore = floorFakes.fakeFloorStore({ properties, floors });
      const propertyStore = editFakes.fakePropertyEditStore({ properties });
      const photoStore = photoEditFakes.fakePhotoEditStore(photos);
      // One room in the trash, for the trash screen of the More tab.
      const trash = trashFakes.fakeTrashList([
        {
          root: { entity: 'room', id: '01900000-0000-7000-8000-0000000000e1' },
          deletedAt: 1_700_000_000_000,
          counts: { room: 1, wall: 2 },
          labelPhotos: 0,
          label: { kind: 'name', name: 'Abstellraum' },
        },
      ]);
      held = {
        ...store.access,
        repositories: {
          ...store.access.repositories,
          property: propertyStore.access.repositories.property,
          floor: floorStore.access.repositories.floor,
          wall: wallStore.access.repositories.wall,
          trash: trash.repository,
          // The photo viewer reads `findById`/`listByWall`, "Foto bearbeiten" also `update`, the
          // room screen `listWallSummariesByRoom`.
          photo: {
            ...photoStore.access.repositories.photo,
            ...wallStore.access.repositories.photo,
          },
          // The photo editor reads the markings of a photo; the synthetic one has none.
          annotation: { listByPhoto: () => [] },
          // ... and its reference measure; it has none.
          calibration: { getByPhoto: () => null },
          // The Documents tab: one more document with every read.
          document: {
            listByProperty: () => {
              documentReads += 1;
              return Array.from({ length: documentReads }, (_, index) =>
                fakes.syntheticDocument(`d${index + 1}`, houseId, {
                  title: `Rechnung ${index + 1}`,
                  kind: 'invoice',
                  date: '2026-11-22',
                }),
              );
            },
            // The room detail; tested with entries in room-records.test.tsx.
            listByRoom: () => [],
          },
          device: { listByRoom: () => [] },
        },
      };
      return held;
    }),
  };
});
// The photo's gestures are tested in photo-viewer-screen.test.tsx. Here Expo Router's test setup
// replaces Reanimated with an empty module that the gesture handler's composed gestures cannot
// use, so the zoomable photo is a plain image: this file checks only the route.
jest.mock('../../features/photos/zoomable-photo', () => {
  const { Image } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    ZoomablePhoto: ({ uri, accessibilityLabel }: { uri: string; accessibilityLabel: string }) => (
      <Image source={{ uri }} accessibilityLabel={accessibilityLabel} />
    ),
  };
});
// Likewise the photo editor's canvas, tested with its gestures in photo-editor-screen.test.tsx.
jest.mock('../../features/photo-editor/photo-editor-canvas', () => {
  const { Image } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    PhotoEditorCanvas: ({
      uri,
      accessibilityLabel,
    }: {
      uri: string;
      accessibilityLabel: string;
    }) => <Image source={{ uri }} accessibilityLabel={accessibilityLabel} />,
  };
});
// As in layout.test.tsx: the app start, its cleanup and the dev-menu item are tested on their own.
jest.mock('../../services/app-start/live-app-start', () => ({
  startLiveApp: jest.fn(),
  liveRepairProblem: () => null,
  showLiveRepairResult: jest.fn(),
}));
jest.mock('../../services/backup/expo-start-cleanup', () => ({
  markFirstScreenShown: jest.fn(),
  onInterruptedRestoreNotice: jest.fn(() => () => undefined),
}));
// Leaving a document deletes its copy with a native module (tested in expo-make-document-copy.test.ts).
jest.mock('../../services/documents/expo-document-copies', () => ({
  discardLiveDocumentCopies: jest.fn(() => Promise.resolve()),
}));
// Likewise making that copy and handing it to the system's share dialog.
jest.mock('../../services/documents/expo-make-document-copy', () => ({
  makeLiveDocumentCopy: jest.fn(),
}));
jest.mock('../../services/backup/expo-share-zip', () => ({
  ...jest.requireActual<typeof import('../../services/backup/expo-share-zip')>(
    '../../services/backup/expo-share-zip',
  ),
  shareDocumentCopy: jest.fn(),
}));
// The backup opens native modules when it runs (tested in expo-manual-backup.test.ts).
jest.mock('../../services/backup/expo-manual-backup', () => ({
  liveNoBackupReason: jest.fn(() => null),
  createLiveManualBackup: jest.fn(() =>
    Promise.resolve({
      status: 'cleanup-failed',
      code: 'leftoverCleanupFailed',
      failedSteps: ['pending-zip'],
    }),
  ),
  shareLiveManualBackup: jest.fn(() => Promise.resolve()),
}));
jest.mock('../../services/backup/expo-kept-manual-backups', () => ({
  keptLiveManualBackups: jest.fn(() => Promise.resolve({ status: 'unreadable' })),
  isLiveDataOpen: () => true,
}));
// Likewise the copy of a safety backup, deleted on every leave (safety-backup-copy.test.ts).
jest.mock('../../services/backup/expo-safety-backup-copy', () => ({
  finishedLiveSafetyBackups: jest.fn(() => []),
  copyLiveSafetyBackup: jest.fn(() => Promise.resolve(null)),
  discardLiveSafetyBackupCopy: jest.fn(() => Promise.resolve()),
}));
jest.mock('../../modules/stored-file-stat/self-test-menu', () => ({
  registerStoredFileStatSelfTest: jest.fn(),
}));

/**
 * The route files of `app/`, keyed as Expo Router names them. The Home stack is passed as its
 * whole module, so Expo Router also reads its `unstable_settings`.
 */
const ROUTES = {
  _layout: RootLayout,
  '(tabs)/_layout': TabLayout,
  '(tabs)/(home)/_layout': HomeStackLayout,
  '(tabs)/(home)/index': HomeScreen,
  '(tabs)/(home)/property/edit': EditPropertyRoute,
  '(tabs)/(home)/floor/edit': EditFloorsRoute,
  '(tabs)/(home)/floor/new': CreateFloorRoute,
  '(tabs)/(home)/floor/rename': RenameFloorRoute,
  '(tabs)/(home)/room/new': CreateRoomRoute,
  '(tabs)/(home)/room/rename': RenameRoomRoute,
  '(tabs)/(home)/room/[roomId]': RoomDetailScreen,
  '(tabs)/(home)/wall/new': CreateWallRoute,
  '(tabs)/(home)/wall/[wallId]': WallDetailScreen,
  '(tabs)/(home)/wall/overlay': OverlayRoute,
  '(tabs)/(home)/wall/align': AlignRoute,
  '(tabs)/(home)/wall/fine-tune': FineTuneRoute,
  '(tabs)/(home)/photo/[photoId]': PhotoViewerRoute,
  '(tabs)/(home)/photo/edit': EditPhotoRoute,
  '(tabs)/(home)/photo/new': NewPhotoRoute,
  '(tabs)/(home)/photo/markings': PhotoEditorRoute,
  '(tabs)/search': SearchTab,
  '(tabs)/(documents)/_layout': DocumentsStackLayout,
  '(tabs)/(documents)/documents/index': DocumentsTab,
  '(tabs)/(documents)/documents/warranties': WarrantiesRoute,
  '(tabs)/(home,documents)/documents/document/[documentId]': DocumentDetailRoute,
  '(tabs)/(home,documents)/documents/document/new': NewDocumentRoute,
  '(tabs)/(home,documents)/documents/document/edit': EditDocumentRoute,
  '(tabs)/(home,documents)/documents/document/photo': DocumentPhotoRoute,
  '(tabs)/(home,documents)/documents/contact/[contactId]': ContactDetailRoute,
  '(tabs)/(home,documents)/documents/contact/new': CreateContactRoute,
  '(tabs)/(home,documents)/documents/contact/edit': EditContactRoute,
  '(tabs)/(home,documents)/documents/device/[deviceId]': DeviceDetailRoute,
  '(tabs)/(home,documents)/documents/device/new': CreateDeviceRoute,
  '(tabs)/(home,documents)/documents/device/edit': EditDeviceRoute,
  '(tabs)/more/_layout': MoreStackLayout,
  '(tabs)/more/index': MoreTab,
  '(tabs)/more/backup': BackupRoute,
  '(tabs)/more/trash': TrashRoute,
};

describe('navigation', () => {
  it('opens Home at start, with the four tabs of the spec in their order', async () => {
    const router = await renderRouter(ROUTES);

    expect(router.getPathname()).toBe('/');
    expect(screen.getByRole('header', { name: 'Haus Muster' })).toBeOnTheScreen();
    // The German title is the whole accessibility label: no English "tab, 1 of 4" for screen
    // readers. The only other button with a label of its own is the overview's "+ Raum".
    const labels = screen
      .getAllByRole('button')
      .map((button) => button.props.accessibilityLabel)
      .filter((label) => label !== undefined);
    expect(labels).toEqual(['Raum anlegen in Erdgeschoss', 'Home', 'Suche', 'Dokumente', 'Mehr']);
  });

  it('leads a link to the camera to the overview, not to the photo viewer (#297)', async () => {
    const renderedRouter = await renderRouter(ROUTES, { initialUrl: '/photo/new' });

    await waitFor(() => expect(renderedRouter.getPathname()).toBe('/'));
    expect(screen.getByRole('button', { name: 'Foto aufnehmen' })).toBeOnTheScreen();
  });

  it('shows the tab Suche as a placeholder that says the area comes later', async () => {
    await renderRouter(ROUTES);

    await fireEvent.press(screen.getByLabelText('Suche'));

    expect(screen.getByRole('header', { name: 'Suche' })).toBeOnTheScreen();
    expect(
      screen.getByText('Die Suche ist noch in Arbeit und kommt mit einem der nächsten Updates.'),
    ).toBeOnTheScreen();
  });

  it('opens the Documents tab on the documents and reads them again on every return (#471)', async () => {
    const renderedRouter = await renderRouter(ROUTES);

    await fireEvent.press(screen.getByLabelText('Dokumente'));

    expect(renderedRouter.getPathname()).toBe('/documents');
    expect(screen.getByRole('tab', { name: 'Dokumente', selected: true })).toBeOnTheScreen();
    expect(screen.getByLabelText('Rechnung 1, Rechnung, 22.11.2026')).toBeOnTheScreen();
    expect(screen.queryByText('Rechnung 2')).toBeNull();

    // The fake adds a document with every read, as if another screen had saved it.
    await fireEvent.press(screen.getByLabelText('Mehr'));
    await fireEvent.press(screen.getAllByLabelText('Dokumente')[0]!);

    expect(await screen.findByText('Rechnung 2')).toBeOnTheScreen();
  });

  it('leads from the documents over the warranties to a document and back (#480)', async () => {
    const documentId = '01900000-0000-7000-8000-0000000000f1';
    const store = fakeDocumentStore({
      properties: [syntheticProperty(HOUSE_ID, 'Haus Muster')],
      // Long over, so the test does not depend on the day it runs.
      documents: [
        syntheticDocument(documentId, HOUSE_ID, { title: 'Herd', warrantyUntil: '2020-01-31' }),
      ],
    });
    const access = jest.spyOn(dataAccessContext, 'useDataAccess').mockReturnValue(store.access);
    try {
      const renderedRouter = await renderRouter(ROUTES, { initialUrl: '/documents' });

      await fireEvent.press(screen.getByRole('button', { name: 'Garantien anzeigen' }));
      expect(renderedRouter.getPathname()).toBe('/documents/warranties');
      expect(screen.getByRole('header', { name: 'Abgelaufen' })).toBeOnTheScreen();
      await fireEvent.press(screen.getByRole('button', { name: 'Herd, Endete am 31.01.2020' }));
      expect(renderedRouter.getPathname()).toBe(`/documents/document/${documentId}`);
      expect(renderedRouter.getSegments()).toContain('(documents)');

      await act(() => router.back());
      expect(renderedRouter.getPathname()).toBe('/documents/warranties');
      await act(() => router.back());
      expect(renderedRouter.getPathname()).toBe('/documents');
    } finally {
      access.mockRestore();
    }
  });

  it('leads from a document to its room on the Home tab, with the overview below (#475)', async () => {
    const houseId = '01900000-0000-7000-8000-0000000000a1';
    const documentId = '01900000-0000-7000-8000-0000000000f1';
    const documents = [syntheticDocument(documentId, houseId, { roomId: KITCHEN_ID })];
    const store = fakeDocumentStore({
      properties: [syntheticProperty(houseId, 'Haus Muster')],
      floors: [syntheticFloor(GROUND_FLOOR_ID, houseId, 'Erdgeschoss', 0)],
      rooms: [syntheticRoom(KITCHEN_ID, 'Küche', GROUND_FLOOR_ID)],
      documents,
    });
    const access = jest.spyOn(dataAccessContext, 'useDataAccess').mockReturnValue(store.access);
    try {
      const renderedRouter = await renderRouter(ROUTES, {
        initialUrl: `/documents/document/${documentId}`,
      });

      await fireEvent.press(screen.getByRole('button', { name: 'Raum öffnen' }));
      expect(renderedRouter.getPathname()).toBe(`/room/${KITCHEN_ID}`);
      await act(() => router.back());

      expect(renderedRouter.getPathname()).toBe('/');
    } finally {
      access.mockRestore();
    }
  });

  // Through the route's own `liveDevice`: without that wiring the unencrypted copy would stay (#478).
  it.each([
    ['a page on top of it', () => screen.getByRole('button', { name: 'Bearbeiten' })],
    ['another tab', () => screen.getByLabelText('Mehr')],
  ])('deletes the copy of a document when the user leaves its page for %s', async (_name, way) => {
    const houseId = '01900000-0000-7000-8000-0000000000a1';
    const documentId = '01900000-0000-7000-8000-0000000000f1';
    const store = fakeDocumentStore({
      properties: [syntheticProperty(houseId, 'Haus Muster')],
      documents: [syntheticDocument(documentId, houseId)],
    });
    const access = jest.spyOn(dataAccessContext, 'useDataAccess').mockReturnValue(store.access);
    const discard = jest.mocked(discardLiveDocumentCopies).mockClear();
    try {
      const renderedRouter = await renderRouter(ROUTES, {
        initialUrl: `/documents/document/${documentId}`,
      });
      expect(discard).not.toHaveBeenCalled();

      await fireEvent.press(way());

      expect(renderedRouter.getPathname()).not.toBe(`/documents/document/${documentId}`);
      expect(discard).toHaveBeenCalledTimes(1);
    } finally {
      access.mockRestore();
    }
  });

  it.each([
    ['back to the room', () => act(() => router.back()), `/room/${KITCHEN_ID}`],
    ['another tab', () => fireEvent.press(screen.getByLabelText('Mehr')), '/more'],
  ])(
    'deletes the copy of a document opened from its room when the user leaves for %s (#479)',
    async (_name, leave, target) => {
      const start = liveDataAccess();
      if (start.kind !== 'ready') throw new Error('test: the start is not ready');
      const documentId = '01900000-0000-7000-8000-0000000000f1';
      const document = syntheticDocument(documentId, HOUSE_ID, {
        title: 'Rechnung Herd',
        roomId: KITCHEN_ID,
      });
      const repositories = {
        ...start.repositories,
        document: { listByRoom: () => [document], findById: () => document },
      } as unknown as typeof start.repositories;
      const access = jest
        .spyOn(dataAccessContext, 'useDataAccess')
        .mockReturnValue({ ...start, repositories });
      const discard = jest.mocked(discardLiveDocumentCopies).mockClear();
      try {
        const renderedRouter = await renderRouter(ROUTES, { initialUrl: `/room/${KITCHEN_ID}` });
        await fireEvent.press(screen.getByRole('button', { name: /^Rechnung Herd/ }));
        expect(renderedRouter.getPathname()).toBe(`/documents/document/${documentId}`);
        expect(renderedRouter.getSegments()).toContain('(home)');
        expect(discard).not.toHaveBeenCalled();

        await leave();

        expect(renderedRouter.getPathname()).toBe(target);
        expect(discard).toHaveBeenCalledTimes(1);
      } finally {
        access.mockRestore();
      }
    },
  );

  // Page A on the Home tab and page B on the Documents tab stay open under each other's tab (#478).
  it('deletes the copies once per leave with a document open in both tabs, never while one shares', async () => {
    const start = liveDataAccess();
    if (start.kind !== 'ready') throw new Error('test: the start is not ready');
    const idA = '01900000-0000-7000-8000-0000000000f1';
    const idB = '01900000-0000-7000-8000-0000000000f2';
    const a = syntheticDocument(idA, HOUSE_ID, { title: 'Rechnung Herd', roomId: KITCHEN_ID });
    const b = syntheticDocument(idB, HOUSE_ID, { title: 'Rechnung Therme' });
    const repositories = {
      ...start.repositories,
      document: {
        listByRoom: () => [a],
        listByProperty: () => [b],
        findById: (id: string) => (id === idA ? a : b),
      },
    } as unknown as typeof start.repositories;
    jest.spyOn(dataAccessContext, 'useDataAccess').mockReturnValue({ ...start, repositories });
    const alert = spyOnAlert();
    const discard = jest.mocked(discardLiveDocumentCopies).mockClear();
    const copy = { path: '/cache/copy' } as unknown as DocumentCopy;
    const make = jest.mocked(makeLiveDocumentCopy).mockResolvedValue({ ok: true, copy });
    let closeDialog = (): void => undefined;
    const share = jest
      .mocked(shareDocumentCopy)
      .mockImplementation(() => new Promise((resolve) => (closeDialog = resolve)));
    const pageA = `/documents/document/${idA}`;
    const pageB = `/documents/document/${idB}`;
    try {
      const renderedRouter = await renderRouter(ROUTES, { initialUrl: `/room/${KITCHEN_ID}` });
      await fireEvent.press(screen.getByRole('button', { name: /^Rechnung Herd/ }));
      expect(renderedRouter.getPathname()).toBe(pageA);
      expect(discard).not.toHaveBeenCalled();

      await fireEvent.press(screen.getByLabelText('Dokumente'));
      expect(discard).toHaveBeenCalledTimes(1);
      await fireEvent.press(screen.getByRole('button', { name: /^Rechnung Therme/ }));
      expect(renderedRouter.getPathname()).toBe(pageB);

      // B hands its copy over; page A, still mounted, must not delete it meanwhile.
      await fireEvent.press(screen.getByRole('button', { name: 'Dokument teilen' }));
      await alert.press('Teilen');
      expect(make).toHaveBeenCalledWith(b, expect.anything());
      expect(share).toHaveBeenCalledTimes(1);
      expect(discard).toHaveBeenCalledTimes(1);
      await act(async () => {
        closeDialog();
        await Promise.resolve();
      });
      expect(discard).toHaveBeenCalledTimes(1);

      await fireEvent.press(screen.getByLabelText('Home'));
      expect(renderedRouter.getPathname()).toBe(pageA);
      expect(discard).toHaveBeenCalledTimes(2);
      await fireEvent.press(screen.getByLabelText('Dokumente'));
      expect(renderedRouter.getPathname()).toBe(pageB);
      expect(discard).toHaveBeenCalledTimes(3);
    } finally {
      make.mockReset();
      share.mockReset();
      // The data access and the dialog.
      jest.restoreAllMocks();
    }
  });

  it.each([
    ['Home', `/room/${KITCHEN_ID}`],
    ['Documents', '/documents'],
  ])(
    'opens the photo of a document in full view on the %s tab, and closing leads back (#478)',
    async (_tab, from) => {
      const start = liveDataAccess();
      if (start.kind !== 'ready') throw new Error('test: the start is not ready');
      const documentId = '01900000-0000-7000-8000-0000000000f1';
      const document = syntheticDocument(documentId, HOUSE_ID, {
        title: 'Rechnung Herd',
        roomId: KITCHEN_ID,
        filePath: `document/${documentId}.jpg`,
        fileType: 'image',
      });
      const list = () => [document];
      const repositories = {
        ...start.repositories,
        document: { listByRoom: list, listByProperty: list, findById: () => document },
      } as unknown as typeof start.repositories;
      const access = jest
        .spyOn(dataAccessContext, 'useDataAccess')
        .mockReturnValue({ ...start, repositories });
      try {
        const renderedRouter = await renderRouter(ROUTES, { initialUrl: from });
        await fireEvent.press(screen.getByRole('button', { name: /^Rechnung Herd/ }));
        const discard = jest.mocked(discardLiveDocumentCopies).mockClear();
        await fireEvent.press(
          screen.getByRole('button', { name: 'Foto des Dokuments Rechnung Herd' }),
        );

        // Leaving the page for the full view deletes a shared copy too.
        expect(discard).toHaveBeenCalledTimes(1);
        // The static route, not a document with the ID "photo".
        expect(renderedRouter.getPathname()).toBe('/documents/document/photo');
        expect(renderedRouter.getSearchParams()).toMatchObject({ documentId });
        await fireEvent.press(screen.getByRole('button', { name: 'Schließen' }));

        expect(renderedRouter.getPathname()).toBe(`/documents/document/${documentId}`);
      } finally {
        access.mockRestore();
      }
    },
  );

  // A link into the running app, opened while "Mehr" is active and Home was never open (#648).
  it('closes an error page that lies alone in the Home tab on the way to the lists', async () => {
    const store = fakeDocumentStore({ properties: [syntheticProperty(HOUSE_ID, 'Haus Muster')] });
    const access = jest.spyOn(dataAccessContext, 'useDataAccess').mockReturnValue(store.access);
    try {
      const renderedRouter = await renderRouter(ROUTES, { initialUrl: '/more' });
      await act(() => router.navigate(`/documents/document/${MISSING_ID}`));
      expect(renderedRouter.getSegments()).toContain('(home)');
      expect(router.canDismiss()).toBe(false);

      await fireEvent.press(screen.getByRole('button', { name: 'Zurück zur Liste' }));

      expect(renderedRouter.getPathname()).toBe('/documents');
      await act(() => router.back());
      // The overview, not the error page again.
      expect(renderedRouter.getPathname()).toBe('/');
      expect(router.canDismiss()).toBe(false);
    } finally {
      access.mockRestore();
    }
  });

  it('leads from the Documents tab to creating a home, also while Home shows another screen', async () => {
    const access = jest
      .spyOn(dataAccessContext, 'useDataAccess')
      .mockReturnValue(fakeReadAccess({}));
    try {
      const renderedRouter = await renderRouter(ROUTES, { initialUrl: `/room/${MISSING_ID}` });
      await fireEvent.press(screen.getByLabelText('Dokumente'));
      expect(screen.getByRole('header', { name: 'Noch kein Zuhause' })).toBeOnTheScreen();

      await fireEvent.press(screen.getByRole('button', { name: 'Zuhause anlegen' }));

      expect(renderedRouter.getPathname()).toBe('/');
      expect(screen.getByRole('header', { name: 'Zuhause anlegen' })).toBeOnTheScreen();
    } finally {
      access.mockRestore();
    }
  });

  it('keeps a contact form over a tab switch, and asks when the tab leads to its list (#472)', async () => {
    const contactId = '01900000-0000-7000-8000-0000000000d1';
    const store = fakeContactStore({
      properties: [syntheticProperty('01900000-0000-7000-8000-0000000000a1', 'Haus Muster')],
      contacts: [syntheticContact(contactId, 'Muster GmbH')],
    });
    const access = jest.spyOn(dataAccessContext, 'useDataAccess').mockReturnValue(store.access);
    const alert = spyOnAlert();
    try {
      const renderedRouter = await renderRouter(ROUTES, {
        initialUrl: `/documents/contact/edit?contactId=${contactId}`,
      });
      await fireEvent.changeText(screen.getByLabelText('Firma'), 'Muster Holding');

      await fireEvent.press(screen.getByLabelText('Mehr'));
      await fireEvent.press(screen.getAllByLabelText('Dokumente')[0]!);
      expect(alert.shown()).toEqual([]);
      expect(screen.getByLabelText('Firma').props.value).toBe('Muster Holding');

      await fireEvent.press(screen.getAllByLabelText('Dokumente')[0]!);
      // The stack goes to its first screen one frame after the tap.
      await waitFor(() => expect(alert.last().title).toBe('Eingaben verwerfen?'));
      expect(renderedRouter.getPathname()).toBe('/documents/contact/edit');
      await alert.press('Verwerfen');

      expect(renderedRouter.getPathname()).toBe('/documents');
      expect(store.writeCalls()).toBe(0);
    } finally {
      access.mockRestore();
      jest.mocked(Alert.alert).mockRestore();
    }
  });

  it('hands a new contact to the device form below it and keeps that form over a tab switch (#474)', async () => {
    const store = fakeDeviceStore({
      properties: [syntheticProperty('01900000-0000-7000-8000-0000000000a1', 'Haus Muster')],
    });
    const access = jest.spyOn(dataAccessContext, 'useDataAccess').mockReturnValue(store.access);
    try {
      const renderedRouter = await renderRouter(ROUTES, {
        initialUrl: '/documents/device/new?propertyId=01900000-0000-7000-8000-0000000000a1',
      });
      await fireEvent.changeText(screen.getByLabelText('Name'), 'Heizung');
      await fireEvent.press(screen.getByRole('button', { name: 'Eingebaut von: Kein Kontakt' }));
      await fireEvent.press(screen.getByRole('button', { name: 'Neuer Kontakt' }));
      expect(renderedRouter.getPathname()).toBe('/documents/contact/new');
      await fireEvent.press(screen.getByLabelText('Mehr'));
      await fireEvent.press(screen.getAllByLabelText('Dokumente')[0]!);
      await fireEvent.changeText(screen.getByLabelText('Name'), 'Muster GmbH');
      await fireEvent.press(screen.getByRole('radio', { name: 'Heizung' }));
      await fireEvent.press(screen.getByRole('button', { name: 'Speichern' }));

      expect(renderedRouter.getPathname()).toBe('/documents/device/new');
      expect(screen.getByLabelText('Name').props.value).toBe('Heizung');
      expect(
        await screen.findByRole('button', { name: 'Eingebaut von: Muster GmbH, Heizung' }),
      ).toBeOnTheScreen();
    } finally {
      access.mockRestore();
    }
  });

  it('shows the More tab with the entry "Papierkorb" and the note that more comes later', async () => {
    const renderedRouter = await renderRouter(ROUTES);

    await fireEvent.press(screen.getByLabelText('Mehr'));

    expect(renderedRouter.getPathname()).toBe('/more');
    // The title "Mehr" is in the stack's header, which the test navigator does not draw; its
    // options are checked in more-layout.test.tsx.
    expect(screen.getByRole('button', { name: 'Papierkorb' })).toBeOnTheScreen();
    expect(
      screen.getByText(
        'Weitere Funktionen wie Einstellungen und Export sind noch in Arbeit und kommen mit einem der nächsten Updates.',
      ),
    ).toBeOnTheScreen();
  });

  it('opens the trash from the More tab, and back leads to the More tab', async () => {
    const renderedRouter = await renderRouter(ROUTES);
    await fireEvent.press(screen.getByLabelText('Mehr'));

    await fireEvent.press(screen.getByRole('button', { name: 'Papierkorb' }));

    expect(renderedRouter.getPathname()).toBe('/more/trash');
    expect(
      screen.getByLabelText(
        `Raum Abstellraum, 2 Wände, Wird frühestens am ${format.date(1_700_000_000_000 + TRASH_RETENTION_MS)} endgültig gelöscht`,
      ),
    ).toBeOnTheScreen();
    // The route wires "Endgültig löschen" (#178).
    expect(
      screen.getByRole('button', { name: 'Raum Abstellraum endgültig löschen' }),
    ).toBeOnTheScreen();

    await act(() => router.back());

    expect(renderedRouter.getPathname()).toBe('/more');
  });

  it('opens the backup screen from the More tab, wired to the device (#284)', async () => {
    const openUrl = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    const renderedRouter = await renderRouter(ROUTES);
    await fireEvent.press(screen.getByLabelText('Mehr'));

    await fireEvent.press(screen.getByRole('button', { name: 'Backup und Wiederherstellung' }));
    expect(renderedRouter.getPathname()).toBe('/more/backup');
    await fireEvent.press(screen.getByRole('button', { name: 'Backup erstellen' }));

    expect(await screen.findByText('Backup nicht gestartet')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Support kontaktieren' }));
    expect(openUrl).toHaveBeenCalledWith(expect.stringContaining('leftoverCleanupFailed'));

    openUrl.mockRestore();
    await act(() => router.back());
    expect(renderedRouter.getPathname()).toBe('/more');
  });

  it('leads from Home to the backups when the data folder looks unexpected (#342)', async () => {
    // The root layout reads the data access once, at the import, so the failed start is played here.
    const access = jest
      .spyOn(dataAccessContext, 'useDataAccess')
      .mockReturnValue({ kind: 'unavailable', reason: 'data-folder-unexpected' });
    try {
      const renderedRouter = await renderRouter(ROUTES);

      await fireEvent.press(screen.getByRole('button', { name: 'Backups und Support' }));
      expect(renderedRouter.getPathname()).toBe('/more/backup');

      // The More list lies below it, so the tab stays usable.
      await act(() => router.back());
      expect(renderedRouter.getPathname()).toBe('/more');
    } finally {
      access.mockRestore();
    }
  });

  it('keeps the More list below the trash opened by a direct link', async () => {
    const renderedRouter = await renderRouter(ROUTES, { initialUrl: '/more/trash' });

    expect(screen.getByText('Raum Abstellraum')).toBeOnTheScreen();
    expect(router.canGoBack()).toBe(true);

    await act(() => router.back());

    expect(renderedRouter.getPathname()).toBe('/more');
  });

  it('opens the room detail for a known room ID', async () => {
    const router = await renderRouter(ROUTES, { initialUrl: `/room/${KITCHEN_ID}` });

    expect(router.getPathname()).toBe(`/room/${KITCHEN_ID}`);
    expect(screen.getByRole('header', { name: 'Küche' })).toBeOnTheScreen();
  });

  it('keeps the overview below a room opened by a direct link, so back leads to Home', async () => {
    const renderedRouter = await renderRouter(ROUTES, { initialUrl: `/room/${KITCHEN_ID}` });

    expect(router.canGoBack()).toBe(true);

    await act(() => router.back());

    expect(renderedRouter.getPathname()).toBe('/');
    expect(screen.getByRole('header', { name: 'Haus Muster' })).toBeOnTheScreen();
  });

  it('opens the room detail from its tile in the overview, and back leads to the overview', async () => {
    const renderedRouter = await renderRouter(ROUTES);

    await fireEvent.press(screen.getByRole('button', { name: 'Küche' }));

    expect(renderedRouter.getPathname()).toBe(`/room/${KITCHEN_ID}`);
    expect(screen.getByRole('header', { name: 'Küche' })).toBeOnTheScreen();

    await act(() => router.back());

    expect(renderedRouter.getPathname()).toBe('/');
  });

  it('opens the photo editor from the full view, and closing leads back to the photo', async () => {
    const renderedRouter = await renderRouter(ROUTES, {
      initialUrl: `/photo/${NORTH_WALL_PHOTO_ID}`,
    });

    await fireEvent.press(
      screen.getByRole('button', { name: 'Markierungen auf Foto 1 von 1 ansehen' }),
    );

    expect(renderedRouter.getPathname()).toBe('/photo/markings');
    expect(renderedRouter.getSearchParams()).toMatchObject({ photoId: NORTH_WALL_PHOTO_ID });
    expect(screen.getByRole('header', { name: 'Markierungen' })).toBeOnTheScreen();
    expect(screen.getByText('Auf diesem Foto ist noch nichts eingezeichnet.')).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Schließen' }));

    expect(renderedRouter.getPathname()).toBe(`/photo/${NORTH_WALL_PHOTO_ID}`);
  });

  it('opens the overlay of a wall on its static route, never as a wall ID', async () => {
    const renderedRouter = await renderRouter(ROUTES, {
      initialUrl: `/wall/overlay?wallId=${NORTH_WALL_ID}`,
    });

    expect(renderedRouter.getPathname()).toBe('/wall/overlay');
    expect(screen.getByRole('header', { name: 'Nordwand' })).toBeOnTheScreen();
    // The synthetic wall has one photo; the wall detail offers no overlay for it.
    expect(screen.getByRole('header', { name: 'Zu wenige Fotos' })).toBeOnTheScreen();
  });

  it('opens aligning two photos on its static route, with every ID of the link', async () => {
    const renderedRouter = await renderRouter(ROUTES, {
      initialUrl: `/wall/align?wallId=${NORTH_WALL_ID}&baseId=${NORTH_WALL_PHOTO_ID}&overlayId=x`,
    });

    expect(renderedRouter.getPathname()).toBe('/wall/align');
    // The synthetic wall has one photo, so there is no pair to align.
    expect(screen.getByRole('header', { name: 'Fotos nicht gefunden' })).toBeOnTheScreen();
  });

  it('opens fine-tuning an alignment on its static route', async () => {
    const renderedRouter = await renderRouter(ROUTES, {
      initialUrl: `/wall/fine-tune?wallId=${NORTH_WALL_ID}&baseId=${NORTH_WALL_PHOTO_ID}&overlayId=x`,
    });

    expect(renderedRouter.getPathname()).toBe('/wall/fine-tune');
    expect(screen.getByRole('header', { name: 'Fotos nicht gefunden' })).toBeOnTheScreen();
  });

  it('opens the wall detail for a known wall ID', async () => {
    await renderRouter(ROUTES, { initialUrl: `/wall/${NORTH_WALL_ID}` });

    expect(screen.getByRole('header', { name: 'Nordwand' })).toBeOnTheScreen();
  });

  it('opens a tapped wall photo in full view, and closing leads back to the wall', async () => {
    const renderedRouter = await renderRouter(ROUTES, { initialUrl: `/wall/${NORTH_WALL_ID}` });

    await fireEvent.press(screen.getByRole('button', { name: /^Foto vom .*, Rohbau$/ }));

    expect(renderedRouter.getPathname()).toBe(`/photo/${NORTH_WALL_PHOTO_ID}`);
    expect(screen.getByText('Foto 1 von 1')).toBeOnTheScreen();
    expect(screen.getByText('Rohbau')).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Schließen' }));

    expect(renderedRouter.getPathname()).toBe(`/wall/${NORTH_WALL_ID}`);
  });

  it.each([
    ['room', 'Raum nicht gefunden'],
    ['wall', 'Wand nicht gefunden'],
    ['photo', 'Foto nicht gefunden'],
  ])('shows an error for an unknown %s ID, and "Zu Home" leads to Home', async (route, title) => {
    const router = await renderRouter(ROUTES, { initialUrl: `/${route}/${MISSING_ID}` });

    expect(screen.getByRole('header', { name: title })).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Zu Home' }));

    expect(router.getPathname()).toBe('/');
    expect(screen.getByRole('header', { name: 'Haus Muster' })).toBeOnTheScreen();
  });

  it.each([
    ['"Zuhause bearbeiten"', '/', 'Zuhause bearbeiten', '/property/edit'],
    ['"Geschosse bearbeiten"', '/', 'Geschosse bearbeiten', '/floor/edit'],
    [
      '"Umbenennen" of a floor',
      `/floor/edit?propertyId=${HOUSE_ID}`,
      'Erdgeschoss umbenennen',
      '/floor/rename',
    ],
    ['"Umbenennen" of a room', `/room/${KITCHEN_ID}`, 'Umbenennen', '/room/rename'],
    [
      '"Bearbeiten" of a wall photo',
      `/wall/${NORTH_WALL_ID}`,
      /^Foto vom .*, Rohbau, bearbeiten$/,
      '/photo/edit',
    ],
    [
      '"Markierungen" in the wall detail',
      `/wall/${NORTH_WALL_ID}`,
      /^Markierungen auf Foto vom .*, Rohbau, ansehen$/,
      '/photo/markings',
    ],
    [
      '"Markierungen" in the full view',
      `/photo/${NORTH_WALL_PHOTO_ID}`,
      'Markierungen auf Foto 1 von 1 ansehen',
      '/photo/markings',
    ],
  ])(
    'opens one form for a double tap on %s, and another one later (#587)',
    async (_button, initialUrl, name, form) => {
      const renderedRouter = await renderRouter(ROUTES, { initialUrl });
      const start = renderedRouter.getPathname();
      const button = screen.getByRole('button', { name });
      // Both taps before the next render.
      await act(() => {
        button.props.onClick({ stopPropagation: () => undefined });
        button.props.onClick({ stopPropagation: () => undefined });
      });
      expect(renderedRouter.getPathname()).toBe(form);

      // One step back: no second form below the first one.
      await act(() => router.back());
      expect(renderedRouter.getPathname()).toBe(start);

      await fireEvent.press(screen.getByRole('button', { name }));
      expect(renderedRouter.getPathname()).toBe(form);
    },
  );

  describe('a double tap on a button that creates something (#591)', () => {
    const ON_GROUND = 'Raum anlegen in Erdgeschoss';
    const ON_UPPER = 'Raum anlegen in Obergeschoss';
    const properties = [syntheticProperty(HOUSE_ID, 'Haus Muster')];
    const empty = fakeReadAccess({ properties });
    const twoFloors = fakeRoomStore({
      properties,
      floors: [
        syntheticFloor(GROUND_FLOOR_ID, HOUSE_ID, 'Erdgeschoss', 0),
        syntheticFloor('01900000-0000-7000-8000-0000000000b2', HOUSE_ID, 'Obergeschoss', 1),
      ],
    }).access;
    const editFloors = `/floor/edit?propertyId=${HOUSE_ID}`;

    // Without data of its own (null), a case uses the start of this file.
    it.each([
      ['the first floor', empty, '/', null, 'Geschoss anlegen', null, '/floor/new'],
      ['a further floor', null, '/', null, 'Geschoss anlegen', null, '/floor/new'],
      ['a room', null, '/', null, ON_GROUND, null, '/room/new'],
      ['rooms on two floors', twoFloors, '/', null, ON_GROUND, ON_UPPER, '/room/new'],
      ['a floor in the list', null, editFloors, null, 'Geschoss anlegen', null, '/floor/new'],
      ['a wall', null, `/room/${KITCHEN_ID}`, null, 'Wand anlegen', null, '/wall/new'],
      [
        'a document',
        empty,
        '/documents',
        null,
        'Dokument hinzufügen',
        null,
        '/documents/document/new',
      ],
      [
        'the warranties, not for a new document as well',
        empty,
        '/documents',
        null,
        'Garantien anzeigen',
        'Dokument hinzufügen',
        '/documents/warranties',
      ],
      ['a device', empty, '/documents', 'Geräte', 'Gerät anlegen', null, '/documents/device/new'],
      [
        'a contact',
        empty,
        '/documents',
        'Kontakte',
        'Kontakt anlegen',
        null,
        '/documents/contact/new',
      ],
    ])(
      'opens one form for %s, and another one later',
      async (_what, data, initialUrl, section, first, second, form) => {
        const access = jest.spyOn(dataAccessContext, 'useDataAccess');
        if (data !== null) access.mockReturnValue(data);
        try {
          const renderedRouter = await renderRouter(ROUTES, { initialUrl });
          const start = renderedRouter.getPathname();
          if (section !== null) await fireEvent.press(screen.getByRole('tab', { name: section }));
          const firstButton = screen.getByRole('button', { name: first });
          const secondButton = screen.getByRole('button', { name: second ?? first });
          // Both taps before the next render.
          await act(() => {
            firstButton.props.onClick({ stopPropagation: () => undefined });
            secondButton.props.onClick({ stopPropagation: () => undefined });
          });
          expect(renderedRouter.getPathname()).toBe(form);

          // One step back: no second form below the first one.
          await act(() => router.back());
          expect(renderedRouter.getPathname()).toBe(start);

          await fireEvent.press(screen.getByRole('button', { name: first }));
          expect(renderedRouter.getPathname()).toBe(form);
        } finally {
          access.mockRestore();
        }
      },
    );

    it('opens the one form of Home for "Zuhause anlegen" in the Documents tab', async () => {
      const access = jest
        .spyOn(dataAccessContext, 'useDataAccess')
        .mockReturnValue(fakeReadAccess({}));
      try {
        const renderedRouter = await renderRouter(ROUTES, { initialUrl: '/documents' });
        const button = screen.getByRole('button', { name: 'Zuhause anlegen' });
        await act(() => {
          button.props.onClick({ stopPropagation: () => undefined });
          button.props.onClick({ stopPropagation: () => undefined });
        });
        expect(renderedRouter.getPathname()).toBe('/');

        expect(screen.getByRole('header', { name: 'Zuhause anlegen' })).toBeOnTheScreen();
        // No lock needed: the form is Home's first screen, and nothing lies below it.
        expect(router.canGoBack()).toBe(false);
      } finally {
        access.mockRestore();
      }
    });
  });

  it('opens "Raum anlegen" for a floor ID, not the room detail of an ID "new"', async () => {
    const renderedRouter = await renderRouter(ROUTES, {
      initialUrl: `/room/new?floorId=${GROUND_FLOOR_ID}`,
    });

    expect(renderedRouter.getPathname()).toBe('/room/new');
    expect(screen.getByText(/^Neuer Raum in Erdgeschoss\./)).toBeOnTheScreen();
    expect(router.canGoBack()).toBe(true);
  });

  it('creates a room with one tap on a suggestion and shows it in the overview at once', async () => {
    const renderedRouter = await renderRouter(ROUTES);
    expect(screen.queryByRole('button', { name: 'Bad' })).toBeNull();

    await fireEvent.press(screen.getByRole('button', { name: 'Raum anlegen in Erdgeschoss' }));
    expect(renderedRouter.getPathname()).toBe('/room/new');

    await fireEvent.press(screen.getByRole('button', { name: 'Bad' }));

    // Back on the overview, which read again on its return: no restart needed.
    expect(renderedRouter.getPathname()).toBe('/');
    expect(await screen.findByRole('button', { name: 'Bad' })).toBeOnTheScreen();
  });

  it('renames a room from its detail, which then shows the new name', async () => {
    const renderedRouter = await renderRouter(ROUTES, { initialUrl: `/room/${GUEST_ROOM_ID}` });

    await fireEvent.press(screen.getByRole('button', { name: 'Umbenennen' }));
    expect(renderedRouter.getPathname()).toBe('/room/rename');
    expect(screen.getByLabelText('Name').props.value).toBe('Gästezimmer');

    await fireEvent.changeText(screen.getByLabelText('Name'), 'Büro');
    await fireEvent.press(screen.getByRole('button', { name: 'Speichern' }));

    expect(renderedRouter.getPathname()).toBe(`/room/${GUEST_ROOM_ID}`);
    expect(await screen.findByRole('header', { name: 'Büro' })).toBeOnTheScreen();
  });

  it('creates the wall "Nordwand" from the room detail, which shows it at once (acceptance 1)', async () => {
    const renderedRouter = await renderRouter(ROUTES, { initialUrl: `/room/${GUEST_ROOM_ID}` });
    expect(screen.queryByRole('button', { name: 'Nordwand, noch keine Fotos' })).toBeNull();

    await fireEvent.press(screen.getByRole('button', { name: 'Wand anlegen' }));
    expect(renderedRouter.getPathname()).toBe('/wall/new');
    expect(screen.getByText(/^Neue Wand in /)).toBeOnTheScreen();

    await fireEvent.changeText(screen.getByLabelText('Name'), 'Nordwand');
    await fireEvent.press(screen.getByRole('button', { name: 'Wand anlegen' }));

    // Back on the room detail, which read again on its return: no restart needed.
    expect(renderedRouter.getPathname()).toBe(`/room/${GUEST_ROOM_ID}`);
    await fireEvent.press(
      await screen.findByRole('button', { name: 'Nordwand, noch keine Fotos' }),
    );
    // The new wall's detail, not the kitchen's "Nordwand": the same name, another wall.
    expect(renderedRouter.getPathname()).toMatch(/^\/wall\/[0-9a-f-]{36}$/);
    expect(renderedRouter.getPathname()).not.toBe(`/wall/${NORTH_WALL_ID}`);
    expect(screen.getByRole('header', { name: 'Nordwand' })).toBeOnTheScreen();
  });

  it('opens "Wand anlegen" for a room ID, not the wall detail of an ID "new"', async () => {
    const renderedRouter = await renderRouter(ROUTES, {
      initialUrl: `/wall/new?roomId=${KITCHEN_ID}`,
    });

    expect(renderedRouter.getPathname()).toBe('/wall/new');
    expect(screen.getByText(/^Neue Wand in Küche\./)).toBeOnTheScreen();
    expect(router.canGoBack()).toBe(true);
  });

  it('creates a floor from the overview, which shows it at the end at once', async () => {
    const renderedRouter = await renderRouter(ROUTES);

    await fireEvent.press(screen.getByRole('button', { name: 'Geschoss anlegen' }));
    expect(renderedRouter.getPathname()).toBe('/floor/new');
    expect(screen.getByText(/^Neues Geschoss in Haus Muster\./)).toBeOnTheScreen();

    await fireEvent.changeText(screen.getByLabelText('Name'), 'Keller');
    await fireEvent.press(screen.getByRole('button', { name: 'Geschoss anlegen' }));

    // Back on the overview, which read again on its return: no restart needed.
    expect(renderedRouter.getPathname()).toBe('/');
    expect(await screen.findByRole('header', { name: 'Keller' })).toBeOnTheScreen();
    expect(screen.getAllByRole('header').map((header) => header.props.children)).toEqual([
      'Haus Muster',
      'Erdgeschoss',
      'Keller',
    ]);
  });

  it('sorts and renames floors in "Geschosse bearbeiten", and the overview shows the result', async () => {
    const renderedRouter = await renderRouter(ROUTES);

    await fireEvent.press(screen.getByRole('button', { name: 'Geschosse bearbeiten' }));
    expect(renderedRouter.getPathname()).toBe('/floor/edit');

    await fireEvent.press(screen.getByRole('button', { name: 'Keller nach oben verschieben' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Keller umbenennen' }));
    expect(renderedRouter.getPathname()).toBe('/floor/rename');
    expect(screen.getByLabelText('Name').props.value).toBe('Keller');

    await fireEvent.changeText(screen.getByLabelText('Name'), 'Untergeschoss');
    await fireEvent.press(screen.getByRole('button', { name: 'Speichern' }));

    // Back on "Geschosse bearbeiten", which read again on its return.
    expect(renderedRouter.getPathname()).toBe('/floor/edit');
    expect(await screen.findByRole('header', { name: 'Untergeschoss' })).toBeOnTheScreen();

    await act(() => router.back());

    expect(renderedRouter.getPathname()).toBe('/');
    expect(await screen.findByRole('header', { name: 'Untergeschoss' })).toBeOnTheScreen();
    expect(screen.getAllByRole('header').map((header) => header.props.children)).toEqual([
      'Haus Muster',
      'Untergeschoss',
      'Erdgeschoss',
    ]);
  });

  it('shows an error for an unknown property ID, and "Zu Home" leads to Home', async () => {
    const renderedRouter = await renderRouter(ROUTES, {
      initialUrl: `/property/edit?propertyId=${MISSING_ID}`,
    });

    expect(screen.getByRole('header', { name: 'Zuhause nicht gefunden' })).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Zu Home' }));

    expect(renderedRouter.getPathname()).toBe('/');
    expect(screen.getByRole('header', { name: 'Haus Muster' })).toBeOnTheScreen();
  });

  // The data is renewed after a restore, the repair of one, or a retry of the start (#506). The cover
  // over a running restore is tested in restore-cover.test.tsx.
  describe('when the data is renewed', () => {
    /** The access the root layout hands out from now on. Every call holds a new start. */
    const renewWith = (access: DataAccess) =>
      act(async () => {
        const status: DatabaseStatus = {
          kind: 'failed',
          reason: 'rollback-failed',
          restartRequired: false,
          storageFull: false,
          bytesNeeded: null,
        };
        renewDataAccess(status, () => access);
        // A navigator that is unmounted may drop its state a moment later.
        await jest.advanceTimersByTimeAsync(100);
      });

    /** The data of a backup: the same home, with or without the floor of the open form. */
    const restoredData = ({ hasFloor }: { readonly hasFloor: boolean }) => {
      const store = fakeRoomStore({
        properties: [syntheticProperty(HOUSE_ID, 'Haus aus dem Backup')],
        floors: hasFloor ? [syntheticFloor(GROUND_FLOOR_ID, HOUSE_ID, 'Erdgeschoss', 0)] : [],
      });
      const repositories = {
        ...store.access.repositories,
        trash: fakeTrashList([]).repository,
      } as unknown as typeof store.access.repositories;
      return { ...store, access: { ...store.access, repositories } };
    };

    /** A form with input on the Home tab, then the trash on the More tab. */
    const openFormThenTrash = async () => {
      const app = await renderRouter(ROUTES);
      await fireEvent.press(screen.getByRole('button', { name: 'Raum anlegen in Erdgeschoss' }));
      await fireEvent.changeText(screen.getByLabelText('Eigener Name'), 'Hobbyraum');
      await fireEvent.press(screen.getByLabelText('Mehr'));
      await fireEvent.press(screen.getByRole('button', { name: 'Papierkorb' }));
      expect(app.getPathname()).toBe('/more/trash');
      expect(screen.getByText('Raum Abstellraum')).toBeOnTheScreen();
      return app;
    };

    afterEach(() => {
      // Later tests start with the data of the file again.
      globalThis.__nordbriseHeimroDataAccess = undefined;
    });

    it('stays on the open screen with the new data, and back leads to the list below it', async () => {
      const app = await openFormThenTrash();

      await renewWith(restoredData({ hasFloor: true }).access);

      expect(app.getPathname()).toBe('/more/trash');
      expect(screen.getByRole('button', { name: 'Mehr', selected: true })).toBeOnTheScreen();
      expect(screen.queryByText('Raum Abstellraum')).toBeNull();
      expect(router.canGoBack()).toBe(true);
      await act(() => router.back());
      expect(app.getPathname()).toBe('/more');
      expect(screen.getByRole('button', { name: 'Papierkorb' })).toBeOnTheScreen();
    });

    it('keeps the form open on the Home tab without its input, with the overview below', async () => {
      const app = await openFormThenTrash();
      const restored = restoredData({ hasFloor: true });
      await renewWith(restored.access);

      await fireEvent.press(screen.getByLabelText('Home'));

      expect(app.getPathname()).toBe('/room/new');
      expect(app.getSearchParams()).toMatchObject({ floorId: GROUND_FLOOR_ID });
      expect(screen.getByLabelText('Eigener Name').props.value).toBe('');
      await act(() => router.back());
      expect(app.getPathname()).toBe('/');
      expect(screen.getByRole('header', { name: 'Haus aus dem Backup' })).toBeOnTheScreen();
      expect(restored.createCalls).toEqual([]);
    });

    it('leads to Home from a form whose floor is not in the new data', async () => {
      const app = await openFormThenTrash();
      await renewWith(restoredData({ hasFloor: false }).access);

      await fireEvent.press(screen.getByLabelText('Home'));

      expect(app.getPathname()).toBe('/room/new');
      expect(screen.getByRole('header', { name: 'Geschoss nicht gefunden' })).toBeOnTheScreen();
      await fireEvent.press(screen.getByRole('button', { name: 'Zu Home' }));
      expect(app.getPathname()).toBe('/');
      expect(screen.getByRole('header', { name: 'Haus aus dem Backup' })).toBeOnTheScreen();
      expect(router.canGoBack()).toBe(false);
    });

    it('no longer asks about the input of a form that the renewal dropped', async () => {
      const data = {
        properties: [syntheticProperty(HOUSE_ID, 'Haus Muster')],
        floors: [syntheticFloor(GROUND_FLOOR_ID, HOUSE_ID, 'Erdgeschoss', 0)],
        rooms: [syntheticRoom(KITCHEN_ID, 'Küche', GROUND_FLOOR_ID)],
      };
      const alert = spyOnAlert();
      try {
        const app = await renderRouter(ROUTES);
        await renewWith(fakeDeviceStore(data).access);
        await act(() =>
          router.push(`/documents/device/new?propertyId=${HOUSE_ID}&roomId=${KITCHEN_ID}`),
        );
        await fireEvent.changeText(screen.getByLabelText('Name'), 'Heizung');
        // With this input, leaving asks.
        await act(() => router.back());
        expect(alert.last().title).toBe('Eingaben verwerfen?');
        await alert.press('Weiter bearbeiten');
        await fireEvent.press(screen.getByLabelText('Mehr'));

        const restored = fakeDeviceStore(data);
        await renewWith(restored.access);
        await fireEvent.press(screen.getByLabelText('Home'));

        expect(app.getPathname()).toBe('/documents/device/new');
        expect(screen.getByLabelText('Name').props.value).toBe('');
        await act(() => router.back());
        expect(app.getPathname()).toBe('/');
        expect(alert.shown()).toHaveLength(1);
        expect(restored.writeCalls()).toBe(0);
      } finally {
        jest.mocked(Alert.alert).mockRestore();
      }
    });

    it('leads to the overview with a second tap on the tab Home', async () => {
      const app = await openFormThenTrash();
      await renewWith(restoredData({ hasFloor: false }).access);

      await fireEvent.press(screen.getByLabelText('Home'));
      await fireEvent.press(screen.getByLabelText('Home'));

      // The stack goes to its first screen one frame after the tap.
      await waitFor(() => expect(app.getPathname()).toBe('/'));
      expect(screen.getByRole('header', { name: 'Haus aus dem Backup' })).toBeOnTheScreen();
    });
  });

  // Near the end: it changes the stored note and stage of the wall photo for the rest of the file.
  it('edits a wall photo from the wall detail, which then shows it in its new stage', async () => {
    const renderedRouter = await renderRouter(ROUTES, { initialUrl: `/wall/${NORTH_WALL_ID}` });
    expect(screen.getByRole('header', { name: 'Rohbau, 1 Foto' })).toBeOnTheScreen();

    await fireEvent.press(
      screen.getByRole('button', { name: /^Foto vom .*, Rohbau, bearbeiten$/ }),
    );
    expect(renderedRouter.getPathname()).toBe('/photo/edit');
    expect(renderedRouter.getSearchParams()).toMatchObject({ photoId: NORTH_WALL_PHOTO_ID });

    await fireEvent.changeText(screen.getByLabelText('Notiz (freiwillig)'), 'Kabel verputzt');
    await fireEvent.press(screen.getByRole('radio', { name: 'Fertig' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Speichern' }));

    // Back on the wall detail, which read again on its return: the shell group is gone.
    expect(renderedRouter.getPathname()).toBe(`/wall/${NORTH_WALL_ID}`);
    expect(await screen.findByRole('header', { name: 'Fertig, 1 Foto' })).toBeOnTheScreen();
    expect(screen.queryByRole('header', { name: 'Rohbau, 1 Foto' })).toBeNull();
    expect(screen.getByText('Kabel verputzt')).toBeOnTheScreen();
  });

  // Last: it changes the stored name for the rest of the file.
  it('edits the property from the overview, which then shows the new name without a restart', async () => {
    const renderedRouter = await renderRouter(ROUTES);

    await fireEvent.press(screen.getByRole('button', { name: 'Zuhause bearbeiten' }));
    expect(renderedRouter.getPathname()).toBe('/property/edit');
    expect(screen.getByLabelText('Name').props.value).toBe('Haus Muster');

    await fireEvent.changeText(screen.getByLabelText('Name'), 'Haus am See');
    await fireEvent.press(screen.getByRole('button', { name: 'Speichern' }));

    // Back on the overview, which read again on its return.
    expect(renderedRouter.getPathname()).toBe('/');
    expect(await screen.findByRole('header', { name: 'Haus am See' })).toBeOnTheScreen();
  });
});
