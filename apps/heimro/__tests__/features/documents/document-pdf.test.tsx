// Opening the PDF of a document from its page (#478; ADR-0060 §5, §9 guards 6 and 8, the parts of the
// page), without a navigator. The notice is the real one, answered through `spyOnAlert`. Synthetic data
// only.
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { AccessibilityInfo, Platform } from 'react-native';

import {
  DocumentDetailScreen,
  type DocumentDetailDevice,
} from '../../../features/documents/document-detail-screen';
import { DataAccessProvider } from '../../../services/data-access/data-access-context';
import { takeOpenConfirmation } from '../../../services/documents/document-open-confirmation';
import type { OpenPdfResult } from '../../../services/documents/expo-document-viewer';
import type {
  DocumentCopy,
  DocumentCopyResult,
} from '../../../services/documents/make-document-copy';
import { spyOnAlert, type AlertSpy } from '../../../test-support/alert-spy';
import { fakeDocumentStore } from '../../../test-support/fake-document-store';
import { blur, refocus } from '../../../test-support/fake-focus';
import { syntheticDocument, syntheticProperty } from '../../../test-support/fake-read-access';

jest.mock('expo-router', () => ({
  router: { push: jest.fn(), dismissTo: jest.fn() },
  useFocusEffect: jest.requireActual<typeof import('../../../test-support/fake-focus')>(
    '../../../test-support/fake-focus',
  ).fakeUseFocusEffect,
}));

const HOUSE_ID = '01900000-0000-7000-8000-0000000000a1';
const DOCUMENT_ID = '01900000-0000-7000-8000-0000000000f1';
const PDF = syntheticDocument(DOCUMENT_ID, HOUSE_ID, { title: 'Rechnung Therme' });
const IMAGE = { ...PDF, filePath: `document/${DOCUMENT_ID}.jpg`, fileType: 'image' as const };
/** Stands in for the branded copy; the real one is tested with `makeDocumentCopy`. */
const COPY = { path: '/cache/copy' } as unknown as DocumentCopy;
const MADE: DocumentCopyResult = { ok: true, copy: COPY };
const LABEL = { android: 'PDF in anderer App öffnen', ios: 'PDF öffnen' } as const;

const makeCopy = jest.fn<DocumentDetailDevice['makeCopy']>();
const discardCopies = jest.fn<DocumentDetailDevice['discardCopies']>();
const shareCopy = jest.fn<DocumentDetailDevice['shareCopy']>();
const openStorageSettings = jest.fn<() => Promise<boolean>>();
/** The document each opening was confirmed for, or null; as the adapter reads it. */
const opened: (string | null)[] = [];
let result: OpenPdfResult;
let alerts: AlertSpy;

const DEVICE: DocumentDetailDevice = {
  // The photo is tested in document-photo.test.tsx.
  resolvePhotoUri: () => null,
  makeCopy,
  openCopy: (copy, confirmation) => {
    expect(copy).toBe(COPY);
    opened.push(takeOpenConfirmation(confirmation));
    return Promise.resolve(result);
  },
  shareCopy,
  discardCopies,
  openStorageSettings,
};

async function show(document = PDF, device = DEVICE) {
  const store = fakeDocumentStore({
    properties: [syntheticProperty(HOUSE_ID, 'Haus')],
    documents: [document],
  });
  await render(
    <DataAccessProvider value={store.access}>
      <DocumentDetailScreen documentId={DOCUMENT_ID} device={device} />
    </DataAccessProvider>,
  );
}

const button = (name: string) => screen.getByRole('button', { name });
const press = (name: string) => fireEvent.press(button(name));

/** A copy that is finished only when the test says so. */
function slowCopy(): (made: DocumentCopyResult) => Promise<void> {
  let finish = (_made: DocumentCopyResult): void => undefined;
  makeCopy.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
  return (made) =>
    act(async () => {
      finish(made);
      await Promise.resolve();
    });
}

