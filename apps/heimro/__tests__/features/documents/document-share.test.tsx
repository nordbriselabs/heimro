// Sharing a document from its page (#478; ADR-0060 §6, §9 guards 4, 5 and 8, the parts of sharing), with
// the real route and its wiring over real files in a temp folder: only the platform modules, the data
// access and Expo Router are replaced. The notice is the real one, answered through `spyOnAlert`.
// Synthetic data only.
import { afterAll, afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { Document } from '@nordbrise/home-core';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { isAvailableAsync, shareAsync } from 'expo-sharing';
import { Platform } from 'react-native';

import { DOCUMENT_PHOTO_TEST_ID } from '../../../features/documents/document-photo';
import { appDataLock } from '../../../services/backup/data-lock';
import { DataAccessProvider } from '../../../services/data-access/data-access-context';
import { spyOnAlert, type AlertSpy } from '../../../test-support/alert-spy';
import { fakeDocumentStore } from '../../../test-support/fake-document-store';
import { blur } from '../../../test-support/fake-focus';
import { syntheticDocument, syntheticProperty } from '../../../test-support/fake-read-access';
import {
  makeFolder,
  readBytesOf,
  removeTree,
  writeBytes,
  type NodeContainer,
} from '../../../test-support/node-expo-platform';
import { ascii, exif, icc, jfif, syntheticJpeg } from '../../../test-support/synthetic-jpeg';

type NodePlatform = typeof import('../../../test-support/node-expo-platform');

const DOCUMENT_ID = '01900000-0000-7000-8000-0000000000f1';
const HOUSE_ID = '01900000-0000-7000-8000-0000000000a1';

/** The container of the tests; the module mocks below read it on every call. */
const mockCurrent: { container: NodeContainer | null } = { container: null };

jest.mock('expo-router', () => ({
  router: { push: jest.fn(), dismissTo: jest.fn() },
  useLocalSearchParams: () => ({ documentId: '01900000-0000-7000-8000-0000000000f1' }),
  useFocusEffect: jest.requireActual<typeof import('../../../test-support/fake-focus')>(
    '../../../test-support/fake-focus',
  ).fakeUseFocusEffect,
}));
jest.mock('expo-sharing', () => ({ isAvailableAsync: jest.fn(), shareAsync: jest.fn() }));
jest.mock('expo', () => {
  const actual = jest.requireActual<typeof import('expo')>('expo');
  return {
    ...actual,
    requireNativeModule: (name: string) => {
      if (name === 'DocumentViewer') return { revokeGrants: () => undefined };
      if (name !== 'StoredFileStat') return actual.requireNativeModule(name);
      const platform = jest.requireActual<NodePlatform>('../../../test-support/node-expo-platform');
      if (mockCurrent.container === null) throw new Error('test: no container');
      return platform.createNodeNativeModules(mockCurrent.container)(name);
    },
  };
});
jest.mock('expo-file-system', () => {
  const platform = jest.requireActual<NodePlatform>('../../../test-support/node-expo-platform');
  mockCurrent.container ??= platform.createNodeContainer();
  return platform.createNodeFileSystem(mockCurrent.container);
});
jest.mock('expo-sqlite', () =>
  jest.requireActual<NodePlatform>('../../../test-support/node-expo-platform').createNodeSqlite(),
);
jest.mock('expo-crypto', () => {
  let calls = 0;
  return {
    getRandomValues: (array: Uint8Array) => {
      calls += 1;
      return array.fill(calls);
    },
  };
});

// Loaded here and not above, since the mocks read `mockCurrent`.
const { default: DocumentDetailRoute } = jest.requireActual<
  typeof import('../../../app/(tabs)/(home,documents)/documents/document/[documentId]')
>('../../../app/(tabs)/(home,documents)/documents/document/[documentId]');

const PDF = syntheticDocument(DOCUMENT_ID, HOUSE_ID, {
  title: 'Rechnung Therme',
  kind: 'invoice',
  vendor: 'Erika Beispiel',
  date: '2026-05-01',
  amountCents: 123456,
});
const IMAGE: Document = { ...PDF, filePath: `document/${DOCUMENT_ID}.jpg`, fileType: 'image' };
const PDF_BYTES = Uint8Array.from(ascii('%PDF-1.7\nsynthetic\n%%EOF\n'));
const JPEG = { width: 40, height: 30, metadata: [jfif(), icc()] };
const SHARE = 'Dokument teilen';

function container(): NodeContainer {
  if (mockCurrent.container === null) throw new Error('test: no container');
  return mockCurrent.container;
}

const dataFolder = (): string => `${container().documents}/data`;
const storedPath = ({ filePath }: Document): string => `${dataFolder()}/files/${filePath}`;
/** The files, not the folders, in the cache. */
const cachedFiles = (): string[] =>
  container()
    .cacheEntries()
    .filter((path) => path.includes('.'));
/** The path each share dialog was opened for. */
const sharedPaths = (): string[] =>
  jest.mocked(shareAsync).mock.calls.map(([url]) => url.replace('file://', ''));

let alerts: AlertSpy;

/** Shows the page of `document`, whose stored file holds `bytes`; null stores none. */
async function show(document: Document, bytes: Uint8Array | null) {
  if (bytes !== null) writeBytes(storedPath(document), bytes);
  const store = fakeDocumentStore({
    properties: [syntheticProperty(HOUSE_ID, 'Haus')],
    documents: [document],
  });
  await render(
    <DataAccessProvider value={store.access}>
      <DocumentDetailRoute />
    </DataAccessProvider>,
  );
}

const button = () => screen.getByRole('button', { name: SHARE });

/** Taps "Teilen" on the page and confirms the notice. */
async function tapAndConfirm() {
  await fireEvent.press(button());
  await alerts.press('Teilen');
}

/** Shares, and waits until the button takes a tap again. */
async function share() {
  await tapAndConfirm();
  await waitFor(() => expect(button()).toBeEnabled());
}

beforeEach(() => {
  jest.replaceProperty(Platform, 'OS', 'android');
  jest.mocked(isAvailableAsync).mockReset().mockResolvedValue(true);
  jest.mocked(shareAsync).mockReset().mockResolvedValue(undefined);
  alerts = spyOnAlert();
  container().freeBytes = 10_000_000_000;
  for (const folder of ['', '/files', '/files/document', '/files/photo']) {
    makeFolder(`${dataFolder()}${folder}`);
  }
});

afterEach(async () => {
  // The testing library has unmounted the page, which deletes the copy under the lock.
  await appDataLock().runExclusive(() => Promise.resolve(), { blocksWrites: false });
  expect(cachedFiles()).toEqual([]);
  removeTree(dataFolder());
  jest.restoreAllMocks();
});

afterAll(() => container().remove());

describe('sharing a document', () => {
  it.each(['android', 'ios'] as const)(
    'says before every share that it leaves, on %s',
    async (os) => {
      jest.replaceProperty(Platform, 'OS', os);
      await show(PDF, PDF_BYTES);

      for (const time of [1, 2]) {
        await fireEvent.press(button());
        expect(alerts.last().title).toBe('Dokument teilen?');
        expect(alerts.last().message).toMatch(
          /verlässt Heimro dabei unverschlüsselt und unverändert.*kann sie lesen/,
        );
        expect(alerts.last().buttons.map(({ text }) => text)).toEqual(['Abbrechen', 'Teilen']);
        expect(shareAsync).toHaveBeenCalledTimes(time - 1);
        await alerts.press('Teilen');
        await waitFor(() => expect(shareAsync).toHaveBeenCalledTimes(time));
        await waitFor(() => expect(button()).toBeEnabled());
      }
      expect(alerts.shown()).toHaveLength(2);
    },
  );

  it.each([
    ['"Abbrechen"', () => alerts.press('Abbrechen')],
    ['closing the notice', () => alerts.dismiss()],
  ])('makes no copy and shares nothing after %s', async (_name, leave) => {
    await show(PDF, PDF_BYTES);
    await fireEvent.press(button());
    await leave();

    expect(cachedFiles()).toEqual([]);
    expect(shareAsync).not.toHaveBeenCalled();
    expect(button()).toBeEnabled();
  });

  it.each([
    ['a PDF', PDF, PDF_BYTES, 'application/pdf', 'Heimro-Rechnung.pdf'],
    ['a photo', IMAGE, syntheticJpeg(JPEG), 'image/jpeg', 'Heimro-Rechnung.jpg'],
  ])(
    'shares a checked copy of %s, never the stored file',
    async (_n, document, bytes, type, name) => {
      await show(document, bytes);
      let shared: Uint8Array | null = null;
      jest.mocked(shareAsync).mockImplementation((url) => {
        shared = readBytesOf(url.replace('file://', ''));
        return Promise.resolve();
      });
      await share();

      const [path] = sharedPaths();
      expect(path?.startsWith(`${container().caches}/document-out/`)).toBe(true);
      // The name says the kind of document only: no title, contact, amount, date or ID.
      expect(path?.split('/').at(-1)).toBe(name);
      expect(shared).toEqual(bytes);
      expect(jest.mocked(shareAsync).mock.calls[0]?.[1]).toEqual({
        mimeType: type,
        dialogTitle: 'Dokument teilen',
      });
      // The copy stays while the other app may still read it, and the stored file is as it was.
      expect(cachedFiles()).toHaveLength(1);
      expect(readBytesOf(storedPath(document))).toEqual(bytes);
    },
  );

  it('gives two paths for two shares, none under data/', async () => {
    await show(PDF, PDF_BYTES);
    await share();
    await share();

    const paths = sharedPaths();
    expect(new Set(paths).size).toBe(2);
    for (const path of paths) expect(path).not.toContain('/data/');
    expect(cachedFiles()).toHaveLength(1);
  });

  it('is for a photo the only button besides its preview, "Bearbeiten" and "Löschen"', async () => {
    await show(IMAGE, syntheticJpeg(JPEG));

    expect(screen.getAllByRole('button').map((node) => node.props.accessibilityLabel)).toEqual([
      'Foto des Dokuments Rechnung Therme',
      SHARE,
      undefined,
      undefined,
    ]);
    // The last two have no label of their own and are read by their text.
    expect(screen.getByRole('button', { name: 'Bearbeiten' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Dokument löschen' })).toBeOnTheScreen();
  });
});

describe('the photo on the page', () => {
  it('is the stored file itself, without a copy and without a content check', async () => {
    // With EXIF, so sharing would refuse it.
    await show(IMAGE, syntheticJpeg({ ...JPEG, metadata: [jfif(), exif()] }));

    expect(screen.getByTestId(DOCUMENT_PHOTO_TEST_ID).props.source).toEqual({
      uri: `file://${storedPath(IMAGE)}`,
    });
    expect(cachedFiles()).toEqual([]);
  });

  it('is never a wall photo, which only a crafted row names', async () => {
    await show({ ...IMAGE, filePath: `photo/${DOCUMENT_ID}.jpg` }, syntheticJpeg(JPEG));

    expect(screen.queryByTestId(DOCUMENT_PHOTO_TEST_ID)).toBeNull();
    expect(screen.getByText('Foto kann nicht angezeigt werden')).toBeOnTheScreen();
  });
});

describe('sharing nothing', () => {
  const PHOTO_WITH_GPS = syntheticJpeg({ ...JPEG, metadata: [jfif(), exif()] });

  it.each<[string, Document, Uint8Array | null, RegExp]>([
    ['a photo with an EXIF segment', IMAGE, PHOTO_WITH_GPS, /etwas anderes als erwartet/],
    ['a PDF without its end', PDF, PDF_BYTES.slice(0, 12), /unvollständig/],
    ['a missing file', PDF, null, /fehlt auf dem Gerät/],
    [
      'a wall photo a crafted row names',
      { ...IMAGE, filePath: `photo/${DOCUMENT_ID}.jpg` },
      syntheticJpeg(JPEG),
      /^Die Datei dieses Dokuments fehlt auf dem Gerät/,
    ],
  ])('explains %s and keeps the page', async (_case, document, bytes, text) => {
    await show(document, bytes);
    await share();

    expect(screen.getByText('Dokument nicht geteilt')).toBeOnTheScreen();
    expect(screen.getByText(text)).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Bearbeiten' })).toBeEnabled();
    expect(shareAsync).not.toHaveBeenCalled();
    expect(cachedFiles()).toEqual([]);
    if (bytes !== null) expect(readBytesOf(storedPath(document))).toEqual(bytes);
  });

  // The button to the storage settings: document-pdf.test.tsx.
  it('explains too little storage', async () => {
    container().freeBytes = 5;
    await show(PDF, PDF_BYTES);
    await share();

    expect(screen.getByText(/Zum Teilen müssen mindestens 201 MB/)).toBeOnTheScreen();
    expect(shareAsync).not.toHaveBeenCalled();
  });

  it('explains a share dialog that did not open, without the text of the library', async () => {
    jest.mocked(shareAsync).mockRejectedValue(new Error('test: content://secret'));
    await show(PDF, PDF_BYTES);
    await share();

    expect(screen.getByText(/konnte das Teilen nicht öffnen.*erneut teilen/)).toBeOnTheScreen();
    expect(screen.queryByText(/secret/)).toBeNull();
    // The next try takes the message away.
    await fireEvent.press(button());
    expect(screen.queryByText('Dokument nicht geteilt')).toBeNull();
  });
});

it('waits for a backup, says so, and shares nothing if the user leaves meanwhile', async () => {
  let release = (): void => undefined;
  const backup = appDataLock().runExclusive(
    () => new Promise<void>((resolve) => (release = resolve)),
    { blocksWrites: false },
  );
  await show(PDF, PDF_BYTES);
  await tapAndConfirm();

  expect(await screen.findByText(/Das Teilen beginnt gleich danach/)).toBeOnTheScreen();
  expect(button()).toBeDisabled();
  await blur();
  await act(async () => {
    release();
    await backup;
  });
  await appDataLock().runExclusive(() => Promise.resolve(), { blocksWrites: false });

  expect(cachedFiles()).toEqual([]);
  expect(shareAsync).not.toHaveBeenCalled();
  expect(button()).toBeEnabled();
});
