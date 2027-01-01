// "Dokument hinzufügen" (#476) in Expo Router's real tabs and stack: the camera, the picker and the
// pipeline are scripted, the save is the real `openNewDocumentSave` over fake files, with the app's
// kind of open-save guard and capture lock. What every capture shares is tested on the wall page
// (`photo-capture.test.tsx`, `camera-step.test.tsx`). Synthetic data only.
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  DatabaseError,
  STORAGE_RESERVE_BYTES,
  type DocumentRepository,
  type EntityId,
} from '@nordbrise/home-core';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { act, fireEvent, renderRouter, screen, waitFor } from 'expo-router/testing-library';
import { AccessibilityInfo, Platform, Text } from 'react-native';

import TabLayout from '../../../app/(tabs)/_layout';
import DocumentsTab from '../../../app/(tabs)/(documents)/documents/index';
import CreateContactRoute from '../../../app/(tabs)/(home,documents)/documents/contact/new';
import CreateDeviceRoute from '../../../app/(tabs)/(home,documents)/documents/device/new';
import { stripAndVerifyJpeg } from '../../../domain/photos/verified-jpeg';
import {
  NewDocumentScreen,
  type NewDocumentService,
} from '../../../features/documents/new-document-screen';
import { DataAccessProvider } from '../../../services/data-access/data-access-context';
import {
  RestartRequiredError,
  WritesBlockedError,
} from '../../../services/data-access/guarded-repositories';
import { pickPdf as pickPdfWith } from '../../../services/documents/picked-pdf';
import { openNewDocumentSave } from '../../../services/documents/save-new-document';
import { verifyPickedPdf } from '../../../services/documents/verified-pdf';
import type { FilePick } from '../../../services/files/expo-document-picker';
import { createFileSaveGuard } from '../../../services/files/file-save-guard';
import { createPickedCopies } from '../../../services/files/picked-copies';
import { createCaptureLock } from '../../../services/photos/capture-lock';
import type { PhotoProcessingResult } from '../../../services/photos/photo-pipeline';
import type { PickedPhoto } from '../../../services/photos/pick-photo';
import { spyOnAlert, type AlertSpy } from '../../../test-support/alert-spy';
import { cameraGetsReady, takePicture } from '../../../test-support/fake-camera-view';
import { fakeDocumentStore } from '../../../test-support/fake-document-store';
import { createFakeFileStat, type FakeFileStat } from '../../../test-support/fake-file-stat';
import { createFakeFileSync } from '../../../test-support/fake-file-sync';
import {
  CACHE,
  fakePdfFiles,
  PDF_TEXT,
  PICKED_PDF_PATH,
} from '../../../test-support/fake-picked-pdf';
import {
  syntheticContact,
  syntheticDevice,
  syntheticFloor,
  syntheticProperty,
  syntheticRoom,
} from '../../../test-support/fake-read-access';
import { createFakeStoredFileWrites } from '../../../test-support/fake-stored-file-writes';
import { syntheticJpeg } from '../../../test-support/synthetic-jpeg';

jest.mock('expo-camera', () => ({
  CameraView: jest.requireActual<typeof import('../../../test-support/fake-camera-view')>(
    '../../../test-support/fake-camera-view',
  ).FakeCameraView,
}));

/** The listeners of Android's back button; the newest is asked first. */
const mockBackListeners: (() => boolean | null | undefined)[] = [];

// The tests run as iOS, where React Native's own `BackHandler` does nothing.
jest.mock('react-native/Libraries/Utilities/BackHandler', () => ({
  __esModule: true,
  default: {
    exitApp: () => undefined,
    addEventListener: (_event: string, listener: () => boolean | null | undefined) => {
      mockBackListeners.push(listener);
      return {
        remove: () => {
          mockBackListeners.splice(mockBackListeners.indexOf(listener), 1);
        },
      };
    },
  },
}));

const HOUSE_ID = '019a0000-0000-7000-8000-0000000000a1';
const FLOOR_ID = '019a0000-0000-7000-8000-0000000000a2';
const ROOM_ID = '019a0000-0000-7000-8000-0000000000a3';
const OTHER_ROOM_ID = '019a0000-0000-7000-8000-0000000000a4';
const CONTACT_ID = '019a0000-0000-7000-8000-0000000000a5';
const DEVICE_ID = '019a0000-0000-7000-8000-0000000000a6';
const DATA = '/doc/data';
const PAGE = '/documents/document/new';
const SECRET = 'file:///cache/ImagePicker/IMG_0815.heic';
const PREVIEW = 'Foto des Dokuments';

const CHECKED = stripAndVerifyJpeg(syntheticJpeg({ width: 12, height: 9 }), {
  widthPx: 12,
  heightPx: 9,
});
if (!CHECKED.ok) throw new Error('synthetic JPEG did not verify');
const { jpeg: JPEG } = CHECKED;
const PROCESSED: PhotoProcessingResult = {
  ok: true,
  photo: { jpeg: JPEG, takenAt: 1_763_812_800_000 },
};
const IMAGE = {
  source: 'gallery',
  uri: SECRET,
  mimeType: 'image/heic',
  exif: { Orientation: 1, DateTimeOriginal: '2020:01:02 03:04:05' },
} as const;
const PICKED: PickedPhoto = { kind: 'picked', image: IMAGE };
const COMMIT_FAILED = new DatabaseError({
  code: 'write-failed',
  step: 'commit',
  reason: 'error',
  entity: null,
});

/** A promise the test settles. */
function held<T>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

/** The pick of a PDF with the real check and the real set of copies, over the files of `tree`. */
function fakePdfPicks(tree: FakeFileStat) {
  const folder = `${CACHE}/DocumentPicker/`;
  const names = (): string[] =>
    tree
      .snapshot()
      .filter(([path]) => path.startsWith(folder))
      .map(([path]) => path.slice(folder.length));
  const copies = createPickedCopies({
    files: () => ({
      cacheDirectory: CACHE,
      fileStat: tree,
      list: names,
      removeFile: (path) => tree.remove(path),
    }),
    reportError: (error) => {
      throw error;
    },
  });
  /** What the dialog answers next: the text of the picked file, or the end of a pick without one. */
  const dialog: { next: string | FilePick; opened: number } = { next: PDF_TEXT, opened: 0 };
  /** Where the copy that was picked last lies. */
  const lastPath = (): string => PICKED_PDF_PATH.replace('961', `96${dialog.opened}`);
  const pickFile = async (): Promise<FilePick> => {
    dialog.opened += 1;
    const { next } = dialog;
    if (typeof next !== 'string') return next;
    const copy = await copies.pick(async () => {
      tree.addTextFile(lastPath(), next);
      return lastPath();
    });
    return copy === null ? { kind: 'cancelled' } : { kind: 'picked', copy };
  };
  const pickPdf = jest.fn<NewDocumentService['pickPdf']>((isWanted) =>
    pickPdfWith(isWanted, {
      pickFile,
      check: (copy) => verifyPickedPdf({ ...fakePdfFiles(tree), fileStat: tree }, copy),
    }),
  );
  return { dialog, lastPath, copies: names, pickPdf };
}