beforeEach(() => {
  makeCopy.mockReset().mockResolvedValue(MADE);
  discardCopies.mockReset().mockResolvedValue(undefined);
  shareCopy.mockReset().mockResolvedValue(undefined);
  openStorageSettings.mockReset().mockResolvedValue(true);
  opened.length = 0;
  result = { ok: true };
  alerts = spyOnAlert();
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('on Android', () => {
  beforeEach(() => {
    jest.replaceProperty(Platform, 'OS', 'android');
  });

  it('says before every opening that the file leaves Heimro, and opens after "Öffnen"', async () => {
    await show();
    expect(screen.getByText('In anderer App öffnen')).toBeOnTheScreen();

    for (const time of [1, 2]) {
      await press(LABEL.android);
      expect(alerts.shown()).toHaveLength(time);
      expect(alerts.last().title).toBe('PDF in anderer App öffnen?');
      expect(alerts.last().message).toMatch(
        /verlässt Heimro dabei unverschlüsselt und unverändert/,
      );
      expect(alerts.last().message).toMatch(/kann sie lesen.*bestimmt Android die App/);
      // Nothing about "do not ask again".
      expect(alerts.last().buttons.map(({ text }) => text)).toEqual(['Abbrechen', 'Öffnen']);
      expect(makeCopy).toHaveBeenCalledTimes(time - 1);
      expect(opened).toHaveLength(time - 1);

      await alerts.press('Öffnen');
      expect(makeCopy).toHaveBeenLastCalledWith(PDF, expect.anything());
      expect(opened).toHaveLength(time);
    }

    // Each opening had a confirmation of its own, for this document.
    expect(opened).toEqual([DOCUMENT_ID, DOCUMENT_ID]);
    expect(screen.queryByText('PDF nicht geöffnet')).toBeNull();
  });

  it.each([
    ['"Abbrechen"', () => alerts.press('Abbrechen')],
    ['closing the notice', () => alerts.dismiss()],
  ])('makes no copy and opens nothing after %s, and asks again later', async (_name, leave) => {
    await show();
    await press(LABEL.android);
    await leave();

    expect(makeCopy).not.toHaveBeenCalled();
    expect(opened).toEqual([]);
    await press(LABEL.android);
    expect(alerts.shown()).toHaveLength(2);
  });

  it('shows one notice for a double tap', async () => {
    await show();
    const open = button(LABEL.android);
    await act(() => {
      open.props.onClick({ stopPropagation: () => undefined });
      open.props.onClick({ stopPropagation: () => undefined });
    });

    expect(alerts.shown()).toHaveLength(1);
  });

  it('makes no copy when the user confirms a notice after leaving the page', async () => {
    await show();
    await press(LABEL.android);
    await blur();
    await alerts.press('Öffnen');

    expect(makeCopy).not.toHaveBeenCalled();
  });

  it('offers the storage settings when there is too little storage', async () => {
    makeCopy.mockResolvedValue({
      ok: false,
      failure: { code: 'insufficient-storage', bytesNeeded: 201_000_000, bytesAvailable: 5 },
    });
    await show();
    await press(LABEL.android);
    await alerts.press('Öffnen');

    expect(opened).toEqual([]);
    expect(screen.getByText(/mindestens 201 MB/)).toBeOnTheScreen();
    await press('Speicher verwalten');
    expect(openStorageSettings).toHaveBeenCalledTimes(1);
  });

  it('offers the storage settings when there is too little storage to share, too', async () => {
    makeCopy.mockResolvedValue({
      ok: false,
      failure: { code: 'insufficient-storage', bytesNeeded: 201_000_000, bytesAvailable: 5 },
    });
    await show();
    await press('Dokument teilen');
    await alerts.press('Teilen');

    expect(shareCopy).not.toHaveBeenCalled();
    expect(screen.getByText(/Zum Teilen müssen mindestens 201 MB/)).toBeOnTheScreen();
    await press('Speicher verwalten');
    expect(openStorageSettings).toHaveBeenCalledTimes(1);
  });

  it('says that no app shows a PDF, and keeps the details and the way to change them', async () => {
    result = { ok: false, code: 'no-viewer' };
    await show();
    await press(LABEL.android);
    await alerts.press('Öffnen');

    expect(screen.getByText(/^Keine App auf diesem Gerät/)).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: 'Rechnung Therme' })).toBeOnTheScreen();
    expect(button('Bearbeiten')).toBeEnabled();
    expect(button(LABEL.android)).toBeEnabled();
  });

  it('closes that message on request', async () => {
    result = { ok: false, code: 'no-viewer' };
    await show();
    await press(LABEL.android);
    await alerts.press('Öffnen');
    await press('Schließen');

    expect(screen.queryByText('PDF nicht geöffnet')).toBeNull();
    expect(button(LABEL.android)).toBeEnabled();
  });
});

describe.each([
  ['android', 'no-viewer'],
  ['ios', 'cannot-preview'],
] as const)('the way out on %s after %s', (os, code) => {
  it('is sharing, which asks first and makes a copy of its own', async () => {
    jest.replaceProperty(Platform, 'OS', os);
    result = { ok: false, code };
    await show();
    await press(LABEL[os]);
    if (os === 'android') await alerts.press('Öffnen');
    // The button in the message; the one of the page reads "Dokument teilen".
    await press('Teilen');

    expect(alerts.last().title).toBe('Dokument teilen?');
    expect(shareCopy).not.toHaveBeenCalled();
    await alerts.press('Teilen');

    expect(makeCopy).toHaveBeenCalledTimes(2);
    expect(shareCopy).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('PDF nicht geöffnet')).toBeNull();
  });
});

