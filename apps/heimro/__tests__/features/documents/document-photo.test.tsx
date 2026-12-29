// The photo of a document (#478; ADR-0060 §5) as preview on its page and in full view, without a
// navigator; the routes are in document-share.test.tsx (page) and navigation.test.tsx (full view).
// Synthetic data only.
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { Document } from '@nordbrise/home-core';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';
import { AccessibilityInfo, Platform, StyleSheet } from 'react-native';
import { State } from 'react-native-gesture-handler';
import { fireGestureHandler, getByGestureTestId } from 'react-native-gesture-handler/jest-utils';

import {
  DocumentDetailScreen,
  type DocumentDetailDevice,
} from '../../../features/documents/document-detail-screen';
import { DOCUMENT_PHOTO_TEST_ID } from '../../../features/documents/document-photo';
import { DocumentPhotoScreen } from '../../../features/documents/document-photo-screen';
import { PHOTO_GESTURE_IDS, PHOTO_IMAGE_TEST_ID } from '../../../features/photos/zoomable-photo';
import { DataAccessProvider } from '../../../services/data-access/data-access-context';
import { fakeDocumentStore } from '../../../test-support/fake-document-store';
import { refocus } from '../../../test-support/fake-focus';
import { syntheticDocument, syntheticProperty } from '../../../test-support/fake-read-access';

jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), dismissTo: jest.fn() },
  useFocusEffect: jest.requireActual<typeof import('../../../test-support/fake-focus')>(
    '../../../test-support/fake-focus',
  ).fakeUseFocusEffect,
}));

const HOUSE_ID = '01900000-0000-7000-8000-0000000000a1';
const DOCUMENT_ID = '01900000-0000-7000-8000-0000000000f1';
const PDF = syntheticDocument(DOCUMENT_ID, HOUSE_ID, { title: 'Rechnung Therme' });
const IMAGE: Document = { ...PDF, filePath: `document/${DOCUMENT_ID}.jpg`, fileType: 'image' };
const URI = `file:///document/data/files/${IMAGE.filePath}`;
const PHOTO = 'Foto des Dokuments Rechnung Therme';
const UNREADABLE = 'Foto kann nicht angezeigt werden';

const makeCopy = jest.fn<DocumentDetailDevice['makeCopy']>();
const resolvePhotoUri = jest.fn<DocumentDetailDevice['resolvePhotoUri']>();

const DEVICE: DocumentDetailDevice = {
  resolvePhotoUri,
  makeCopy,
  openCopy: jest.fn<DocumentDetailDevice['openCopy']>(),
  shareCopy: jest.fn<DocumentDetailDevice['shareCopy']>(),
  discardCopies: () => Promise.resolve(),
  openStorageSettings: null,
};

/** Shows the page of `document`, or its full view, and hands out the store. */
async function show(view: 'page' | 'full', document = IMAGE) {
  const store = fakeDocumentStore({
    properties: [syntheticProperty(HOUSE_ID, 'Haus')],
    documents: [document],
  });
  await render(
    <DataAccessProvider value={store.access}>
      {view === 'page' ? (
        <DocumentDetailScreen documentId={DOCUMENT_ID} device={DEVICE} />
      ) : (
        <DocumentPhotoScreen documentId={DOCUMENT_ID} resolveUri={resolvePhotoUri} />
      )}
    </DataAccessProvider>,
  );
  return store;
}

const button = (name: string) => screen.getByRole('button', { name });
const TEST_IDS = { page: DOCUMENT_PHOTO_TEST_ID, full: PHOTO_IMAGE_TEST_ID } as const;
const failToLoad = (view: 'page' | 'full') =>
  fireEvent(screen.getByTestId(TEST_IDS[view]), 'error', {
    nativeEvent: { error: 'test: /secret/path' },
  });

/** The transform of the full view, as rendered now. */
function transform(): unknown {
  const { style } = screen.getByTestId(PHOTO_IMAGE_TEST_ID).props;
  return (StyleSheet.flatten(style) as { transform?: unknown }).transform;
}