function setUp(over: Partial<NewDocumentService> = {}) {
  const tree = createFakeFileStat();
  tree.addDirectory(`${DATA}/files`);
  const pdf = fakePdfPicks(tree);
  const writes = createFakeStoredFileWrites(tree);
  const sync = createFakeFileSync();
  const guard = createFileSaveGuard();
  const lock = createCaptureLock();
  const store = fakeDocumentStore({
    properties: [syntheticProperty(HOUSE_ID, 'Haus')],
    floors: [syntheticFloor(FLOOR_ID, HOUSE_ID, 'Keller', 0)],
    rooms: [
      syntheticRoom(ROOM_ID, 'Heizraum', FLOOR_ID),
      syntheticRoom(OTHER_ROOM_ID, 'Flur', FLOOR_ID),
    ],
    contacts: [syntheticContact(CONTACT_ID, 'Erika Beispiel', { company: 'Muster GmbH' })],
    devices: [syntheticDevice(DEVICE_ID, HOUSE_ID, 'Therme', ROOM_ID)],
  });
  let ids = 0;
  const newId = (): EntityId => {
    ids += 1;
    return `019a0000-0000-7000-8000-${String(ids).padStart(12, '0')}`;
  };
  const access = { ...store.access, newId };
  const space = { free: STORAGE_RESERVE_BYTES };
  const permission = { is: 'granted' as 'granted' | 'denied' };
  const pick = jest.fn<NewDocumentService['pick']>().mockResolvedValue(PICKED);
  const process = jest.fn<NewDocumentService['process']>().mockResolvedValue(PROCESSED);
  const service: NewDocumentService = {
    pick,
    camera: {
      readPermission: () => Promise.resolve(permission.is),
      requestPermission: () => Promise.resolve(permission.is),
      openAppSettings: () => Promise.resolve(true),
      freeStorage: () => space.free,
      mayShoot: () => Promise.resolve(),
    },
    process,
    discard: () => Promise.resolve(),
    contactSupport: () => Promise.resolve(null),
    openSave: (request, from) =>
      openNewDocumentSave(request, {
        guard,
        lock,
        files: {
          dataDirectory: DATA,
          loadFileStat: () => tree,
          loadFileSync: () => sync,
          writes,
        },
        availableDiskSpace: () => space.free,
        documents: from.repositories.document,
        pdfFiles: fakePdfFiles(tree),
        newId: from.newId,
      }),
    pickPdf: pdf.pickPdf,
    openStorageSettings: null,
    seenAppErrors: new Set(),
    ...over,
  };
  return {
    pdf,
    access,
    store,
    service,
    pick,
    process,
    tree,
    writes,
    sync,
    guard,
    lock,
    space,
    permission,
  };
}

type Setup = ReturnType<typeof setUp>;

/**
 * The page on top of the list of documents, as "+ Dokument" opens it; "Mehr" is another tab. With
 * `roomId` as "+ Dokument" of a room opens it.
 */
async function openPage({ access, service }: Setup, roomId?: string) {
  function Layout() {
    return (
      <DataAccessProvider value={access}>
        <TabLayout />
      </DataAccessProvider>
    );
  }
  function NewDocumentRoute() {
    const params = useLocalSearchParams<{ propertyId: string; roomId?: string }>();
    return <NewDocumentScreen {...params} service={service} />;
  }
  const view = await renderRouter(
    {
      _layout: Layout,
      '(home)/index': () => <Text>Übersicht</Text>,
      search: () => <Text>Suche</Text>,
      '(documents)/_layout': {
        unstable_settings: { anchor: 'documents/index' },
        default: () => <Stack />,
      },
      '(documents)/documents/index': DocumentsTab,
      '(documents)/documents/document/new': NewDocumentRoute,
      '(documents)/documents/contact/new': CreateContactRoute,
      '(documents)/documents/device/new': CreateDeviceRoute,
      more: () => <Text>Mehr-Seite</Text>,
    },
    { initialUrl: '/documents' },
  );
  if (roomId === undefined) await press('Dokument hinzufügen');
  else {
    const params = { propertyId: HOUSE_ID, roomId };
    await act(() => router.push({ pathname: PAGE, params }));
  }
  return view;
}

const button = (name: string | RegExp) => screen.getByRole('button', { name });
const noButton = (name: string) => screen.queryByRole('button', { name }) === null;
const press = async (name: string | RegExp) => {
  await fireEvent.press(button(name));
};
const type = (label: string, text: string) =>
  fireEvent.changeText(screen.getByLabelText(label), text);
const valueOf = (label: string): unknown => screen.getByLabelText(label).props.value;
/** Opens the list of the field that shows `now` and chooses `name`. */
const choose = async (now: string, name: string | RegExp) => {
  await press(now);
  await fireEvent.press(screen.getByRole('radio', { name }));
};

/** Picks a photo and waits for the form. */
async function openForm(setup: Setup, title = 'Rechnung Therme') {
  const view = await openPage(setup);
  await press('Foto aus der Galerie');
  expect(await screen.findByRole('image', { name: PREVIEW })).toBeOnTheScreen();
  if (title !== '') await type('Titel', title);
  return view;
}

/** Presses `name` twice before React draws again, so the button is still there for the second. */
async function doubleTap(name: string): Promise<void> {
  const tap = button(name).props.onClick as (event: object) => void;
  await act(async () => {
    tap({});
    tap({});
    await Promise.resolve();
  });
}

async function pressBack(): Promise<void> {
  await act(async () => {
    expect([...mockBackListeners].reverse().some((listener) => listener() === true)).toBe(true);
    await Promise.resolve();
  });
}

/** On the open tab, the stack goes to its first screen a frame after the tap. */
async function tapDocumentsTab(): Promise<void> {
  await press('Dokumente');
  // `renderRouter` runs on Jest's fake timers.
  await act(async () => {
    await jest.advanceTimersByTimeAsync(50);
  });
}

/** Waits until the list, which reads again, shows the document. */
const findInList = (name: RegExp = /^Rechnung Therme, /) => screen.findByRole('button', { name });
const saveFailed = (title: string) => screen.findByRole('header', { name: title });
/** Every text on the screen, for what no message may hold. */
const shownText = (): string =>
  screen
    .getAllByText(/./)
    .flatMap(({ children }) => children.filter((child) => typeof child === 'string'))
    .join(' | ');
const saveOpen = { started: false, reason: 'save-open' };
const restoreMayStart = ({ guard }: Setup): boolean => {
  const { started } = guard.startRestore();
  if (started) guard.finishRestore();
  return started;
};

let alert: AlertSpy;

