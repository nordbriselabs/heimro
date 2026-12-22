// "Markierungen übertragen" on the overlay screen without a navigator (#257). The fake store copies
// like home-core (ADR-0043 §7): every marking of the overlay photo without a copy on the base
// photo, all at once, or fails as queued, before or after storing. Here: the button only with a
// usable alignment, the dialog, one transfer per confirmation, the result, and what each failure
// leaves possible, above all that an uncertain commit never doubles a marking. Synthetic data only.
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  DatabaseError,
  type Annotation,
  type AnnotationTransfer,
  type EntityId,
  type PhotoAlignment,
} from '@nordbrise/home-core';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

import { OverlayScreen } from '../../../features/overlay/overlay-screen';
import type { ReadyDataAccess } from '../../../services/data-access/data-access';
import { DataAccessProvider } from '../../../services/data-access/data-access-context';
import {
  WritesBlockedError,
  type Repositories,
} from '../../../services/data-access/guarded-repositories';
import { spyOnAlert, type AlertSpy } from '../../../test-support/alert-spy';
import {
  fakeReadAccess,
  syntheticAnnotation,
  syntheticPhoto,
  syntheticWall,
} from '../../../test-support/fake-read-access';

jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), dismissTo: jest.fn() },
  useFocusEffect: jest.requireActual<typeof import('../../../test-support/fake-focus')>(
    '../../../test-support/fake-focus',
  ).fakeUseFocusEffect,
}));

const WALL_ID = '01900000-0000-7000-8000-000000000002';
const WALL = syntheticWall(WALL_ID, '01900000-0000-7000-8000-000000000001', 'Nordwand');
const SHELL = syntheticPhoto('01900000-0000-7000-8000-0000000000a1', WALL_ID);
const FINISHED = syntheticPhoto('01900000-0000-7000-8000-0000000000a2', WALL_ID, {
  stage: 'finished',
});
const ALIGNMENT: PhotoAlignment = {
  id: '01900000-0000-7000-8000-0000000000e1',
  basePhotoId: FINISHED.id,
  overlayPhotoId: SHELL.id,
  transform: { tx: 0, ty: 0, scale: 1, rotation: 0 },
  controlPoints: [
    { base: { x: 0.25, y: 0.5 }, overlay: { x: 0.25, y: 0.5 } },
    { base: { x: 0.75, y: 0.5 }, overlay: { x: 0.75, y: 0.5 } },
  ],
  errorPx: 0,
  createdAt: 1,
  updatedAt: 1,
  deletedAt: null,
};

const SOURCES = [
  syntheticAnnotation('01900000-0000-7000-8000-0000000000b1', SHELL.id),
  syntheticAnnotation('01900000-0000-7000-8000-0000000000b2', SHELL.id),
];

const BUTTON = 'Markierungen übertragen';
const CONFIRM = 'Übertragen';
const DONE = /^2 Markierungen übertragen[.]/;
const UNCERTAIN = 'Übertragung nicht bestätigt';

const writeFailed = (step: 'statement' | 'commit') =>
  new DatabaseError({ code: 'write-failed', entity: null, step, reason: 'error' });
const READ_FAILED = new DatabaseError({ code: 'read-failed', entity: 'annotation' });

type Transfer = Repositories['photoAlignment']['transferAnnotations'];

