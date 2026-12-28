// The wall detail without a navigator (#187): reads come from the in-memory fake
// (`fakeReadAccess`), opening the full view is checked as the call of `router.push`, and coming
// back is played with `refocus`. Here: the photos grouped by stage with heading, preview, date and
// note, the screen-reader labels, the empty state, a failed photo read (also an unknown stage) with
// its retry, a missing file, that the list is read again on return, and deleting a photo over the
// in-memory `fakePhotoStore` with its dialogs answered through `spyOnAlert` (#176). Synthetic data
// only.
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { DatabaseError, type Photo } from '@nordbrise/home-core';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';

import { overlayHref } from '../../../features/overlay/overlay-selection';
import { photoEditorHref } from '../../../features/photo-editor/photo-editor-screen';
import { editPhotoHref } from '../../../features/photos/edit-photo-screen';
import { photoViewerHref } from '../../../features/photos/photo-viewer';
import type { PhotoCaptureService } from '../../../features/photos/use-photo-capture';
import {
  WALL_PHOTO_PREVIEW_TEST_ID,
  WALL_PHOTO_UNAVAILABLE_TEST_ID,
  WallDetailScreen,
} from '../../../features/walls/wall-detail-screen';
import type { DataAccess } from '../../../services/data-access/data-access';
import { DataAccessProvider } from '../../../services/data-access/data-access-context';
import {
  RestartRequiredError,
  type Repositories,
} from '../../../services/data-access/guarded-repositories';
import type { ResolveStoredFileUri } from '../../../services/files/stored-file-uri';
import { spyOnAlert } from '../../../test-support/alert-spy';
import { refocus } from '../../../test-support/fake-focus';
import { fakePhotoStore, type FakePhotoStore } from '../../../test-support/fake-photo-store';
import {
  fakeReadAccess,
  syntheticPhoto,
  syntheticWall,
} from '../../../test-support/fake-read-access';

jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), dismissTo: jest.fn() },
  useFocusEffect: jest.requireActual<typeof import('../../../test-support/fake-focus')>(
    '../../../test-support/fake-focus',
  ).fakeUseFocusEffect,
  useIsFocused: () => true,
}));

const ROOM_ID = '01900000-0000-7000-8000-000000000001';
const WALL_ID = '01900000-0000-7000-8000-000000000002';
const EMPTY_WALL_ID = '01900000-0000-7000-8000-000000000003';
const OTHER_WALL_ID = '01900000-0000-7000-8000-000000000004';
const MISSING_ID = '01900000-0000-7000-8000-0000000000ff';

// 22.11.2025 and 23.11.2025, 12:00 UTC.
const DAY_ONE = 1_763_812_800_000;
const DAY_TWO = DAY_ONE + 86_400_000;

const WALL = syntheticWall(WALL_ID, ROOM_ID, 'Nordwand');
const EMPTY_WALL = syntheticWall(EMPTY_WALL_ID, ROOM_ID, 'Ostwand');

// Stored order (`listByWall`, by `takenAt`): finished first, then the two shell photos.
const FINISHED = syntheticPhoto('01900000-0000-7000-8000-0000000000a1', WALL_ID, {
  stage: 'finished',
  takenAt: DAY_ONE,
  note: 'Steckdose 30 cm über dem Boden',
});
const SHELL_FIRST = syntheticPhoto('01900000-0000-7000-8000-0000000000a2', WALL_ID, {
  takenAt: DAY_ONE + 1,
});
const SHELL_SECOND = syntheticPhoto('01900000-0000-7000-8000-0000000000a3', WALL_ID, {
  takenAt: DAY_TWO,
});
const OTHER_WALL = syntheticPhoto('01900000-0000-7000-8000-0000000000a4', OTHER_WALL_ID, {
  stage: 'before_plaster',
});

const PHOTOS: readonly Photo[] = [FINISHED, SHELL_FIRST, OTHER_WALL, SHELL_SECOND];