beforeEach(() => {
  mockBackListeners.length = 0;
  alert = spyOnAlert();
  jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('"+ Dokument" of a room (#479)', () => {
  it.each([
    ['a photo', 'Foto aus der Galerie'],
    ['a PDF', 'PDF auswählen'],
  ])('stores %s in the room, which the form starts with', async (_what, way) => {
    const setup = setUp();
    // Room for the PDF as well.
    setup.space.free *= 2;
    await openPage(setup, ROOM_ID);
    await press(way);
    await screen.findByLabelText('Titel');
    await type('Titel', 'Rechnung Therme');

    expect(button('Raum: Heizraum, Keller')).toBeOnTheScreen();
    await press('Speichern');

    await findInList();
    expect(setup.store.documents()).toMatchObject([{ propertyId: HOUSE_ID, roomId: ROOM_ID }]);
  });

  it('lets the user choose another room', async () => {
    const setup = setUp();
    await openPage(setup, ROOM_ID);
    await press('Foto aus der Galerie');
    await screen.findByLabelText('Titel');
    await type('Titel', 'Rechnung Therme');

    await choose('Raum: Heizraum, Keller', /^Flur/);
    await press('Speichern');

    await findInList();
    expect(setup.store.documents()).toMatchObject([{ roomId: OTHER_ROOM_ID }]);
  });

  it('starts "Neues Gerät" with the room, so the document stays in it', async () => {
    const setup = setUp();
    await openPage(setup, ROOM_ID);
    await press('Foto aus der Galerie');
    await screen.findByLabelText('Titel');
    await press('Gerät: Kein Gerät');
    await press('Neues Gerät');

    expect(button('Raum: Heizraum, Keller')).toBeOnTheScreen();
    await type('Name', 'Pumpe');
    await press('Speichern');

    expect(await screen.findByRole('button', { name: /^Gerät: Pumpe/ })).toBeOnTheScreen();
    expect(button('Raum: Heizraum, Keller')).toBeOnTheScreen();
  });

  it('starts without a room when the one of the route is gone', async () => {
    const setup = setUp();
    setup.store.linked.remove('room', ROOM_ID);
    await openPage(setup, ROOM_ID);
    await press('Foto aus der Galerie');

    expect(await screen.findByRole('button', { name: 'Raum: Kein Raum' })).toBeOnTheScreen();
  });
});

describe('"+ Dokument"', () => {
  it('offers camera and gallery and opens neither by itself; the route names the home alone', async () => {
    const setup = setUp();
    const view = await openPage(setup);

    expect(view.getPathname()).toBe(PAGE);
    expect(view.getSearchParams()).toEqual({ propertyId: HOUSE_ID });
    expect(button('Foto aufnehmen')).toBeEnabled();
    expect(button('Foto aus der Galerie')).toBeEnabled();
    expect(setup.pick).not.toHaveBeenCalled();
    await pressBack();
    expect(view.getPathname()).toBe('/documents');
    expect(alert.shown()).toEqual([]);
  });

  it('saves a photo from the gallery with its details, and shows the document in the list', async () => {
    const setup = setUp();
    const view = await openForm(setup);
    // From memory: in no file, and not in the route.
    expect(screen.getByRole('image', { name: PREVIEW }).props.source).toMatchObject({
      uri: expect.stringMatching(/^data:image\/jpeg;base64,/),
    });
    expect(view.getSearchParams()).toEqual({ propertyId: HOUSE_ID });
    expect(setup.writes.calls).toEqual([]);
    expect(setup.process.mock.calls).toEqual([[IMAGE]]);

    await fireEvent.press(screen.getByRole('radio', { name: 'Rechnung' }));
    await choose('Kontakt: Kein Kontakt', /^Erika Beispiel/);
    await type('Datum', '2.3.2026');
    await type('Betrag in Euro', '1.234,56');
    await fireEvent.press(screen.getByRole('radio', { name: '2 Jahre' }));
    await choose('Gerät: Kein Gerät', /^Therme/);
    await press('Speichern');

    await findInList();
    expect(view.getPathname()).toBe('/documents');
    const [document] = setup.store.documents();
    expect(setup.store.documents()).toEqual([
      expect.objectContaining({
        propertyId: HOUSE_ID,
        title: 'Rechnung Therme',
        kind: 'invoice',
        contactId: CONTACT_ID,
        vendor: 'Muster GmbH',
        date: '2026-03-02',
        amountCents: 123_456,
        warrantyUntil: '2028-03-02',
        roomId: ROOM_ID,
        deviceId: DEVICE_ID,
        filePath: `document/${document?.id}.jpg`,
        fileType: 'image',
      }),
    ]);
    expect([...setup.writes.written.keys()]).toEqual([`${DATA}/files/${document?.filePath}`]);
    expect(alert.shown()).toEqual([]);
    expect(restoreMayStart(setup)).toBe(true);
  });

  it('saves a photo from the camera; its date is not used for the document', async () => {
    takePicture.mockResolvedValue({ uri: SECRET, width: 12, height: 9, format: 'jpg' });
    const setup = setUp();
    await openPage(setup);
    await press('Foto aufnehmen');
    await screen.findByRole('image', { name: 'Kamerabild' });
    await cameraGetsReady();
    await press('Auslösen');
    await screen.findByRole('image', { name: PREVIEW });
    await type('Titel', 'Rechnung Therme');

    await press('Speichern');

    await findInList();
    expect(setup.process).toHaveBeenLastCalledWith({ source: 'camera', uri: SECRET });
    expect(setup.store.documents()).toMatchObject([{ date: null, kind: 'other', vendor: null }]);
  });

  it('says so when the preview cannot be shown, and saves the photo all the same', async () => {
    const setup = setUp();
    await openForm(setup);

    await fireEvent(screen.getByRole('image', { name: PREVIEW }), 'error', {});

    expect(screen.getByText(/^Heimro kann das Foto hier nicht anzeigen/)).toBeOnTheScreen();
    await press('Speichern');
    await findInList();
  });

  it('links a contact that is made from the form, which keeps the photo and the input', async () => {
    const setup = setUp();
    const view = await openForm(setup);
    await press('Kontakt: Kein Kontakt');
    await press('Neuer Kontakt');
    expect(view.getPathname()).toBe('/documents/contact/new');
    await type('Name', 'Ali Fliesen');
    await fireEvent.press(screen.getByRole('radio', { name: 'Fliesen' }));
    await press('Speichern');

    expect(view.getPathname()).toBe(PAGE);
    expect(screen.getByRole('image', { name: PREVIEW })).toBeOnTheScreen();
    expect(valueOf('Titel')).toBe('Rechnung Therme');
    await press('Speichern');
    await findInList();
    expect(setup.store.documents()).toMatchObject([{ vendor: 'Ali Fliesen' }]);
  });

  it('says that there is no such home and leads back to the list', async () => {
    const setup = setUp();
    const view = await openPage(setup);
    setup.store.linked.remove('property', HOUSE_ID);
    await press('Mehr');
    await press('Dokumente');

    await press('Zurück zur Liste');

    expect(view.getPathname()).toBe('/documents');
  });
});

describe('the texts of a document photo', () => {
  /** The wall stands nowhere, also not in a part of another word at its start. */
  const expectNoWall = () => expect(shownText()).not.toMatch(/\bWand|\bWände/);

  it.each([
    [
      { kind: 'unsupported-format', source: 'gallery', format: 'heic' },
      /Das Dokument mit der Kamera/,
    ],
    [{ kind: 'decode-failed', source: 'gallery' }, /das Dokument mit der Kamera aufnehmen/],
  ] as const)('explains %j for a document', async (failure, text) => {
    const setup = setUp();
    setup.process.mockResolvedValue({ ok: false, failure });
    await openPage(setup);
    await press('Foto aus der Galerie');

    expect(await screen.findByText(text)).toBeOnTheScreen();
    expectNoWall();
    expect(shownText()).not.toMatch(/IMG_0815|image\/heic|file:/);
    await press('Abbrechen');
    expect(button('Foto aufnehmen')).toBeOnTheScreen();
  });

  it('explains a denied camera and leads to the gallery', async () => {
    const setup = setUp();
    setup.permission.is = 'denied';
    await openPage(setup);
    await press('Foto aufnehmen');

    expect(await screen.findByRole('header', { name: 'Kamera nicht erlaubt' })).toBeOnTheScreen();
    expectNoWall();
    await press('Foto aus der Galerie');
    expect(await screen.findByRole('image', { name: PREVIEW })).toBeOnTheScreen();
  });

  it.each([
    [null, 'iPhone-Speicher'],
    [() => Promise.resolve(true), 'Vor der Aufnahme andere Fotos'],
  ])('warns of little storage before the shot (%#)', async (openStorageSettings, text) => {
    const setup = setUp({ openStorageSettings });
    setup.space.free = STORAGE_RESERVE_BYTES - 1;
    await openPage(setup);
    await press('Foto aufnehmen');

    const warning = await screen.findByText(/kann ein neues Dokument dann nicht speichern/);
    expect(warning).toHaveTextContent(text, { exact: false });
    expectNoWall();
  });
});

describe('saving a new document', () => {
  it('stores one document for a double tap', async () => {
    const setup = setUp();
    await openForm(setup);

    await doubleTap('Speichern');

    await findInList();
    expect(setup.store.documents()).toHaveLength(1);
    expect(setup.writes.written.size).toBe(1);
  });

  it('marks every refused field at once and writes nothing', async () => {
    const setup = setUp();
    await openForm(setup, '');
    await type('Betrag in Euro', 'viel');

    await press('Speichern');

    expect(screen.getByText(/^Der Titel fehlt\./)).toBeOnTheScreen();
    expect(
      screen.getByText('Nicht gespeichert. Diese Angaben prüfen: Titel, Betrag in Euro.'),
    ).toBeOnTheScreen();
    expect(setup.writes.calls).toEqual([]);

    await type('Titel', 'Rechnung Therme');
    expect(screen.getByText(/Diese Angaben prüfen: Betrag in Euro\./)).toBeOnTheScreen();
    await type('Betrag in Euro', '5');
    expect(screen.queryByText(/Diese Angaben prüfen/)).toBeNull();
    await press('Speichern');
    await findInList();
  });

  it('marks what only the save refuses, and saves once it is put right', async () => {
    const setup = setUp();
    const { document } = setup.store.access.repositories;
    const openSave = setup.service.openSave;
    let refusals = 1;
    const service: NewDocumentService = {
      ...setup.service,
      openSave: (request, from) => {
        const start = openSave(request, from);
        if (start.kind !== 'open') return start;
        const { save } = start;
        return {
          kind: 'open',
          save: {
            save: (details) =>
              refusals-- > 0
                ? Promise.resolve({
                    kind: 'invalid',
                    issues: [{ field: 'title', code: 'required' }],
                  })
                : save.save(details),
            areDetailsFixed: false,
            replacePdf: save.replacePdf,
            end: save.end,
          },
        };
      },
    };
    await openForm({ ...setup, service });

    await press('Speichern');
    expect(await screen.findByText(/Diese Angaben prüfen: Titel\./)).toBeOnTheScreen();
    await type('Titel', 'Neu');
    await press('Speichern');

    await findInList(/^Neu, /);
    expect(document.listByProperty(HOUSE_ID)).toHaveLength(1);
  });

  it('locks the details and shows progress while it waits for the capture lock', async () => {
    const setup = setUp();
    const cleanup = held<void>();
    await openForm(setup);
    void setup.lock.runExclusive(() => cleanup.promise);

    await press('Speichern');

    expect(screen.getByText('Dokument wird gespeichert …')).toBeOnTheScreen();
    expect(noButton('Speichern')).toBe(true);
    expect(screen.getByLabelText('Titel')).toBeDisabled();
    await type('Titel', 'Zu spät');
    await act(async () => cleanup.resolve());
    await findInList();
  });

  it('keeps photo and input after an error; the retry saves them once', async () => {
    const setup = setUp();
    setup.sync.rejectNext(new Error(SECRET));
    await openForm(setup);

    await press('Speichern');
    await saveFailed('Dokument nicht gespeichert');
    expect(setup.store.documents()).toEqual([]);
    expect(screen.getByRole('image', { name: PREVIEW })).toBeOnTheScreen();
    expect(shownText()).not.toContain('IMG_0815');

    // Certainly nothing was stored, so the details can still change.
    await type('Titel', 'Neuer Titel');
    await press('Erneut versuchen');
    await findInList(/^Neuer Titel, /);
    expect(setup.store.documents()).toHaveLength(1);
  });

  it('refuses below 200 MB and writes nothing', async () => {
    const setup = setUp({ openStorageSettings: () => Promise.resolve(true) });
    await openForm(setup);
    setup.space.free = STORAGE_RESERVE_BYTES - 1;

    await press('Speichern');

    expect(await screen.findByText(/weniger als 200 MB frei/)).toBeOnTheScreen();
    expect(button('Speicher verwalten')).toBeOnTheScreen();
    expect(setup.writes.calls).toEqual([]);
    setup.space.free = STORAGE_RESERVE_BYTES;
    await press('Erneut versuchen');
    await findInList();
  });

  it.each([true, false])(
    'locks the details after an unclear save (stored: %s), and the retry makes one document',
    async (lands) => {
      const setup = setUp();
      setup.store.queueFailure({ kind: lands ? 'landThenFail' : 'throw', error: COMMIT_FAILED });
      await openForm(setup);
      await press('Kontakt: Kein Kontakt');

      await press('Speichern');
      await saveFailed('Speichern nicht bestätigt');

      expect(shownText()).not.toMatch(/nicht gespeichert/i);
      expect(screen.getByText(/^Die Angaben lassen sich gerade nicht ändern/)).toBeOnTheScreen();
      for (const label of ['Titel', 'Händler oder Handwerker', 'Datum', 'Betrag in Euro']) {
        expect(screen.getByLabelText(label)).toBeDisabled();
      }
      expect(screen.getByRole('radio', { name: 'Vertrag' })).toBeDisabled();
      for (const name of [/^Kontakt: /, /^Raum: /, /^Gerät: /]) expect(button(name)).toBeDisabled();
      // The list that was open is closed.
      expect(noButton('Neuer Kontakt')).toBe(true);

      await press('Erneut versuchen');
      await findInList();
      expect(setup.store.documents()).toHaveLength(1);
      expect(setup.writes.written.size).toBe(1);
    },
  );

  it('keeps the locked details when the file of an unclear save is written anew', async () => {
    const setup = setUp();
    setup.store.queueFailure({ kind: 'throw', error: COMMIT_FAILED });
    await openForm(setup);
    await press('Speichern');
    await saveFailed('Speichern nicht bestätigt');
    const [path] = [...setup.writes.written.keys()];
    if (path === undefined) throw new Error('test: no file');
    setup.tree.remove(path);

    await press('Erneut versuchen');

    await findInList();
    expect(setup.store.documents()).toHaveLength(1);
  });

  it('never says "not saved" about a refused field while an earlier try may have landed', async () => {
    const setup = setUp();
    setup.store.queueFailure({ kind: 'landThenFail', error: COMMIT_FAILED });
    setup.store.queueFailure({ kind: 'throw', error: new WritesBlockedError() });
    await openForm(setup);
    await press('Speichern');
    await saveFailed('Speichern nicht bestätigt');
    const [path] = [...setup.writes.written.keys()];
    if (path === undefined) throw new Error('test: no file');
    // The unclear ID is given up, so the details are free again (ADR-0058).
    setup.tree.addFile(path, 3);
    await press('Erneut versuchen');
    await screen.findByText(/Warten, bis der Vorgang abgeschlossen ist/);
    expect(screen.getByLabelText('Titel')).toBeEnabled();

    await type('Titel', '');
    await press('Erneut versuchen');

    expect(screen.getByText('Vor dem neuen Versuch diese Angaben prüfen: Titel.')).toBeVisible();
    expect(shownText()).not.toMatch(/nicht gespeichert/i);
  });

  it.each([
    ['a restart is needed', new RestartRequiredError(), 'Dokument nicht gespeichert'],
    [
      'the rollback failed',
      new DatabaseError({ code: 'rollback-failed' }),
      'Speichern nicht bestätigt',
    ],
  ])('offers only to close when %s', async (_case, error, title) => {
    const setup = setUp();
    setup.store.queueFailure({ kind: 'throw', error });
    await openForm(setup);
    await press('Speichern');
    await saveFailed(title);

    expect(noButton('Erneut versuchen')).toBe(true);
    expect(screen.getByLabelText('Titel')).toBeDisabled();
    await press('Schließen');

    expect(alert.shown()).toEqual([]);
    expect(button('Foto aufnehmen')).toBeOnTheScreen();
  });
});

describe('a link that is gone', () => {
  /** The user deletes something on another tab and comes back. */
  const removeElsewhere = async (remove: () => void) => {
    await press('Mehr');
    remove();
    await press('Dokumente');
  };

  it('is marked at its field before anything is written, and can be replaced', async () => {
    const setup = setUp();
    await openForm(setup);
    await choose('Kontakt: Kein Kontakt', /^Erika Beispiel/);
    await removeElsewhere(() => setup.store.linked.remove('contact', CONTACT_ID));

    await press('Speichern');

    expect(screen.getByText(/^Diesen Kontakt gibt es nicht mehr/)).toBeOnTheScreen();
    expect(screen.getByText(/Diese Angaben prüfen: Kontakt\./)).toBeOnTheScreen();
    expect(setup.writes.calls).toEqual([]);
    await choose('Kontakt: Nicht verfügbar', 'Kein Kontakt');
    await press('Speichern');
    await findInList();
  });

  it('is marked when only the save finds it, and the photo is saved with another choice', async () => {
    const setup = setUp();
    await openForm(setup);
    await choose('Gerät: Kein Gerät', /^Therme/);
    // Gone since the form read its lists, without the form noticing.
    setup.store.linked.remove('device', DEVICE_ID);

    await press('Speichern');

    await saveFailed('Dokument nicht gespeichert');
    expect(screen.getByText(/^Dieses Gerät gibt es nicht mehr/)).toBeOnTheScreen();
    expect(screen.getByLabelText('Titel')).toBeEnabled();
    await choose('Gerät: Nicht verfügbar', 'Kein Gerät');
    expect(screen.queryByText(/^Dieses Gerät gibt es nicht mehr/)).toBeNull();
    await press('Erneut versuchen');

    await findInList();
    expect(setup.store.documents()).toMatchObject([{ deviceId: null, roomId: ROOM_ID }]);
    // The same file: nothing was stored with it before.
    expect(setup.writes.written.size).toBe(1);
  });

  it('explains a room that is not the one of the device before anything is written', async () => {
    const setup = setUp();
    await openForm(setup);
    await choose('Gerät: Kein Gerät', /^Therme/);
    await choose('Raum: Heizraum, Keller', /^Flur/);

    await press('Speichern');

    expect(screen.getByText(/^Das Gerät steht in einem anderen Raum/)).toBeOnTheScreen();
    expect(screen.getByText(/Diese Angaben prüfen: Raum\./)).toBeOnTheScreen();
    expect(setup.writes.calls).toEqual([]);
  });
});

describe('leaving a document that is not saved', () => {
  it.each([
    ['"Abbrechen"', () => press('Abbrechen')],
    ['the back button', pressBack],
    ['a tap on the Documents tab', tapDocumentsTab],
  ])('%s asks first, once; "Behalten" keeps photo and input', async (_way, leave) => {
    const setup = setUp();
    const view = await openForm(setup);

    await leave();
    await leave();

    expect(alert.shown()).toHaveLength(1);
    expect(alert.last().title).toBe('Dokument verwerfen?');
    expect(alert.last().message).toContain('mit allen Angaben erneut hinzugefügt werden');
    expect(alert.last().buttons.map(({ text }) => text)).toEqual(['Behalten', 'Verwerfen']);
    await alert.press('Behalten');
    expect(valueOf('Titel')).toBe('Rechnung Therme');
    expect(screen.getByRole('image', { name: PREVIEW })).toBeOnTheScreen();

    await leave();
    await alert.press('Verwerfen');
    expect(view.getPathname()).toBe(PAGE);
    expect(button('Foto aufnehmen')).toBeOnTheScreen();
    expect(setup.store.documents()).toEqual([]);
    expect(setup.writes.calls).toEqual([]);
    expect(restoreMayStart(setup)).toBe(true);
  });

  describe('with a photo from the camera, which is nowhere else', () => {
    /** Takes a photo and waits for the form. */
    async function openCameraForm(setup: Setup) {
      takePicture.mockResolvedValue({ uri: SECRET, width: 12, height: 9, format: 'jpg' });
      await openPage(setup);
      await press('Foto aufnehmen');
      await screen.findByRole('image', { name: 'Kamerabild' });
      await cameraGetsReady();
      await press('Auslösen');
      await screen.findByRole('image', { name: PREVIEW });
      await type('Titel', 'Rechnung Therme');
    }

    it('says that the photo is gone afterwards', async () => {
      await openCameraForm(setUp());

      await press('Abbrechen');

      expect(alert.last().title).toBe('Dokument verwerfen?');
      expect(alert.last().message).toMatch(/Das Foto gibt es nur hier.*ist es weg/);
    });

    it('says so for a save that runs, and for one that may have worked', async () => {
      const setup = setUp();
      setup.store.queueFailure({ kind: 'landThenFail', error: COMMIT_FAILED });
      const sync = setup.sync.holdNext();
      await openCameraForm(setup);
      await press('Speichern');
      await act(() => sync.called);

      await press('Abbrechen');
      expect(alert.last().message).toMatch(/^Das Speichern hat schon begonnen.*auch das Foto weg/);
      await alert.press('Behalten');
      await act(async () => sync.resolve());
      await saveFailed('Speichern nicht bestätigt');

      await press('Abbrechen');
      expect(alert.last().message).toMatch(/vielleicht schon gespeichert.*auch das Foto weg/);
    });
  });

  it.each([
    ['a photo from the gallery', 'Foto aus der Galerie'],
    ['a PDF', 'PDF auswählen'],
  ])('does not say of %s that it is gone', async (_what, way) => {
    await openPage(setUp());
    await press(way);
    await screen.findByLabelText('Titel');

    await press('Abbrechen');

    expect(alert.last().message).toContain('mit allen Angaben erneut hinzugefügt werden');
    expect(alert.last().message).not.toMatch(/Foto| weg/);
  });

  it('a discard while the file is synced stores no document', async () => {
    const setup = setUp();
    const sync = setup.sync.holdNext();
    await openForm(setup);
    await press('Speichern');
    await act(() => sync.called);

    await press('Abbrechen');
    expect(alert.last().message).toMatch(/^Das Speichern hat schon begonnen/);
    await alert.press('Verwerfen');
    await act(async () => {
      sync.resolve();
      await setup.guard.whenEndedStepsSettled();
    });

    expect(button('Foto aufnehmen')).toBeOnTheScreen();
    expect(setup.store.documents()).toEqual([]);
    expect(restoreMayStart(setup)).toBe(true);
  });

  it('a save that ends while the question is open is kept, whatever the answer', async () => {
    const setup = setUp();
    const sync = setup.sync.holdNext();
    const view = await openForm(setup);
    await press('Speichern');
    await act(() => sync.called);
    await press('Abbrechen');

    await act(async () => sync.resolve());
    await findInList();
    await alert.press('Verwerfen');

    expect(view.getPathname()).toBe('/documents');
    expect(setup.store.documents()).toHaveLength(1);
  });

  it('asks to look for the document after an unclear save', async () => {
    const setup = setUp();
    setup.store.queueFailure({ kind: 'landThenFail', error: COMMIT_FAILED });
    await openForm(setup);
    await press('Speichern');
    await saveFailed('Speichern nicht bestätigt');

    await press('Abbrechen');

    expect(alert.last().message).toContain('vielleicht schon gespeichert');
    expect(alert.last().message).toContain('zuerst unter „Dokumente“ nachsehen');
  });
});

describe('a restore and the form of a new document', () => {
  it('no restore starts from the photo on until the document is stored, on any tab', async () => {
    const setup = setUp();
    setup.store.queueFailure({ kind: 'throw', error: new WritesBlockedError() });
    await openForm(setup);
    // Before the first try as well: a restore would take the photo and the input with it.
    expect(setup.guard.startRestore()).toEqual(saveOpen);
    await press('Speichern');
    await saveFailed('Dokument nicht gespeichert');

    await press('Mehr');
    expect(alert.shown()).toEqual([]);
    expect(setup.guard.startRestore()).toEqual(saveOpen);
    await press('Dokumente');
    await press('Erneut versuchen');

    await findInList();
    expect(restoreMayStart(setup)).toBe(true);
  });

  it('says so and offers only to close while a restore runs', async () => {
    const setup = setUp();
    setup.guard.startRestore();
    await openPage(setup);
    await press('Foto aus der Galerie');

    expect(await screen.findByText(/Gerade läuft eine Wiederherstellung/)).toBeOnTheScreen();
    expect(noButton('Speichern')).toBe(true);
    expect(screen.getByLabelText('Titel')).toBeDisabled();
    await press('Schließen');
    expect(alert.shown()).toEqual([]);
    expect(setup.writes.calls).toEqual([]);
  });

  it('a lost screen ends the save', async () => {
    const setup = setUp();
    const view = await openForm(setup);

    await view.unmount();

    expect(restoreMayStart(setup)).toBe(true);
  });
});

describe('a PDF', () => {
  const PDF_SHOWN = /^PDF-Datei ausgewählt/;
  /** Same size, other bytes, as when another app wrote into the copy. */
  const EXCHANGED = PDF_TEXT.replace('synthetic', 'exchanged');

  /** Picks a PDF and waits for the form. */
  async function openPdfForm(setup: Setup) {
    const view = await openPage(setup);
    await press('PDF auswählen');
    expect(await screen.findByText(PDF_SHOWN)).toBeOnTheScreen();
    await type('Titel', 'Rechnung Therme');
    return view;
  }

  /** A form whose copy the system deleted before "Speichern". */
  async function loseTheCopy(setup: Setup) {
    const view = await openPdfForm(setup);
    setup.tree.remove(setup.pdf.lastPath());
    await press('Speichern');
    await saveFailed('Dokument nicht gespeichert');
    return view;
  }

  /** Nothing that names the file or where it lies is on the screen or in the route. */
  const expectNothingOfTheFile = (view: Awaited<ReturnType<typeof openPage>>) => {
    expect(shownText()).not.toMatch(/DocumentPicker|3b241101|synthetic|app.Caches/);
    expect(view.getSearchParams()).toEqual({ propertyId: HOUSE_ID });
  };

  it('is saved whole with its details, and its copy in the cache goes', async () => {
    const setup = setUp();
    setup.space.free += PDF_TEXT.length;
    const view = await openPdfForm(setup);
    expect(screen.getByText(/aufgerundet 1 MB/)).toBeOnTheScreen();
    expect(screen.queryByRole('image', { name: PREVIEW })).toBeNull();
    expect(setup.pdf.copies()).toHaveLength(1);
    expect(setup.guard.startRestore()).toEqual(saveOpen);
    expectNothingOfTheFile(view);

    await press('Speichern');

    await findInList();
    const [document] = setup.store.documents();
    expect(setup.store.documents()).toMatchObject([
      { title: 'Rechnung Therme', filePath: `document/${document?.id}.pdf`, fileType: 'pdf' },
    ]);
    expect(setup.tree.textAt(`${DATA}/files/${document?.filePath}`)).toBe(PDF_TEXT);
    expect(setup.pdf.copies()).toEqual([]);
    expect(alert.shown()).toEqual([]);
    expect(restoreMayStart(setup)).toBe(true);
  });

  it('says what becomes of a copy the user saves on the device first', async () => {
    const setup = setUp();
    setup.pdf.dialog.next = { kind: 'failed', failure: 'unreadable' };
    await openPage(setup);
    const copy =
      /auf dem Gerät speichern.*Kopie bleibt außerhalb von Heimro.*lässt sie sich löschen/;
    expect(screen.getByText(copy)).toHaveTextContent(/^Eine PDF-Datei darf bis 50 MB/);

    await press('PDF auswählen');
    await screen.findByRole('header', { name: 'Datei nicht geladen' });

    expect(screen.getAllByText(copy)).toHaveLength(2);
  });

  it('is asked for once by a double tap, and cancelling changes nothing', async () => {
    const setup = setUp();
    setup.pdf.dialog.next = { kind: 'cancelled' };
    const view = await openPage(setup);
    const before = shownText();

    await doubleTap('PDF auswählen');

    expect(setup.pdf.pickPdf).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(button('PDF auswählen')).toBeEnabled());
    expect(shownText()).toBe(before);
    expect(screen.queryByRole('alert')).toBeNull();
    await pressBack();
    expect(view.getPathname()).toBe('/documents');
  });

  it('shows that it is loaded and checked, and offers no other way meanwhile', async () => {
    const pick = held<Awaited<ReturnType<NewDocumentService['pickPdf']>>>();
    const setup = setUp({ pickPdf: () => pick.promise });
    await openPage(setup);

    await press('PDF auswählen');

    expect(screen.getByText('PDF wird geladen und geprüft …')).toBeOnTheScreen();
    for (const name of ['Foto aufnehmen', 'Foto aus der Galerie', 'PDF auswählen']) {
      expect(button(name)).toBeDisabled();
    }
    await act(async () => pick.resolve({ kind: 'cancelled' }));
    expect(button('Foto aufnehmen')).toBeEnabled();
  });

  it.each<[string | FilePick, string, RegExp]>([
    ['PK synthetic', 'Datei nicht übernommen', /kein PDF.* bis 50 MB und Fotos/],
    ['%PDF-1.7 synthetic', 'Datei nicht übernommen', /Das Ende der PDF-Datei fehlt/],
    [{ kind: 'failed', failure: 'unreadable' }, 'Datei nicht geladen', /gerade offline/],
  ])('says why %j is not taken in, and takes the next file', async (next, title, text) => {
    const setup = setUp();
    setup.pdf.dialog.next = next;
    const view = await openPage(setup);
    await press('PDF auswählen');

    expect(await screen.findByRole('header', { name: title })).toBeOnTheScreen();
    expect(screen.getByText(text)).toBeOnTheScreen();
    expect(setup.pdf.copies()).toEqual([]);
    expectNothingOfTheFile(view);
    expect(button('Foto aufnehmen')).toBeEnabled();

    setup.pdf.dialog.next = PDF_TEXT;
    await press('Datei erneut wählen');
    expect(await screen.findByText(PDF_SHOWN)).toBeOnTheScreen();
    expect(screen.queryByRole('header', { name: title })).toBeNull();
  });

  it('leads to the storage settings where the app can open them', async () => {
    const openStorageSettings = jest.fn(() => Promise.resolve(true));
    const setup = setUp({ openStorageSettings });
    setup.pdf.dialog.next = { kind: 'failed', failure: 'storage-full' };
    await openPage(setup);
    await press('PDF auswählen');

    await fireEvent.press(await screen.findByRole('button', { name: 'Speicher verwalten' }));

    expect(openStorageSettings).toHaveBeenCalledTimes(1);
  });

  it('gives way to the camera when both were tapped at once, and its copy goes', async () => {
    const setup = setUp();
    await openPage(setup);
    const [pdf, camera] = ['PDF auswählen', 'Foto aufnehmen'].map(
      (name) => button(name).props.onClick as (event: object) => void,
    );

    await act(async () => {
      pdf?.({});
      camera?.({});
      await jest.advanceTimersByTimeAsync(0);
    });

    expect(await screen.findByRole('image', { name: 'Kamerabild' })).toBeOnTheScreen();
    expect(screen.queryByText(PDF_SHOWN)).toBeNull();
    expect(setup.pdf.copies()).toEqual([]);
  });

  describe('its copy in the cache', () => {
    it.each([
      ['"Abbrechen"', () => press('Abbrechen')],
      ['the back button', pressBack],
      ['a tap on the Documents tab', tapDocumentsTab],
    ])('stays until %s was confirmed, then goes', async (_way, leave) => {
      const setup = setUp();
      await openPdfForm(setup);
      await leave();
      await alert.press('Behalten');
      expect(setup.pdf.copies()).toHaveLength(1);

      await leave();
      await alert.press('Verwerfen');

      expect(setup.pdf.copies()).toEqual([]);
      expect(button('PDF auswählen')).toBeEnabled();
      expect(setup.store.documents()).toEqual([]);
      expect(restoreMayStart(setup)).toBe(true);
    });

    it('goes with a lost screen', async () => {
      const setup = setUp();
      const view = await openPdfForm(setup);

      await view.unmount();

      expect(setup.pdf.copies()).toEqual([]);
      expect(restoreMayStart(setup)).toBe(true);
    });

    it('goes at once when a restore runs, which refuses the save', async () => {
      const setup = setUp();
      setup.guard.startRestore();
      await openPage(setup);
      await press('PDF auswählen');

      expect(await screen.findByText(/Gerade läuft eine Wiederherstellung/)).toBeOnTheScreen();
      expect(setup.pdf.copies()).toEqual([]);
      expect(noButton('Speichern')).toBe(true);
      expect(noButton('Datei erneut wählen')).toBe(true);
      await press('Schließen');
      expect(alert.shown()).toEqual([]);
      expect(button('PDF auswählen')).toBeEnabled();
    });

    it('goes at once when only a restart helps', async () => {
      const setup = setUp();
      setup.space.free += PDF_TEXT.length;
      setup.store.queueFailure({ kind: 'throw', error: new RestartRequiredError() });
      await openPdfForm(setup);
      expect(setup.pdf.copies()).toHaveLength(1);

      await press('Speichern');
      await saveFailed('Dokument nicht gespeichert');

      expect(button('Schließen')).toBeOnTheScreen();
      expect(setup.pdf.copies()).toEqual([]);
    });

    it('goes when it arrives after the user left', async () => {
      const setup = setUp();
      const arrived = held<void>();
      const service: NewDocumentService = {
        ...setup.service,
        // The PDF is there, and the user leaves before the screen hears of it.
        pickPdf: async () => {
          const result = await setup.pdf.pickPdf(() => true);
          await arrived.promise;
          return result;
        },
      };
      const view = await openPage({ ...setup, service });
      await press('PDF auswählen');
      await waitFor(() => expect(setup.pdf.copies()).toHaveLength(1));

      await pressBack();
      expect(view.getPathname()).toBe('/documents');
      await act(async () => arrived.resolve());

      expect(setup.pdf.copies()).toEqual([]);
    });

    it('stays for a retry, and a discard during the save waits for its reader', async () => {
      const setup = setUp();
      setup.space.free += PDF_TEXT.length;
      setup.sync.rejectNext(new Error(setup.pdf.lastPath()));
      await openPdfForm(setup);
      await press('Speichern');
      await saveFailed('Dokument nicht gespeichert');
      expect(setup.pdf.copies()).toHaveLength(1);

      const sync = setup.sync.holdNext();
      await press('Erneut versuchen');
      await act(() => sync.called);
      await press('Abbrechen');
      await alert.press('Verwerfen');
      expect(setup.pdf.copies()).toHaveLength(1);
      await act(async () => {
        sync.resolve();
        await setup.guard.whenEndedStepsSettled();
      });

      expect(setup.pdf.copies()).toEqual([]);
      expect(setup.store.documents()).toEqual([]);
    });
  });

  it('says what has to be free, its size included, and saves the same file then', async () => {
    const setup = setUp();
    await openPdfForm(setup);

    await press('Speichern');

    expect(await screen.findByText(/weniger als 201 MB frei/)).toBeOnTheScreen();
    setup.space.free += PDF_TEXT.length;
    await press('Erneut versuchen');
    await findInList();
    expect(setup.pdf.pickPdf).toHaveBeenCalledTimes(1);
    expect(setup.store.documents()).toHaveLength(1);
  });

  describe('that has to be picked again', () => {
    it.each<[string, (setup: Setup) => void, RegExp]>([
      ['is gone', ({ tree, pdf }) => tree.remove(pdf.lastPath()), /nicht mehr lesen/],
      [
        'has other bytes',
        ({ tree, pdf }) => tree.addTextFile(pdf.lastPath(), EXCHANGED),
        /nicht dieselbe wie die gewählte/,
      ],
    ])('whose copy %s keeps the input, and is saved once', async (_case, change, text) => {
      const setup = setUp();
      setup.space.free += PDF_TEXT.length;
      const view = await openPdfForm(setup);
      await type('Datum', '2.3.2026');
      change(setup);
      await press('Speichern');

      expect(await screen.findByText(text)).toBeOnTheScreen();
      // It could only fail again, and might leave another file behind.
      expect(noButton('Erneut versuchen')).toBe(true);
      expect(setup.store.documents()).toEqual([]);
      expect(setup.guard.startRestore()).toEqual(saveOpen);
      await type('Titel', 'Neuer Titel');
      const written = setup.writes.calls.length;

      await press('Datei erneut wählen');
      await waitFor(() => expect(button('Speichern')).toBeOnTheScreen());

      expect(valueOf('Titel')).toBe('Neuer Titel');
      expect(valueOf('Datum')).toBe('2.3.2026');
      expect(screen.queryByText(text)).toBeNull();
      // Only the new copy is left, and nothing is written before the user saves.
      expect(setup.pdf.copies().map((name) => `${CACHE}/DocumentPicker/${name}`)).toEqual([
        setup.pdf.lastPath(),
      ]);
      expect(setup.writes.calls).toHaveLength(written);
      expect(setup.guard.startRestore()).toEqual(saveOpen);
      expectNothingOfTheFile(view);

      await press('Speichern');
      await findInList(/^Neuer Titel, /);
      expect(setup.store.documents()).toMatchObject([{ date: '2026-03-02', fileType: 'pdf' }]);
      expect(setup.pdf.copies()).toEqual([]);
    });

    it.each(['ios', 'android'] as const)(
      'is announced on %s once it is there, also with the same size',
      async (os) => {
        jest.replaceProperty(Platform, 'OS', os);
        const setup = setUp();
        await loseTheCopy(setup);
        const announce = jest.mocked(AccessibilityInfo.announceForAccessibility);
        const shown = screen.getByText(PDF_SHOWN);
        // Android would read a live region on its own as well, but only if the size differs.
        expect(shown.props.accessibilityLiveRegion).toBeUndefined();
        const text = shown.props.children as string;
        announce.mockClear();

        await press('Datei erneut wählen');
        await waitFor(() => expect(button('Speichern')).toBeOnTheScreen());

        expect(screen.getByText(text)).toBeOnTheScreen();
        expect(announce.mock.calls).toEqual([[text]]);
        // Typing on announces nothing again.
        await type('Titel', 'Neuer Titel');
        expect(announce).toHaveBeenCalledTimes(1);
      },
    );

    it.each<[string, string | FilePick, string | null]>([
      ['is cancelled', { kind: 'cancelled' }, null],
      ['fails', { kind: 'failed', failure: 'busy' }, 'Datei nicht geladen'],
      ['brings no PDF', 'PK synthetic', 'Datei nicht übernommen'],
    ])('stays as it is when the pick %s', async (_case, next, title) => {
      const setup = setUp();
      await loseTheCopy(setup);
      setup.pdf.dialog.next = next;

      await press('Datei erneut wählen');

      // One button, not one per message.
      await waitFor(() => expect(button('Datei erneut wählen')).toBeOnTheScreen());
      if (title !== null) {
        expect(await screen.findByRole('header', { name: title })).toBeOnTheScreen();
      }
      expect(screen.getByRole('header', { name: 'Dokument nicht gespeichert' })).toBeOnTheScreen();
      expect(valueOf('Titel')).toBe('Rechnung Therme');
      expect(setup.pdf.copies()).toEqual([]);

      setup.space.free += PDF_TEXT.length;
      setup.pdf.dialog.next = PDF_TEXT;
      await press('Datei erneut wählen');
      await waitFor(() => expect(button('Speichern')).toBeOnTheScreen());
      await press('Speichern');
      await findInList();
    });

    it('is dropped when the user gives the document up while the dialog is open', async () => {
      const setup = setUp();
      const arrived = held<void>();
      const service: NewDocumentService = {
        ...setup.service,
        pickPdf: async (isWanted) => {
          if (setup.pdf.dialog.opened > 0) await arrived.promise;
          return setup.pdf.pickPdf(isWanted);
        },
      };
      await loseTheCopy({ ...setup, service });
      await press('Datei erneut wählen');
      expect(screen.getByText('PDF wird geladen und geprüft …')).toBeOnTheScreen();
      expect(noButton('Datei erneut wählen')).toBe(true);

      await press('Abbrechen');
      await alert.press('Verwerfen');
      await act(async () => arrived.resolve());

      expect(button('PDF auswählen')).toBeEnabled();
      expect(screen.queryByText(PDF_SHOWN)).toBeNull();
      expect(setup.pdf.copies()).toEqual([]);
    });

    it('never counts as "not saved" while an earlier try may have landed', async () => {
      const setup = setUp();
      setup.space.free += PDF_TEXT.length;
      setup.store.queueFailure({ kind: 'landThenFail', error: COMMIT_FAILED });
      await openPdfForm(setup);
      await press('Speichern');
      await saveFailed('Speichern nicht bestätigt');
      const [document] = setup.store.documents();
      // The stored file is damaged, so its ID is given up, and the copy is gone (ADR-0058).
      setup.tree.addFile(`${DATA}/files/${document?.filePath}`, 3);
      setup.tree.remove(setup.pdf.lastPath());
      await press('Erneut versuchen');

      expect(
        await screen.findByText(/nachsehen\. Nur wenn das Dokument dort fehlt, die Datei erneut/),
      ).toBeOnTheScreen();
      expect(shownText()).not.toMatch(/nicht gespeichert/i);

      await press('Datei erneut wählen');
      await waitFor(() => expect(button('Speichern')).toBeOnTheScreen());
      await type('Titel', '');
      await press('Speichern');
      expect(screen.getByText('Vor dem neuen Versuch diese Angaben prüfen: Titel.')).toBeVisible();
      expect(shownText()).not.toMatch(/nicht gespeichert/i);
      await press('Abbrechen');
      expect(alert.last().message).toContain('vielleicht schon gespeichert');
    });
  });
});

it('a save that ends on another tab leaves that tab alone, and the list shows the document', async () => {
  const setup = setUp();
  const sync = setup.sync.holdNext();
  const view = await openForm(setup);
  await press('Speichern');
  await act(() => sync.called);
  await press('Mehr');

  await act(async () => sync.resolve());
  const documents: Pick<DocumentRepository, 'listByProperty'> = setup.access.repositories.document;
  await waitFor(() => expect(documents.listByProperty(HOUSE_ID)).toHaveLength(1));

  expect(view.getPathname()).toBe('/more');
  expect(screen.getByText('Mehr-Seite')).toBeOnTheScreen();
  await press('Dokumente');
  await findInList();
  expect(view.getPathname()).toBe('/documents');
});