/** A store with the markings of the shell photo; what the next transfers do can be queued. */
function fakeStore(alignments: readonly PhotoAlignment[]) {
  const base = fakeReadAccess({ walls: [WALL], photos: [SHELL, FINISHED], alignments });
  if (base.kind !== 'ready') throw new Error('expected a ready access');
  const copies: Annotation[] = [];
  const queue: { readonly landed: boolean; readonly error: unknown }[] = [];
  const readErrors: unknown[] = [];
  let nextId = 0;

  const transfer = jest.fn<Transfer>((_id, newId) => {
    const missing = SOURCES.filter(
      (source) => !copies.some((copy) => copy.sourceAnnotationId === source.id),
    );
    const made = missing.map((source) => ({
      ...source,
      id: newId(),
      photoId: FINISHED.id,
      sourceAnnotationId: source.id,
      isTransferred: true,
    }));
    const failure = queue.shift();
    if (failure === undefined || failure.landed) copies.push(...made);
    if (failure !== undefined) throw failure.error;
    const value: AnnotationTransfer = {
      transferred: made.map((annotation) => ({ annotation, measurements: [] })),
      alreadyTransferred: SOURCES.length - made.length,
      skippedOutside: 0,
      skippedInvalid: 0,
    };
    return { ok: true, value };
  });

  const access: ReadyDataAccess = {
    ...base,
    repositories: {
      ...base.repositories,
      photoAlignment: { ...base.repositories.photoAlignment, transferAnnotations: transfer },
      annotation: {
        ...base.repositories.annotation,
        listByPhoto: (photoId: EntityId) => {
          if (readErrors.length > 0) throw readErrors.shift();
          return copies
            .filter((copy) => copy.photoId === photoId)
            .map((annotation) => ({ status: 'valid' as const, annotation }));
        },
      },
    },
    newId: () => {
      nextId += 1;
      return `01900000-0000-7000-8000-0000000d${String(nextId).padStart(4, '0')}`;
    },
  };
  return { access, copies, queue, readErrors, transfer };
}

let alert: AlertSpy;
let store: ReturnType<typeof fakeStore>;

async function renderScreen(alignments: readonly PhotoAlignment[] = [ALIGNMENT]) {
  store = fakeStore(alignments);
  return render(
    <DataAccessProvider value={store.access}>
      <OverlayScreen wallId={WALL_ID} resolveUri={(path) => `file:///data/${path}`} />
    </DataAccessProvider>,
  );
}

const button = () => screen.getByRole('button', { name: BUTTON });

async function press(name: string) {
  await fireEvent.press(screen.getByRole('button', { name }));
}

/** A click as a screen reader's activation sends it; see `pressTwiceBeforeRender`. */
const CLICK = { nativeEvent: {}, isDefaultPrevented: () => false, stopPropagation() {} };

/** Taps the button `name` twice before React renders again, as a fast double tap can. */
async function pressTwiceBeforeRender(name: string) {
  const pressed = screen.getByRole('button', { name });
  await act(() => {
    pressed.props.onClick(CLICK);
    pressed.props.onClick(CLICK);
  });
}

/** Taps the button and confirms. */
async function transferConfirmed() {
  await press(BUTTON);
  await alert.press(CONFIRM);
}