describe('on iOS', () => {
  beforeEach(() => {
    jest.replaceProperty(Platform, 'OS', 'ios');
  });

  it('opens without a notice, since the copy goes to no other app', async () => {
    await show();
    expect(screen.getByText('Öffnen')).toBeOnTheScreen();
    await press(LABEL.ios);

    expect(alerts.shown()).toEqual([]);
    expect(makeCopy).toHaveBeenCalledTimes(1);
    expect(opened).toEqual([null]);
  });

  it('says while it prepares the file, and takes no second tap meanwhile', async () => {
    const finish = slowCopy();
    await show();
    await press(LABEL.ios);

    expect(screen.getByText('PDF wird vorbereitet …')).toBeOnTheScreen();
    expect(button(LABEL.ios)).toBeDisabled();
    await finish(MADE);

    expect(screen.queryByText('PDF wird vorbereitet …')).toBeNull();
    expect(button(LABEL.ios)).toBeEnabled();
    expect(opened).toEqual([null]);
  });

  it('says that it waits while another operation holds the data, then that it prepares', async () => {
    const finish = slowCopy();
    await show();
    await press(LABEL.ios);
    const { onPhase } = makeCopy.mock.calls[0]![1];
    await act(() => onPhase('waiting'));

    expect(screen.getByText(/beendet noch einen anderen Vorgang. Das PDF/)).toBeOnTheScreen();
    expect(button(LABEL.ios)).toBeDisabled();
    await act(() => onPhase('working'));
    expect(screen.getByText('PDF wird vorbereitet …')).toBeOnTheScreen();
    await finish(MADE);
    expect(opened).toEqual([null]);
  });

  it.each([
    ['cannot-preview', /^Das Gerät kann dieses PDF nicht anzeigen/],
    // Also the answer while a preview is still open.
    ['failed', /Ist noch ein PDF geöffnet, es zuerst schließen/],
  ] as const)('explains %s, reads it out, and forgets it with the next try', async (code, text) => {
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockClear();
    result = { ok: false, code };
    await show();
    await press(LABEL.ios);

    expect(screen.getByText(text)).toBeOnTheScreen();
    expect(announce).toHaveBeenCalledTimes(1);
    result = { ok: true };
    await press(LABEL.ios);
    expect(screen.queryByText('PDF nicht geöffnet')).toBeNull();
  });

  it('explains a missing file and deletes nothing', async () => {
    makeCopy.mockResolvedValue({ ok: false, failure: { code: 'file-missing' } });
    await show();
    await press(LABEL.ios);

    expect(screen.getByText(/fehlt auf dem Gerät/)).toBeOnTheScreen();
    expect(button('Bearbeiten')).toBeEnabled();
    expect(opened).toEqual([]);
    expect(discardCopies).not.toHaveBeenCalled();
  });

  it('leaves out the storage button, since iOS has no settings to open', async () => {
    makeCopy.mockResolvedValue({
      ok: false,
      failure: { code: 'insufficient-storage', bytesNeeded: 201_000_000, bytesAvailable: 5 },
    });
    await show(PDF, { ...DEVICE, openStorageSettings: null });
    await press(LABEL.ios);

    expect(screen.getByText(/mindestens 201 MB/)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Speicher verwalten' })).toBeNull();
  });

  it('shows none of the text of an unexpected error', async () => {
    makeCopy.mockRejectedValue(new Error('test: /secret/path'));
    await show();
    await press(LABEL.ios);

    expect(screen.getByText(/unerwarteter Fehler/)).toBeOnTheScreen();
    expect(screen.queryByText(/secret/)).toBeNull();
  });
});

describe('leaving the page', () => {
  beforeEach(() => {
    jest.replaceProperty(Platform, 'OS', 'ios');
  });

  it.each([
    ['for another page or tab', blur],
    ['for good', () => screen.unmount()],
  ])('deletes the copy %s', async (_name, leave) => {
    await show();
    await press(LABEL.ios);
    expect(discardCopies).not.toHaveBeenCalled();
    await leave();

    expect(discardCopies).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a finished copy', MADE],
    ['a failure', { ok: false, failure: { code: 'io-failed' } } as DocumentCopyResult],
  ])('opens and says nothing any more, even back on the page, with %s', async (_name, made) => {
    const finish = slowCopy();
    await show();
    await press(LABEL.ios);
    await blur();
    await refocus();
    expect(button(LABEL.ios)).toBeEnabled();
    await finish(made);

    expect(opened).toEqual([]);
    expect(screen.queryByText('PDF nicht geöffnet')).toBeNull();
    await press(LABEL.ios);
    expect(opened).toEqual([null]);
  });

  it('calls the waiting copy off, which then says nothing any more', async () => {
    const finish = slowCopy();
    await show();
    await press(LABEL.ios);
    const { signal, onPhase } = makeCopy.mock.calls[0]![1];
    expect(signal.aborted).toBe(false);
    await blur();

    expect(signal.aborted).toBe(true);
    await refocus();
    await act(() => onPhase('waiting'));
    expect(button(LABEL.ios)).toBeEnabled();
    await finish({ ok: false, failure: { code: 'cancelled' } });
    expect(screen.queryByText('PDF nicht geöffnet')).toBeNull();
  });
});

it('offers no opening for a photo', async () => {
  await show(IMAGE);

  expect(screen.queryByRole('button', { name: /öffnen/ })).toBeNull();
  expect(button('Bearbeiten')).toBeOnTheScreen();
});