/** A URI per stored path, as the device would give one. */
const resolveUri: ResolveStoredFileUri = (filePath) => `file:///document/data/files/${filePath}`;

/** A new photo is tested in `__tests__/features/photos/photo-capture.test.tsx`; nothing adds one here. */
const notFaked = (): never => {
  throw new Error('not faked: no test here adds a photo');
};
const NO_CAPTURE: PhotoCaptureService = {
  pick: notFaked,
  camera: {
    readPermission: notFaked,
    requestPermission: notFaked,
    openAppSettings: notFaked,
    freeStorage: notFaked,
    mayShoot: notFaked,
  },
  process: notFaked,
  discard: notFaked,
  openSave: notFaked,
  contactSupport: notFaked,
  openStorageSettings: null,
  seenAppErrors: new Set(),
};

/** Placeholders are hidden from screen readers; the row's label tells. */
const HIDDEN = { includeHiddenElements: true } as const;

function readyRepositories(photos: readonly Photo[] = PHOTOS): Repositories {
  const access = fakeReadAccess({ walls: [WALL, EMPTY_WALL], photos });
  if (access.kind !== 'ready') throw new Error('expected a ready access');
  return access.repositories;
}

/** An access whose `photo.listByWall` throws the queued errors first, then reads `photos`. */
function failingPhotoAccess(errors: unknown[], photos: Photo[] = [...PHOTOS]) {
  const repositories = readyRepositories(photos);
  let reads = 0;
  const access: DataAccess = {
    kind: 'ready',
    newId: () => {
      throw new Error('not faked');
    },
    repositories: {
      ...repositories,
      photo: {
        ...repositories.photo,
        listByWall: (wallId: string) => {
          reads += 1;
          if (errors.length > 0) throw errors.shift();
          return photos.filter((photo) => photo.wallId === wallId);
        },
      },
    } as unknown as Repositories,
  };
  return { access, photos, reads: () => reads };
}

async function renderScreen(
  wallId: string = WALL_ID,
  options: { access?: DataAccess; resolve?: ResolveStoredFileUri } = {},
) {
  await render(
    <DataAccessProvider
      value={
        options.access ?? { kind: 'ready', repositories: readyRepositories(), newId: () => '' }
      }
    >
      <WallDetailScreen
        wallId={wallId}
        resolveUri={options.resolve ?? resolveUri}
        photoCapture={NO_CAPTURE}
      />
    </DataAccessProvider>,
  );
}

function previewUris(): unknown[] {
  return screen.queryAllByTestId(WALL_PHOTO_PREVIEW_TEST_ID).map((preview) => {
    const source: unknown = preview.props.source;
    return typeof source === 'object' && source !== null && 'uri' in source ? source.uri : null;
  });
}

/** The labels of the buttons that open a photo's full view, in screen order. */
function openButtonLabels(): unknown[] {
  return screen
    .getAllByRole('button')
    .filter((button) => button.props.accessibilityHint === 'Öffnet das Foto in der Vollansicht.')
    .map((button) => button.props.accessibilityLabel as unknown);
}

