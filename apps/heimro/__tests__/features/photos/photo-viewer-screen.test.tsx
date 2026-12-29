// The photo full view without a navigator: reads come from the in-memory fake (`fakeReadAccess`),
// closing is checked as the call of `router.back`, gestures are driven with the gesture handler's
// own `fireGestureHandler`. Here: which photo opens, paging by swipe and by button in the order of
// the wall detail, zoom by double tap and pinch, panning a zoomed photo, stage, date and note,
// a missing file, and deleting a photo over the in-memory `fakePhotoStore` with its dialogs
// answered through `spyOnAlert` (#164). Synthetic data only.
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { DatabaseError, type Photo } from '@nordbrise/home-core';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';
import { useState } from 'react';
import { Animated, StyleSheet } from 'react-native';
import { fireGestureHandler, getByGestureTestId } from 'react-native-gesture-handler/jest-utils';
import { State } from 'react-native-gesture-handler';

import { photoEditorHref } from '../../../features/photo-editor/photo-editor-screen';
import { findWallPhotos, PhotoViewerScreen } from '../../../features/photos/photo-viewer-screen';
import { PHOTO_GESTURE_IDS, PHOTO_IMAGE_TEST_ID } from '../../../features/photos/zoomable-photo';
import { DataAccessProvider } from '../../../services/data-access/data-access-context';
import type { DataAccess } from '../../../services/data-access/data-access';
import {
  RestartRequiredError,
  type Repositories,
} from '../../../services/data-access/guarded-repositories';
import { spyOnAlert } from '../../../test-support/alert-spy';
import { fakePhotoStore, type FakePhotoStore } from '../../../test-support/fake-photo-store';
import { fakeReadAccess, syntheticPhoto } from '../../../test-support/fake-read-access';

jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), dismissTo: jest.fn(), setParams: jest.fn() },
  useFocusEffect: jest.requireActual<typeof import('../../../test-support/fake-focus')>(
    '../../../test-support/fake-focus',
  ).fakeUseFocusEffect,
}));

const WALL_ID = '01900000-0000-7000-8000-000000000002';
const OTHER_WALL_ID = '01900000-0000-7000-8000-000000000004';
const MISSING_ID = '01900000-0000-7000-8000-0000000000ff';

// 22.11.2025 and 23.11.2025, 12:00 UTC.
const DAY_ONE = 1_763_812_800_000;
const DAY_TWO = DAY_ONE + 86_400_000;

// Stored order (`listByWall`, by `takenAt`): finished first, then the two shell photos. The wall
// detail groups by stage, so the viewer pages shell, shell, finished.
const FINISHED = syntheticPhoto('01900000-0000-7000-8000-0000000000a1', WALL_ID, {
  stage: 'finished',
  takenAt: DAY_ONE,
  note: 'Steckdose 30 cm über dem Boden',
});
const SHELL_FIRST = syntheticPhoto('01900000-0000-7000-8000-0000000000a2', WALL_ID, {
  stage: 'shell',
  takenAt: DAY_ONE + 1,
});
const SHELL_SECOND = syntheticPhoto('01900000-0000-7000-8000-0000000000a3', WALL_ID, {
  stage: 'shell',
  takenAt: DAY_TWO,
});
const OTHER_WALL = syntheticPhoto('01900000-0000-7000-8000-0000000000a4', OTHER_WALL_ID);
const ROOM_PHOTO = syntheticPhoto('01900000-0000-7000-8000-0000000000a5', null);

const PHOTOS: readonly Photo[] = [FINISHED, SHELL_FIRST, OTHER_WALL, SHELL_SECOND, ROOM_PHOTO];

/** A URI per stored path, as the device would give one. */
const resolveUri = (filePath: string): string | null => `file:///document/data/files/${filePath}`;

async function renderViewer(
  photoId: string,
  options: { access?: DataAccess; resolve?: (filePath: string) => string | null } = {},
) {
  await render(
    <DataAccessProvider value={options.access ?? fakeReadAccess({ photos: PHOTOS })}>
      <PhotoViewerScreen photoId={photoId} resolveUri={options.resolve ?? resolveUri} />
    </DataAccessProvider>,
  );
}