beforeEach(() => {
  jest.replaceProperty(Platform, 'OS', 'ios');
  jest.mocked(router.push).mockClear();
  jest.mocked(router.back).mockClear();
  makeCopy.mockClear();
  resolvePhotoUri.mockReset().mockReturnValue(URI);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('the preview on the page', () => {
  it('shows the stored file, named for screen readers, and makes no copy', async () => {
    await show('page');

    expect(resolvePhotoUri).toHaveBeenCalledWith(IMAGE.filePath);
    expect(screen.getByTestId(DOCUMENT_PHOTO_TEST_ID).props.source).toEqual({ uri: URI });
    expect(button(PHOTO).props.accessibilityHint).toBe('Öffnet das Foto groß, mit Zoom.');
    expect(makeCopy).not.toHaveBeenCalled();
  });

  it('opens the full view with the ID alone, once for quick taps, and again later', async () => {
    await show('page');
    const photo = button(PHOTO);
    // Both taps before the next render; the second one on another way off the page.
    await act(() => {
      photo.props.onClick({ stopPropagation: () => undefined });
      button('Bearbeiten').props.onClick({ stopPropagation: () => undefined });
    });

    expect(jest.mocked(router.push).mock.calls).toEqual([
      [{ pathname: '/documents/document/photo', params: { documentId: DOCUMENT_ID } }],
    ]);
    await refocus();
    await fireEvent.press(button(PHOTO));
    expect(router.push).toHaveBeenCalledTimes(2);
  });

  it('is not there for a PDF', async () => {
    await show('page', PDF);

    expect(screen.queryByTestId(DOCUMENT_PHOTO_TEST_ID)).toBeNull();
    expect(screen.queryByText(UNREADABLE)).toBeNull();
    expect(resolvePhotoUri).not.toHaveBeenCalled();
  });

  it('gives way to a calm message that keeps the details and the ways to change and share', async () => {
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockClear();
    const store = await show('page');
    await failToLoad('page');

    expect(screen.getByRole('header', { name: UNREADABLE })).toBeOnTheScreen();
    expect(screen.getByText(/fehlt auf dem Gerät oder lässt sich nicht lesen/)).toBeOnTheScreen();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(/secret/)).toBeNull();
    expect(announce).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('header', { name: 'Rechnung Therme' })).toBeOnTheScreen();
    expect(button('Bearbeiten')).toBeEnabled();
    expect(button('Dokument teilen')).toBeEnabled();
    expect(store.documents()).toEqual([IMAGE]);
    expect(store.patches()).toEqual([]);
  });
});

describe('the full view', () => {
  it('shows the stored file with its title and closes once for a double tap', async () => {
    await show('full');

    const image = screen.getByRole('image', { name: PHOTO });
    expect(image.props.source).toEqual({ uri: URI });
    expect(image.props.accessibilityHint).toBe(
      'Mit zwei Fingern oder doppeltem Tippen vergrößern.',
    );
    expect(screen.getByRole('header', { name: 'Rechnung Therme' })).toBeOnTheScreen();
    const close = button('Schließen');
    await act(() => {
      close.props.onClick({ stopPropagation: () => undefined });
      close.props.onClick({ stopPropagation: () => undefined });
    });
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('zooms with a double tap, and stays in place under a swipe, as there is no other photo', async () => {
    await show('full');
    await act(() => {
      fireGestureHandler(getByGestureTestId(PHOTO_GESTURE_IDS.pan), [
        { state: State.BEGAN, translationX: 0, velocityX: 0 },
        { state: State.ACTIVE, translationX: -10, velocityX: -900 },
        // The second one is a move; its end must find nothing to page to.
        { state: State.ACTIVE, translationX: -200, velocityX: -900 },
        { state: State.END, translationX: -200, velocityX: -900 },
      ]);
    });
    expect(transform()).toEqual([{ translateX: 0 }, { translateY: 0 }, { scale: 1 }]);

    await act(() => {
      fireGestureHandler(getByGestureTestId(PHOTO_GESTURE_IDS.doubleTap), [
        { state: State.BEGAN },
        { state: State.ACTIVE },
        { state: State.END },
      ]);
    });
    expect(transform()).toEqual([{ translateX: 0 }, { translateY: 0 }, { scale: 2.5 }]);
  });

  it.each([
    ['a PDF', PDF],
    ['another document', { ...IMAGE, id: '01900000-0000-7000-8000-0000000000f2' }],
  ])('says so for %s and leads back to the list', async (_name, document) => {
    await show('full', document);

    expect(screen.getByRole('header', { name: 'Dokument nicht gefunden' })).toBeOnTheScreen();
    expect(button('Zurück zur Liste')).toBeOnTheScreen();
    expect(resolvePhotoUri).not.toHaveBeenCalled();
  });

  it('keeps the title and the way back when the file cannot be shown', async () => {
    await show('full');
    await failToLoad('full');

    expect(screen.getByRole('header', { name: UNREADABLE })).toBeOnTheScreen();
    expect(screen.queryByText(/secret/)).toBeNull();
    expect(screen.getByRole('header', { name: 'Rechnung Therme' })).toBeOnTheScreen();
    expect(button('Schließen')).toBeEnabled();
  });
});

describe.each(['page', 'full'] as const)('a photo that cannot be shown (%s)', (view) => {
  it('is loaded again on request, with the same message if that fails again', async () => {
    await show(view);
    await failToLoad(view);
    await fireEvent.press(button('Erneut versuchen'));

    expect(screen.queryByText(UNREADABLE)).toBeNull();
    expect(screen.getByTestId(TEST_IDS[view]).props.source).toEqual({ uri: URI });
    await failToLoad(view);
    expect(screen.getByText(UNREADABLE)).toBeOnTheScreen();
  });

  it('gets no retry when the stored path names no file, which trying again cannot change', async () => {
    resolvePhotoUri.mockReturnValue(null);
    await show(view);

    expect(screen.getByText(UNREADABLE)).toBeOnTheScreen();
    expect(screen.queryByTestId(TEST_IDS[view])).toBeNull();
    expect(screen.queryByRole('button', { name: 'Erneut versuchen' })).toBeNull();
  });
});