describe('WallDetailScreen', () => {
  beforeEach(() => {
    jest.mocked(router.push).mockClear();
  });

  it("shows the wall's photos grouped by stage, in the order of the wall detail", async () => {
    await renderScreen();

    expect(screen.getByRole('header', { name: 'Nordwand' })).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: 'Fotos' })).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: 'Rohbau, 2 Fotos' })).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: 'Fertig, 1 Foto' })).toBeOnTheScreen();
    // No photo before plastering on this wall: no heading for it.
    expect(screen.queryByText('Vor dem Verputzen')).toBeNull();
    expect(previewUris()).toEqual([
      `file:///document/data/files/${SHELL_FIRST.filePath}`,
      `file:///document/data/files/${SHELL_SECOND.filePath}`,
      `file:///document/data/files/${FINISHED.filePath}`,
    ]);
    expect(
      screen.getAllByRole('button').map((button) => button.props.accessibilityLabel as unknown),
    ).toEqual([
      // "Foto aufnehmen" (#295), "Foto aus der Galerie" (#294) and "Überlagerung" (#252), read by
      // their labels.
      undefined,
      undefined,
      undefined,
      'Foto vom 22.11.2025, Rohbau',
      'Foto vom 22.11.2025, Rohbau, bearbeiten',
      'Markierungen auf Foto vom 22.11.2025, Rohbau, ansehen',
      'Foto vom 22.11.2025, Rohbau, löschen',
      'Foto vom 23.11.2025, Rohbau',
      'Foto vom 23.11.2025, Rohbau, bearbeiten',
      'Markierungen auf Foto vom 23.11.2025, Rohbau, ansehen',
      'Foto vom 23.11.2025, Rohbau, löschen',
      'Foto vom 22.11.2025, Fertig, Notiz: Steckdose 30 cm über dem Boden',
      'Foto vom 22.11.2025, Fertig, bearbeiten',
      'Markierungen auf Foto vom 22.11.2025, Fertig, ansehen',
      'Foto vom 22.11.2025, Fertig, löschen',
    ]);
  });

  it('offers "Bearbeiten" below each photo, which opens its note and stage', async () => {
    await renderScreen();

    expect(screen.getAllByText('Bearbeiten')).toHaveLength(3);

    await fireEvent.press(
      screen.getByRole('button', { name: 'Foto vom 23.11.2025, Rohbau, bearbeiten' }),
    );

    expect(router.push).toHaveBeenCalledWith(editPhotoHref(SHELL_SECOND.id));
  });

  it('offers "Markierungen" below each photo, which opens it in the photo editor', async () => {
    await renderScreen();

    expect(screen.getAllByText('Markierungen')).toHaveLength(3);

    await fireEvent.press(
      screen.getByRole('button', { name: 'Markierungen auf Foto vom 22.11.2025, Fertig, ansehen' }),
    );

    expect(router.push).toHaveBeenCalledWith(photoEditorHref(FINISHED.id));
  });

  it('shows an edited photo in its new stage on return, without the group left empty', async () => {
    const photos = [FINISHED, SHELL_FIRST, SHELL_SECOND];
    const failing = failingPhotoAccess([], photos);
    await renderScreen(WALL_ID, { access: failing.access });
    // Both shell photos were moved on "Foto bearbeiten": one to finished, one before plastering.
    photos.splice(
      1,
      2,
      { ...SHELL_FIRST, stage: 'finished' },
      {
        ...SHELL_SECOND,
        stage: 'before_plaster',
        note: 'Leitungen gelegt',
      },
    );

    await refocus();

    expect(screen.queryByRole('header', { name: /^Rohbau/ })).toBeNull();
    expect(screen.getByRole('header', { name: 'Vor dem Verputzen, 1 Foto' })).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: 'Fertig, 2 Fotos' })).toBeOnTheScreen();
    expect(screen.getByText('Leitungen gelegt')).toBeOnTheScreen();
  });

  it("shows each photo's date and its note, if it has one", async () => {
    await renderScreen();

    expect(screen.getAllByText('Aufgenommen am 22.11.2025')).toHaveLength(2);
    expect(screen.getByText('Aufgenommen am 23.11.2025')).toBeOnTheScreen();
    expect(screen.getByText('Steckdose 30 cm über dem Boden')).toBeOnTheScreen();
    expect(
      screen.getByRole('button', { name: 'Foto vom 23.11.2025, Rohbau' }).props.accessibilityHint,
    ).toBe('Öffnet das Foto in der Vollansicht.');
  });

  it('opens the full view of a tapped photo', async () => {
    await renderScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Foto vom 23.11.2025, Rohbau' }));

    expect(router.push).toHaveBeenCalledWith(photoViewerHref(SHELL_SECOND.id));
  });

  it('reads the photos again when the user comes back', async () => {
    const failing = failingPhotoAccess([]);
    await renderScreen(WALL_ID, { access: failing.access });
    const before = failing.reads();
    // The photo went to the trash in the full view.
    failing.photos.splice(failing.photos.indexOf(FINISHED), 1);

    await refocus();

    expect(failing.reads()).toBeGreaterThan(before);
    expect(screen.queryByRole('header', { name: 'Fertig, 1 Foto' })).toBeNull();
    expect(screen.getByRole('header', { name: 'Rohbau, 2 Fotos' })).toBeOnTheScreen();
  });

  it('shows a short empty state for a wall without photos', async () => {
    await renderScreen(EMPTY_WALL_ID);

    expect(screen.getByRole('header', { name: 'Ostwand' })).toBeOnTheScreen();
    expect(screen.getByText('An dieser Wand gibt es noch keine Fotos.')).toBeOnTheScreen();
    expect(screen.getAllByRole('button')).toEqual([
      screen.getByRole('button', { name: 'Foto aufnehmen' }),
      screen.getByRole('button', { name: 'Foto aus der Galerie' }),
    ]);
  });

  it('explains an unknown stage with a retry, never as another stage', async () => {
    const unknownStage = new DatabaseError({
      code: 'unknown-enum-value',
      table: 'photo',
      id: SHELL_FIRST.id,
      column: 'stage',
    });
    const failing = failingPhotoAccess([unknownStage]);
    await renderScreen(WALL_ID, { access: failing.access });

    expect(screen.getByRole('header', { name: 'Nordwand' })).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: 'Eintrag nicht lesbar' })).toBeOnTheScreen();
    expect(
      screen.getByText(
        'Ein gespeicherter Eintrag hat ein Format, das diese Version von Heimro nicht kennt. Heimro hat ihn nicht verändert. Heimro aktualisieren. Hilft das nicht, den Support kontaktieren.',
      ),
    ).toBeOnTheScreen();
    for (const stage of ['Rohbau', 'Vor dem Verputzen', 'Fertig']) {
      expect(screen.queryByText(stage)).toBeNull();
    }
    expect(screen.queryByText(/stage|photo/)).toBeNull();

    await fireEvent.press(screen.getByRole('button', { name: 'Erneut versuchen' }));

    expect(screen.getByRole('header', { name: 'Rohbau, 2 Fotos' })).toBeOnTheScreen();
    expect(screen.queryByText('Eintrag nicht lesbar')).toBeNull();
  });

  it('explains a failed photo read with a retry', async () => {
    const failing = failingPhotoAccess([
      new DatabaseError({ code: 'read-failed', entity: 'photo' }),
    ]);
    await renderScreen(WALL_ID, { access: failing.access });

    expect(screen.getByRole('header', { name: 'Daten nicht geladen' })).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Erneut versuchen' }));

    expect(screen.getByRole('header', { name: 'Fertig, 1 Foto' })).toBeOnTheScreen();
  });

  it('offers no retry where only a restart helps', async () => {
    const failing = failingPhotoAccess([new RestartRequiredError()]);
    await renderScreen(WALL_ID, { access: failing.access });

    expect(screen.getByRole('header', { name: 'Bitte Heimro neu starten' })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Erneut versuchen' })).toBeNull();
  });

  it('shows a placeholder for a photo whose file is missing or unreadable', async () => {
    // The stored path of the first shell photo names no file; the others resolve.
    const resolve: ResolveStoredFileUri = (filePath) =>
      filePath === SHELL_FIRST.filePath ? null : resolveUri(filePath);
    await renderScreen(WALL_ID, { resolve });

    expect(screen.getAllByTestId(WALL_PHOTO_UNAVAILABLE_TEST_ID, HIDDEN)).toHaveLength(1);
    expect(screen.getByText('Vorschau nicht verfügbar', HIDDEN)).toBeOnTheScreen();

    // The file of the finished photo fails to load.
    const [, finished] = screen.getAllByTestId(WALL_PHOTO_PREVIEW_TEST_ID);
    if (finished === undefined) throw new Error('expected two previews');
    await fireEvent(finished, 'error');

    expect(screen.getAllByTestId(WALL_PHOTO_UNAVAILABLE_TEST_ID, HIDDEN)).toHaveLength(2);
    expect(screen.getAllByTestId(WALL_PHOTO_PREVIEW_TEST_ID)).toHaveLength(1);
    // The row stays a button that opens the full view.
    expect(
      screen.getByRole('button', {
        name: 'Foto vom 22.11.2025, Fertig, Notiz: Steckdose 30 cm über dem Boden',
      }),
    ).toBeOnTheScreen();
  });

  it('shows "not found" for an unknown wall', async () => {
    await renderScreen(MISSING_ID);

    expect(screen.getByRole('header', { name: 'Wand nicht gefunden' })).toBeOnTheScreen();
  });

  describe('deleting a photo (#176)', () => {
    /** The walls of the read fake with the photos of `store`, which can go to the trash. */
    function deletableAccess(store: FakePhotoStore): DataAccess {
      const repositories = readyRepositories([]);
      return {
        kind: 'ready',
        newId: () => '',
        repositories: { ...repositories, photo: store.access.repositories.photo },
      };
    }

    const deleteButton = (name: string) => screen.getByRole('button', { name });

    beforeEach(() => {
      jest.restoreAllMocks();
    });

    it('offers "Foto löschen" per photo, labelled for screen readers', async () => {
      await renderScreen(WALL_ID, { access: deletableAccess(fakePhotoStore(PHOTOS)) });

      expect(screen.getAllByText('Foto löschen')).toHaveLength(3);
      expect(deleteButton('Foto vom 23.11.2025, Rohbau, löschen')).toBeOnTheScreen();
      expect(deleteButton('Foto vom 22.11.2025, Fertig, löschen')).toBeOnTheScreen();
    });

    it('asks with the shared dialog; "Abbrechen" writes nothing', async () => {
      const store = fakePhotoStore(PHOTOS, {
        [SHELL_SECOND.id]: { annotation: 2, measurement: 1 },
      });
      const alert = spyOnAlert();
      await renderScreen(WALL_ID, { access: deletableAccess(store) });

      await fireEvent.press(deleteButton('Foto vom 23.11.2025, Rohbau, löschen'));

      expect(alert.last().title).toBe('„Foto vom 23.11.2025“ löschen?');
      expect(alert.last().message).toBe(
        'Das Foto kommt mit allem, was darauf eingezeichnet ist, in den Papierkorb: 2 Einzeichnungen, 1 Maß. Von dort lässt sich alles wiederherstellen.',
      );

      await alert.press('Abbrechen');

      expect(store.calls).toEqual([`count ${SHELL_SECOND.id}`]);
      expect(store.activeIds()).toEqual(PHOTOS.map(({ id }) => id));
      expect(screen.getByRole('header', { name: 'Rohbau, 2 Fotos' })).toBeOnTheScreen();
      expect(router.push).not.toHaveBeenCalled();
    });

    it('after "Löschen" no longer shows the photo', async () => {
      const store = fakePhotoStore(PHOTOS);
      const alert = spyOnAlert();
      await renderScreen(WALL_ID, { access: deletableAccess(store) });

      await fireEvent.press(deleteButton('Foto vom 23.11.2025, Rohbau, löschen'));
      await alert.press('Löschen');

      expect(store.calls).toEqual([`count ${SHELL_SECOND.id}`, `move ${SHELL_SECOND.id}`]);
      expect(store.activeIds()).not.toContain(SHELL_SECOND.id);
      expect(screen.getByRole('header', { name: 'Rohbau, 1 Foto' })).toBeOnTheScreen();
      expect(openButtonLabels()).toEqual([
        'Foto vom 22.11.2025, Rohbau',
        'Foto vom 22.11.2025, Fertig, Notiz: Steckdose 30 cm über dem Boden',
      ]);
      expect(router.push).not.toHaveBeenCalled();
    });

    it('drops a stage that is empty after the delete, then shows the empty state', async () => {
      const store = fakePhotoStore([FINISHED, SHELL_FIRST]);
      const alert = spyOnAlert();
      await renderScreen(WALL_ID, { access: deletableAccess(store) });

      await fireEvent.press(deleteButton('Foto vom 22.11.2025, Fertig, löschen'));
      await alert.press('Löschen');

      expect(screen.queryByText('Fertig')).toBeNull();
      expect(screen.getByRole('header', { name: 'Rohbau, 1 Foto' })).toBeOnTheScreen();

      await fireEvent.press(deleteButton('Foto vom 22.11.2025, Rohbau, löschen'));
      await alert.press('Löschen');

      expect(store.activeIds()).toEqual([]);
      expect(screen.getByText('An dieser Wand gibt es noch keine Fotos.')).toBeOnTheScreen();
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
      await renderScreen(WALL_ID, { access: deletableAccess(store) });

      await fireEvent.press(deleteButton('Foto vom 23.11.2025, Rohbau, löschen'));
      await alert.press('Löschen');

      expect(alert.last().title).toBe('Nicht gelöscht');
      expect(alert.last().message).not.toContain('write-failed');
      await alert.press('Schließen');

      expect(store.activeIds()).toEqual(PHOTOS.map(({ id }) => id));
      expect(screen.getByRole('header', { name: 'Rohbau, 2 Fotos' })).toBeOnTheScreen();
      expect(screen.getByRole('button', { name: 'Foto vom 23.11.2025, Rohbau' })).toBeOnTheScreen();
    });

    it('reads the wall again after a failure whose outcome is open', async () => {
      const store = fakePhotoStore(PHOTOS);
      // The COMMIT reported an error but landed (#179).
      store.queueMoveFailure(
        new DatabaseError({
          code: 'write-failed',
          step: 'commit',
          reason: 'error',
          entity: 'photo',
        }),
        { applied: true },
      );
      const alert = spyOnAlert();
      await renderScreen(WALL_ID, { access: deletableAccess(store) });

      await fireEvent.press(deleteButton('Foto vom 23.11.2025, Rohbau, löschen'));
      await alert.press('Löschen');
      await alert.press('Neu laden');

      expect(store.activeIds()).not.toContain(SHELL_SECOND.id);
      expect(screen.getByRole('header', { name: 'Rohbau, 1 Foto' })).toBeOnTheScreen();
    });
  });

  describe('the overlay (#252)', () => {
    it('opens the overlay of the wall with at least two photos', async () => {
      await renderScreen();

      await fireEvent.press(screen.getByRole('button', { name: 'Überlagerung' }));

      expect(router.push).toHaveBeenCalledWith(overlayHref(WALL_ID));
    });

    it('offers no overlay with one photo or none', async () => {
      await renderScreen(WALL_ID, {
        access: { kind: 'ready', repositories: readyRepositories([FINISHED]), newId: () => '' },
      });
      expect(screen.queryByRole('button', { name: 'Überlagerung' })).toBeNull();

      await renderScreen(EMPTY_WALL_ID);
      expect(screen.queryByRole('button', { name: 'Überlagerung' })).toBeNull();
    });

    it('offers no overlay while the photos cannot be read', async () => {
      const { access } = failingPhotoAccess([
        new DatabaseError({ code: 'read-failed', entity: 'photo' }),
      ]);
      await renderScreen(WALL_ID, { access });

      expect(screen.queryByRole('button', { name: 'Überlagerung' })).toBeNull();
    });
  });
});