function image() {
  return screen.getByTestId(PHOTO_IMAGE_TEST_ID);
}

function imageUri(): unknown {
  const source: unknown = image().props.source;
  return typeof source === 'object' && source !== null && 'uri' in source ? source.uri : null;
}

/** The scale and offsets of the image's transform, as rendered now. */
function shownTransform(): { scale: number; x: number; y: number } {
  const style = StyleSheet.flatten(image().props.style) as {
    transform?: readonly Record<string, number>[];
  };
  const entries = Object.assign({}, ...(style.transform ?? [])) as Record<string, number>;
  return { scale: entries.scale ?? 1, x: entries.translateX ?? 0, y: entries.translateY ?? 0 };
}

/** Lays the photo's frame out at 400 × 800, as the device would. */
async function layOut() {
  await fireEvent(image().parent as never, 'layout', {
    nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 800 } },
  });
}

async function swipe(translationX: number, velocityX = 0) {
  await act(() => {
    fireGestureHandler(getByGestureTestId(PHOTO_GESTURE_IDS.pan), [
      { state: State.BEGAN, translationX: 0, velocityX: 0 },
      { state: State.ACTIVE, translationX: translationX / 2, velocityX },
      { state: State.END, translationX, velocityX },
    ]);
  });
}

async function doubleTap() {
  await act(() => {
    fireGestureHandler(getByGestureTestId(PHOTO_GESTURE_IDS.doubleTap), [
      { state: State.BEGAN },
      { state: State.ACTIVE },
      { state: State.END },
    ]);
  });
}

describe('findWallPhotos', () => {
  it('reads the photos of the wall in the order of the wall detail', () => {
    const access = fakeReadAccess({ photos: PHOTOS });
    if (access.kind !== 'ready') throw new Error('expected a ready access');

    const found = findWallPhotos(access.repositories, FINISHED.id);

    expect(found?.photos.map((photo) => photo.id)).toEqual([
      SHELL_FIRST.id,
      SHELL_SECOND.id,
      FINISHED.id,
    ]);
    expect(found?.index).toBe(2);
  });

  it('finds nothing for a photo that is gone or belongs to no wall', () => {
    const access = fakeReadAccess({ photos: PHOTOS });
    if (access.kind !== 'ready') throw new Error('expected a ready access');

    expect(findWallPhotos(access.repositories, MISSING_ID)).toBeNull();
    expect(findWallPhotos(access.repositories, ROOM_PHOTO.id)).toBeNull();
  });

  it('finds nothing if the wall no longer lists the photo', () => {
    const repositories = {
      photo: { findById: () => SHELL_FIRST, listByWall: () => [SHELL_SECOND] },
    } as unknown as Repositories;

    expect(findWallPhotos(repositories, SHELL_FIRST.id)).toBeNull();
  });
});