beforeEach(() => {
  alert = spyOnAlert();
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('transferring the markings on the overlay screen', () => {
  it('is only active with a usable stored alignment', async () => {
    await renderScreen([]);
    expect(button()).toBeDisabled();
    expect(
      screen.getByText(
        'Zum Übertragen braucht Heimro eine gespeicherte Ausrichtung dieser beiden Fotos, die es verwenden kann.',
      ),
    ).toBeOnTheScreen();

    await fireEvent.press(button());
    expect(alert.shown()).toHaveLength(0);
  });

  it('stays possible with a warning (ADR-0043 §5)', async () => {
    await renderScreen([{ ...ALIGNMENT, errorPx: 500 }]);

    expect(screen.getByText('Die Ausrichtung könnte ungenau sein')).toBeOnTheScreen();
    await transferConfirmed();

    expect(screen.getByText(DONE)).toBeOnTheScreen();
  });

  it('asks first, and transfers nothing on a cancel or a closed dialog', async () => {
    await renderScreen();

    await press(BUTTON);
    expect(alert.last().title).toBe('Markierungen übertragen?');
    expect(alert.last().buttons.map(({ text }) => text)).toEqual(['Abbrechen', CONFIRM]);
    expect(store.transfer).not.toHaveBeenCalled();

    await alert.press('Abbrechen');
    await press(BUTTON);
    await alert.dismiss();

    expect(alert.shown()).toHaveLength(2);
    expect(store.transfer).not.toHaveBeenCalled();
  });

  it('transfers once per confirmation, also after a double tap', async () => {
    await renderScreen();
    await press(BUTTON);
    await press(BUTTON);
    expect(alert.shown()).toHaveLength(1);

    await alert.press(CONFIRM);
    await alert.press(CONFIRM);

    expect(store.transfer).toHaveBeenCalledTimes(1);
    expect(store.transfer.mock.calls[0]?.[0]).toBe(ALIGNMENT.id);
    expect(store.copies).toHaveLength(2);
    expect(screen.getByText(DONE)).toBeOnTheScreen();
  });

  it('doubles nothing on a second transfer and says so', async () => {
    await renderScreen();
    await transferConfirmed();
    await transferConfirmed();

    expect(store.copies).toHaveLength(2);
    expect(screen.getByText('Es wurde keine Markierung neu übertragen.')).toBeOnTheScreen();
    expect(screen.getByText(/^2 Markierungen waren schon auf dem Basisfoto/)).toBeOnTheScreen();
  });

  it('transfers nothing when the confirmation comes after the screen is gone', async () => {
    const { unmount } = await renderScreen();
    await press(BUTTON);
    await unmount();
    await alert.press(CONFIRM);

    expect(store.transfer).not.toHaveBeenCalled();
  });

  it.each<[string, Partial<AnnotationTransfer>, readonly RegExp[]]>([
    ['nothing drawn', {}, [/^Auf dem Überlagerungsfoto ist nichts eingezeichnet[.]/]],
    [
      'markings left out',
      { skippedOutside: 1, skippedInvalid: 2 },
      [
        /^Es wurde keine Markierung neu übertragen[.]$/,
        /^1 Markierung läge außerhalb des Basisfotos/,
        /^2 Markierungen sind beschädigt/,
      ],
    ],
  ])('says what happened with %s', async (_name, result, texts) => {
    await renderScreen();
    store.transfer.mockReturnValueOnce({
      ok: true,
      value: {
        transferred: [],
        alreadyTransferred: 0,
        skippedOutside: 0,
        skippedInvalid: 0,
        ...result,
      },
    });
    await transferConfirmed();

    for (const text of texts) expect(screen.getByText(text)).toBeOnTheScreen();
  });

  it.each([
    ['different-walls', /gehören nicht mehr zur selben Wand/],
    ['invalid-photo-size', /keine gültige Größe gespeichert/],
  ] as const)('explains the refusal %s', async (kind, text) => {
    await renderScreen();
    store.transfer.mockReturnValueOnce({ ok: false, error: { kind } });
    await transferConfirmed();

    expect(screen.getByText(text)).toBeOnTheScreen();
    expect(screen.queryByText(DONE)).toBeNull();
  });

  it('explains a failed transfer, which changed nothing, and tries again', async () => {
    await renderScreen();
    store.queue.push({ landed: false, error: writeFailed('statement') });
    await transferConfirmed();

    expect(screen.getByText('Nicht übertragen')).toBeOnTheScreen();
    expect(store.copies).toHaveLength(0);

    await press('Erneut versuchen');

    expect(alert.shown()).toHaveLength(1);
    expect(store.copies).toHaveLength(2);
    expect(screen.getByText(DONE)).toBeOnTheScreen();
    expect(screen.queryByText('Nicht übertragen')).toBeNull();
  });

  it('keeps the result when "Erneut versuchen" is tapped twice before the next render', async () => {
    await renderScreen();
    store.queue.push({ landed: false, error: writeFailed('statement') });
    await transferConfirmed();

    await pressTwiceBeforeRender('Erneut versuchen');

    // The failed try and one retry; the second tap found no failed try to repeat.
    expect(store.transfer).toHaveBeenCalledTimes(2);
    expect(store.copies).toHaveLength(2);
    expect(screen.getByText(DONE)).toBeOnTheScreen();
    expect(screen.queryByText('Es wurde keine Markierung neu übertragen.')).toBeNull();
  });

  it('offers "Erneut versuchen" again when the retry fails as well', async () => {
    await renderScreen();
    store.queue.push(
      { landed: false, error: writeFailed('statement') },
      { landed: false, error: writeFailed('statement') },
    );
    await transferConfirmed();
    await press('Erneut versuchen');

    expect(screen.getByText('Nicht übertragen')).toBeOnTheScreen();

    await press('Erneut versuchen');

    expect(store.transfer).toHaveBeenCalledTimes(3);
    expect(screen.getByText(DONE)).toBeOnTheScreen();
  });

  it('words a blocked write for the transfer', async () => {
    await renderScreen();
    store.queue.push({ landed: false, error: new WritesBlockedError() });
    await transferConfirmed();

    expect(screen.getByText(/Es wurde nichts übertragen[.] Warten/)).toBeOnTheScreen();
  });

  it('never transfers again after an uncertain commit that landed, only reads', async () => {
    await renderScreen();
    store.queue.push({ landed: true, error: writeFailed('commit') });
    await transferConfirmed();

    expect(screen.getByText(UNCERTAIN)).toBeOnTheScreen();
    expect(button()).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Erneut versuchen' })).toBeNull();

    await press('Neu laden');

    expect(screen.getByText(/^Die Markierungen sind doch übertragen[.]/)).toBeOnTheScreen();
    expect(screen.queryByText(UNCERTAIN)).toBeNull();
    expect(store.transfer).toHaveBeenCalledTimes(1);
    expect(store.copies).toHaveLength(2);
    expect(button()).toBeEnabled();
  });

  it('opens the transfer again after an uncertain commit that did not land', async () => {
    await renderScreen();
    store.queue.push({ landed: false, error: writeFailed('commit') });
    store.readErrors.push(READ_FAILED);
    await transferConfirmed();
    await press('Neu laden');

    // The read failed, so what is stored is still open.
    expect(screen.getByText('Daten nicht geladen')).toBeOnTheScreen();
    expect(button()).toBeDisabled();

    await press('Erneut versuchen');

    expect(store.transfer).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/^Die Markierungen sind nicht übertragen/)).toBeOnTheScreen();

    await transferConfirmed();
    expect(store.copies).toHaveLength(2);
    expect(screen.getByText(DONE)).toBeOnTheScreen();
  });

  it('doubles nothing when the screen is opened again after an uncertain commit', async () => {
    const { unmount } = await renderScreen();
    store.queue.push({ landed: true, error: writeFailed('commit') });
    await transferConfirmed();
    await unmount();

    await render(
      <DataAccessProvider value={store.access}>
        <OverlayScreen wallId={WALL_ID} resolveUri={() => null} />
      </DataAccessProvider>,
    );
    await transferConfirmed();

    expect(store.transfer).toHaveBeenCalledTimes(2);
    expect(store.copies).toHaveLength(2);
  });

  it('says that the photos have changed when one or the alignment is gone', async () => {
    await renderScreen();
    store.queue.push({
      landed: false,
      error: new DatabaseError({
        code: 'entity-deleted',
        entity: 'photo_alignment',
        id: ALIGNMENT.id,
      }),
    });
    await transferConfirmed();

    expect(screen.getByText('Nicht übertragen')).toBeOnTheScreen();
    expect(screen.getByText(/haben sich inzwischen geändert/)).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Neu laden' })).toBeOnTheScreen();
  });

  it('transfers nothing more after a failed rollback', async () => {
    await renderScreen();
    store.queue.push({ landed: false, error: new DatabaseError({ code: 'rollback-failed' }) });
    await transferConfirmed();

    expect(screen.getByText('Bitte Heimro neu starten')).toBeOnTheScreen();
    expect(button()).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Erneut versuchen' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Neu laden' })).toBeNull();
  });
});