describe('PhotoViewerScreen', () => {
  beforeEach(() => {
    jest.mocked(router.back).mockClear();
  });

  it('opens the tapped photo with its stage, date, note and position', async () => {
    await renderViewer(FINISHED.id);

    expect(imageUri()).toBe(`file:///document/data/files/${FINISHED.filePath}`);
    expect(screen.getByText('Foto 3 von 3')).toBeOnTheScreen();
    expect(screen.getByText('Fertig')).toBeOnTheScreen();
    expect(screen.getByText('Aufgenommen am 22.11.2025')).toBeOnTheScreen();
    expect(screen.getByText('Steckdose 30 cm über dem Boden')).toBeOnTheScreen();
  });

  it('labels the photo for screen readers and offers closing as a button', async () => {
    await renderViewer(SHELL_FIRST.id);

    expect(
      screen.getByRole('image', { name: 'Foto 1 von 3, Rohbau, aufgenommen am 22.11.2025' }),
    ).toBeOnTheScreen();
    expect(image().props.accessibilityHint).toBe(
      'Mit zwei Fingern oder doppeltem Tippen vergrößern. Zum vorigen oder nächsten Foto nach rechts oder links wischen.',
    );

    await fireEvent.press(screen.getByRole('button', { name: 'Schließen' }));

    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('opens the shown photo in the photo editor with "Markierungen"', async () => {
    jest.mocked(router.push).mockClear();
    await renderViewer(SHELL_SECOND.id);

    await fireEvent.press(
      screen.getByRole('button', { name: 'Markierungen auf Foto 2 von 3 ansehen' }),
    );

    expect(router.push).toHaveBeenCalledWith(photoEditorHref(SHELL_SECOND.id));
  });

  it('shows no note line for a photo without a note', async () => {
    await renderViewer(SHELL_FIRST.id);

    expect(screen.queryByText('Steckdose 30 cm über dem Boden')).toBeNull();
  });

  it('pages to the next and previous photo of the same wall with a swipe', async () => {
    await renderViewer(SHELL_FIRST.id);
    await layOut();

    await swipe(-200);
    expect(imageUri()).toBe(`file:///document/data/files/${SHELL_SECOND.filePath}`);
    expect(screen.getByText('Foto 2 von 3')).toBeOnTheScreen();

    await swipe(-30, -900);
    expect(imageUri()).toBe(`file:///document/data/files/${FINISHED.filePath}`);

    await swipe(200);
    expect(imageUri()).toBe(`file:///document/data/files/${SHELL_SECOND.filePath}`);
  });

  it('stays on the photo after a short swipe and at the ends of the wall', async () => {
    await renderViewer(SHELL_FIRST.id);
    await layOut();

    await swipe(-30);
    expect(screen.getByText('Foto 1 von 3')).toBeOnTheScreen();

    await swipe(200);
    expect(screen.getByText('Foto 1 von 3')).toBeOnTheScreen();
    expect(shownTransform()).toEqual({ scale: 1, x: 0, y: 0 });
  });

  it('lets the unzoomed photo follow the finger sideways and go back', async () => {
    await renderViewer(SHELL_FIRST.id);
    await layOut();
    const setValue = jest.spyOn(Animated.Value.prototype, 'setValue');

    await act(() => {
      fireGestureHandler(getByGestureTestId(PHOTO_GESTURE_IDS.pan), [
        { state: State.BEGAN, translationX: 0, velocityX: 0 },
        { state: State.ACTIVE, translationX: -5, velocityX: 0 },
        { state: State.ACTIVE, translationX: -20, velocityX: 0 },
        { state: State.END, translationX: -20, velocityX: 0 },
      ]);
    });

    expect(setValue).toHaveBeenCalledWith(-20);
    setValue.mockRestore();
    expect(shownTransform()).toEqual({ scale: 1, x: 0, y: 0 });
  });

  it('pages with the buttons too, disabled at the first and the last photo', async () => {
    await renderViewer(SHELL_FIRST.id);

    const previous = screen.getByRole('button', { name: 'Vorheriges Foto' });
    expect(previous).toBeDisabled();

    await fireEvent.press(screen.getByRole('button', { name: 'Nächstes Foto' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Nächstes Foto' }));

    expect(screen.getByText('Foto 3 von 3')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Nächstes Foto' })).toBeDisabled();

    await fireEvent.press(screen.getByRole('button', { name: 'Vorheriges Foto' }));
    expect(screen.getByText('Foto 2 von 3')).toBeOnTheScreen();
  });

  it('zooms in and out with a double tap', async () => {
    await renderViewer(SHELL_FIRST.id);
    await layOut();

    await doubleTap();
    expect(shownTransform().scale).toBe(2.5);

    await doubleTap();
    expect(shownTransform()).toEqual({ scale: 1, x: 0, y: 0 });
  });

  it('zooms with a pinch, no further than the maximum', async () => {
    await renderViewer(SHELL_FIRST.id);
    await layOut();

    await act(() => {
      fireGestureHandler(getByGestureTestId(PHOTO_GESTURE_IDS.pinch), [
        { state: State.BEGAN },
        { state: State.ACTIVE, scale: 2 },
        { state: State.ACTIVE, scale: 9 },
        { state: State.END, scale: 9 },
      ]);
    });

    expect(shownTransform().scale).toBe(4);
  });

  it('moves a zoomed photo instead of paging, no further than its edge', async () => {
    await renderViewer(SHELL_FIRST.id);
    await layOut();
    await doubleTap();

    await act(() => {
      fireGestureHandler(getByGestureTestId(PHOTO_GESTURE_IDS.pan), [
        { state: State.BEGAN, translationX: 0, translationY: 0 },
        { state: State.ACTIVE, translationX: -10, translationY: 0, velocityX: -900 },
        { state: State.ACTIVE, translationX: -1000, translationY: 100, velocityX: -900 },
        { state: State.END, translationX: -1000, translationY: 100, velocityX: -900 },
      ]);
    });

    // 400 × 800 at 2.5: up to 300 sideways and 600 up or down.
    expect(shownTransform()).toEqual({ scale: 2.5, x: -300, y: 100 });
    expect(screen.getByText('Foto 1 von 3')).toBeOnTheScreen();
  });

  it('opens the next photo unzoomed', async () => {
    await renderViewer(SHELL_FIRST.id);
    await layOut();
    await doubleTap();

    await fireEvent.press(screen.getByRole('button', { name: 'Nächstes Foto' }));

    expect(shownTransform()).toEqual({ scale: 1, x: 0, y: 0 });
  });

  it('explains a missing file instead of crashing, and loads it again on retry', async () => {
    const access = fakeReadAccess({ photos: PHOTOS });
    await renderViewer(SHELL_FIRST.id, { access });

    await fireEvent(image(), 'error', { nativeEvent: { error: 'file not found' } });

    expect(
      screen.getByRole('header', { name: 'Foto kann nicht angezeigt werden' }),
    ).toBeOnTheScreen();
    expect(
      screen.getByText(
        'Die Bilddatei dieses Fotos fehlt auf dem Gerät oder lässt sich nicht lesen. Stufe, Datum und Notiz sind weiter gespeichert, Heimro hat nichts verändert. Erneut versuchen. Klappt es wieder nicht, den Support kontaktieren.',
      ),
    ).toBeOnTheScreen();
    expect(screen.queryByText('file not found')).toBeNull();
    // Stage and date stay, and the other photos of the wall can still be reached.
    expect(screen.getByText('Rohbau')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Nächstes Foto' })).toBeEnabled();

    await fireEvent.press(screen.getByRole('button', { name: 'Erneut versuchen' }));

    expect(image()).toBeOnTheScreen();
    expect(screen.queryByText('Foto kann nicht angezeigt werden')).toBeNull();
  });

  it('keeps the message to the photo whose file failed', async () => {
    await renderViewer(SHELL_FIRST.id);

    await fireEvent(image(), 'error', { nativeEvent: { error: 'unreadable' } });
    await fireEvent.press(screen.getByRole('button', { name: 'Nächstes Foto' }));

    expect(imageUri()).toBe(`file:///document/data/files/${SHELL_SECOND.filePath}`);

    await fireEvent.press(screen.getByRole('button', { name: 'Vorheriges Foto' }));

    expect(screen.getByText('Foto kann nicht angezeigt werden')).toBeOnTheScreen();
  });

  it('shows the message without retry for a file path that gives no URI', async () => {
    await renderViewer(SHELL_FIRST.id, { resolve: () => null });

    expect(screen.getByText('Foto kann nicht angezeigt werden')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Erneut versuchen' })).toBeNull();
  });

  it('says that the photo is gone for an unknown ID, with the way back to Home', async () => {
    await renderViewer(MISSING_ID);

    expect(screen.getByRole('header', { name: 'Foto nicht gefunden' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Zu Home' })).toBeOnTheScreen();
  });

  describe('deleting a photo (#164)', () => {
    /**
     * The viewer over `store`, opened on `photoId`; `router.setParams` changes the route's
     * `photoId` as Expo Router would.
     */
    async function renderDeletable(store: FakePhotoStore, photoId: string) {
      function Route() {
        const [param, setParam] = useState(photoId);
        jest.mocked(router.setParams).mockImplementation((params: object) => {
          if ('photoId' in params && typeof params.photoId === 'string') setParam(params.photoId);
        });
        return <PhotoViewerScreen photoId={param} resolveUri={resolveUri} />;
      }
      await render(
        <DataAccessProvider value={store.access}>
          <Route />
        </DataAccessProvider>,
      );
    }

    const deleteButton = () => screen.getByRole('button', { name: /^Foto \d von \d löschen$/ });

    beforeEach(() => {
      jest.mocked(router.setParams).mockReset();
      jest.restoreAllMocks();
    });

    it('offers "Foto löschen" with a label that names the photo for screen readers', async () => {
      await renderDeletable(fakePhotoStore(PHOTOS), SHELL_SECOND.id);

      expect(screen.getByText('Foto löschen')).toBeOnTheScreen();
      expect(screen.getByRole('button', { name: 'Foto 2 von 3 löschen' })).toBeOnTheScreen();
    });

    it('asks first and names what is drawn on the photo; "Abbrechen" writes nothing', async () => {
      const store = fakePhotoStore(PHOTOS, {
        [SHELL_SECOND.id]: { annotation: 2, measurement: 1 },
      });
      const alert = spyOnAlert();
      await renderDeletable(store, SHELL_SECOND.id);

      await fireEvent.press(deleteButton());

      expect(alert.last().title).toBe('„Foto vom 23.11.2025“ löschen?');
      expect(alert.last().message).toBe(
        'Das Foto kommt mit allem, was darauf eingezeichnet ist, in den Papierkorb: 2 Einzeichnungen, 1 Maß. Von dort lässt sich alles wiederherstellen.',
      );

      await alert.press('Abbrechen');

      expect(store.calls).toEqual([`count ${SHELL_SECOND.id}`]);
      expect(store.activeIds()).toContain(SHELL_SECOND.id);
      expect(imageUri()).toBe(`file:///document/data/files/${SHELL_SECOND.filePath}`);
      expect(router.back).not.toHaveBeenCalled();
    });

    it('after "Löschen" shows the next photo of the wall', async () => {
      const store = fakePhotoStore(PHOTOS);
      const alert = spyOnAlert();
      await renderDeletable(store, SHELL_SECOND.id);

      await fireEvent.press(deleteButton());
      expect(alert.last().message).toBe(
        'Das Foto kommt in den Papierkorb. Von dort lässt es sich wiederherstellen.',
      );
      await alert.press('Löschen');

      expect(store.activeIds()).not.toContain(SHELL_SECOND.id);
      expect(router.setParams).toHaveBeenCalledWith({ photoId: FINISHED.id });
      expect(imageUri()).toBe(`file:///document/data/files/${FINISHED.filePath}`);
      expect(screen.getByText('Foto 2 von 2')).toBeOnTheScreen();
    });

    it('shows the previous photo after deleting the last one of the wall', async () => {
      const store = fakePhotoStore(PHOTOS);
      const alert = spyOnAlert();
      await renderDeletable(store, SHELL_FIRST.id);
      await fireEvent.press(screen.getByRole('button', { name: 'Nächstes Foto' }));
      await fireEvent.press(screen.getByRole('button', { name: 'Nächstes Foto' }));

      await fireEvent.press(deleteButton());
      await alert.press('Löschen');

      expect(store.activeIds()).not.toContain(FINISHED.id);
      expect(imageUri()).toBe(`file:///document/data/files/${SHELL_SECOND.filePath}`);
      expect(screen.getByText('Foto 2 von 2')).toBeOnTheScreen();
    });

    it('closes the full view after deleting the only photo of the wall', async () => {
      const store = fakePhotoStore([OTHER_WALL]);
      const alert = spyOnAlert();
      await renderDeletable(store, OTHER_WALL.id);

      await fireEvent.press(deleteButton());
      await alert.press('Löschen');

      expect(store.activeIds()).toEqual([]);
      expect(router.back).toHaveBeenCalledTimes(1);
      expect(router.setParams).not.toHaveBeenCalled();
    });

    it('explains a failed write and keeps the photo as it was', async () => {
      const store = fakePhotoStore(PHOTOS);
      store.queueMoveFailure(
        new DatabaseError({
          code: 'write-failed',
          step: 'statement',
          reason: 'error',
          entity: 'photo',
        }),
      );
      const alert = spyOnAlert();
      await renderDeletable(store, SHELL_SECOND.id);

      await fireEvent.press(deleteButton());
      await alert.press('Löschen');

      expect(alert.last().title).toBe('Nicht gelöscht');
      expect(alert.last().message).not.toContain('write-failed');
      await alert.press('Schließen');

      expect(store.activeIds()).toEqual(PHOTOS.map(({ id }) => id));
      expect(imageUri()).toBe(`file:///document/data/files/${SHELL_SECOND.filePath}`);
      expect(screen.getByText('Foto 2 von 3')).toBeOnTheScreen();
      expect(router.back).not.toHaveBeenCalled();
      expect(router.setParams).not.toHaveBeenCalled();
    });

    it('reads the wall again when the photo was gone already', async () => {
      const store = fakePhotoStore(PHOTOS);
      store.queueMoveFailure(
        new DatabaseError({ code: 'entity-deleted', entity: 'photo', id: SHELL_FIRST.id }),
      );
      const alert = spyOnAlert();
      await renderDeletable(store, SHELL_SECOND.id);
      await fireEvent.press(screen.getByRole('button', { name: 'Vorheriges Foto' }));

      await fireEvent.press(deleteButton());
      await alert.press('Löschen');
      expect(alert.last().message).toBe(
        'Der Eintrag ist schon gelöscht oder liegt im Papierkorb. Es wurde nichts geändert. Neu laden, um den aktuellen Stand zu sehen.',
      );
      await alert.press('Neu laden');

      expect(imageUri()).toBe(`file:///document/data/files/${SHELL_FIRST.filePath}`);
      expect(screen.getByText('Foto 1 von 3')).toBeOnTheScreen();
    });

    describe('after an uncertain commit (#179)', () => {
      const commitUncertain = () =>
        new DatabaseError({
          code: 'write-failed',
          step: 'commit',
          reason: 'error',
          entity: 'photo',
        });

      /** Deletes the shown photo, the COMMIT reports an error, and the user taps "Neu laden". */
      async function deleteUncertain(alert: ReturnType<typeof spyOnAlert>) {
        await fireEvent.press(deleteButton());
        await alert.press('Löschen');
        expect(alert.last().title).toBe('Löschen nicht bestätigt');
        await alert.press('Neu laden');
      }

      it('shows the next photo when the photo of the route is gone', async () => {
        const store = fakePhotoStore(PHOTOS);
        store.queueMoveFailure(commitUncertain(), { applied: true });
        const alert = spyOnAlert();
        await renderDeletable(store, SHELL_SECOND.id);

        await deleteUncertain(alert);

        expect(store.activeIds()).not.toContain(SHELL_SECOND.id);
        expect(screen.queryByText('Foto nicht gefunden')).toBeNull();
        expect(router.setParams).toHaveBeenCalledWith({ photoId: FINISHED.id });
        expect(imageUri()).toBe(`file:///document/data/files/${FINISHED.filePath}`);
        expect(screen.getByText('Foto 2 von 2')).toBeOnTheScreen();
      });

      it('shows the previous photo when the last photo of the wall is gone', async () => {
        const store = fakePhotoStore(PHOTOS);
        store.queueMoveFailure(commitUncertain(), { applied: true });
        const alert = spyOnAlert();
        await renderDeletable(store, FINISHED.id);

        await deleteUncertain(alert);

        expect(screen.queryByText('Foto nicht gefunden')).toBeNull();
        expect(router.setParams).toHaveBeenCalledWith({ photoId: SHELL_SECOND.id });
        expect(imageUri()).toBe(`file:///document/data/files/${SHELL_SECOND.filePath}`);
        expect(screen.getByText('Foto 2 von 2')).toBeOnTheScreen();
      });

      it('closes the full view when the only photo of the wall is gone', async () => {
        const store = fakePhotoStore([OTHER_WALL]);
        store.queueMoveFailure(commitUncertain(), { applied: true });
        const alert = spyOnAlert();
        await renderDeletable(store, OTHER_WALL.id);

        await deleteUncertain(alert);

        expect(store.activeIds()).toEqual([]);
        expect(router.back).toHaveBeenCalledTimes(1);
        expect(router.setParams).not.toHaveBeenCalled();
      });

      it('keeps the photo and writes nothing more when it is still there', async () => {
        const store = fakePhotoStore(PHOTOS);
        store.queueMoveFailure(commitUncertain());
        const alert = spyOnAlert();
        await renderDeletable(store, SHELL_SECOND.id);

        await deleteUncertain(alert);

        expect(store.calls).toEqual([`count ${SHELL_SECOND.id}`, `move ${SHELL_SECOND.id}`]);
        expect(store.activeIds()).toContain(SHELL_SECOND.id);
        expect(imageUri()).toBe(`file:///document/data/files/${SHELL_SECOND.filePath}`);
        expect(screen.getByText('Foto 2 von 3')).toBeOnTheScreen();
        expect(router.back).not.toHaveBeenCalled();
        expect(router.setParams).not.toHaveBeenCalled();
      });

      it('explains a failed read and stays; "Erneut versuchen" checks again', async () => {
        const store = fakePhotoStore(PHOTOS);
        store.queueMoveFailure(commitUncertain(), { applied: true });
        const alert = spyOnAlert();
        await renderDeletable(store, SHELL_SECOND.id);
        store.queueFindFailure(new DatabaseError({ code: 'read-failed', entity: 'photo' }));

        await deleteUncertain(alert);

        expect(alert.last().title).toBe('Daten nicht geladen');
        expect(alert.last().message).not.toContain('read-failed');
        expect(router.back).not.toHaveBeenCalled();
        expect(router.setParams).not.toHaveBeenCalled();
        expect(screen.queryByText('Foto nicht gefunden')).toBeNull();
        expect(imageUri()).toBe(`file:///document/data/files/${SHELL_SECOND.filePath}`);

        await alert.press('Erneut versuchen');

        expect(router.setParams).toHaveBeenCalledWith({ photoId: FINISHED.id });
        expect(imageUri()).toBe(`file:///document/data/files/${FINISHED.filePath}`);
      });

      it('leaves the view as it is when the user closes the read error', async () => {
        const store = fakePhotoStore(PHOTOS);
        store.queueMoveFailure(commitUncertain(), { applied: true });
        const alert = spyOnAlert();
        await renderDeletable(store, SHELL_SECOND.id);
        store.queueFindFailure(new RestartRequiredError());

        await deleteUncertain(alert);

        expect(alert.last().title).toBe('Bitte Heimro neu starten');
        expect(alert.last().buttons.map(({ text }) => text)).toEqual(['Schließen']);
        await alert.press('Schließen');

        expect(router.back).not.toHaveBeenCalled();
        expect(router.setParams).not.toHaveBeenCalled();
        expect(screen.getByText('Foto 2 von 3')).toBeOnTheScreen();
      });
    });
  });

  it('maps a failed read to a message with a retry, never the raw error', async () => {
    const failing = {
      kind: 'ready',
      repositories: {
        photo: {
          findById: () => {
            throw new DatabaseError({ code: 'read-failed', entity: 'photo' });
          },
        },
      },
      newId: () => MISSING_ID,
    } as unknown as DataAccess;

    await renderViewer(SHELL_FIRST.id, { access: failing });

    expect(screen.queryByTestId(PHOTO_IMAGE_TEST_ID)).toBeNull();
    expect(screen.queryByText('read-failed')).toBeNull();
    expect(screen.getByRole('button', { name: 'Erneut versuchen' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Zu Home' })).toBeOnTheScreen();
  });
});
