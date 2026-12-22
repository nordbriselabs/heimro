// The tip on frontal shell photos in the overlay (#258), on the overlay screen without a navigator:
// it shows until it is closed, closing it stores "seen", and it never comes back after that. A
// "seen" that cannot be read or stored never gets in the way of the overlay. The hints are an
// in-memory fake; the real repository is tested in home-core. Synthetic data only.
import { describe, expect, it, jest } from '@jest/globals';
import { DatabaseError, type HintKey, type Photo } from '@nordbrise/home-core';
import { fireEvent, render, screen } from '@testing-library/react-native';

import { OverlayScreen } from '../../../features/overlay/overlay-screen';
import type { DataAccess } from '../../../services/data-access/data-access';
import { DataAccessProvider } from '../../../services/data-access/data-access-context';
import {
  WritesBlockedError,
  type Repositories,
} from '../../../services/data-access/guarded-repositories';
import { refocus } from '../../../test-support/fake-focus';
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
}));

const WALL_ID = '01900000-0000-7000-8000-000000000002';
const WALL = syntheticWall(WALL_ID, '01900000-0000-7000-8000-000000000001', 'Nordwand');
const SHELL = syntheticPhoto('01900000-0000-7000-8000-0000000000a1', WALL_ID);
const FINISHED = syntheticPhoto('01900000-0000-7000-8000-0000000000a2', WALL_ID, {
  stage: 'finished',
});

const TITLE = 'Tipp für Rohbaufotos';
const TEXT =
  'Rohbaufotos möglichst frontal und immer vom selben Standort aufnehmen. Dann passen sie in der Überlagerung besser zum Foto der fertigen Wand.';

type HintRepository = Repositories['hint'];

/** What a test replaces: hint methods, and what each read of the wall and its photos gives. */
interface Overrides extends Partial<HintRepository> {
  readonly listPhotos?: () => readonly Photo[];
  readonly findWall?: Repositories['wall']['findById'];
}

/** An access over a wall with two photos that remembers seen hints in memory. */
function accessOver(overrides: Overrides = {}) {
  const seen = new Set<HintKey>();
  const isSeen = jest.fn<HintRepository['isSeen']>(overrides.isSeen ?? ((key) => seen.has(key)));
  const markSeen = jest.fn<HintRepository['markSeen']>(
    overrides.markSeen ?? ((key) => void seen.add(key)),
  );
  const listPhotos = overrides.listPhotos ?? (() => [SHELL, FINISHED]);
  const base = fakeReadAccess({ walls: [WALL] });
  if (base.kind !== 'ready') throw new Error('expected a ready access');
  const access: DataAccess = {
    ...base,
    repositories: {
      ...base.repositories,
      wall: { ...base.repositories.wall, findById: overrides.findWall ?? (() => WALL) },
      photo: { ...base.repositories.photo, listByWall: () => [...listPhotos()] },
      hint: { isSeen, markSeen },
    },
  };
  return { access, isSeen, markSeen };
}

/** Opens the overlay; `unmount` of the result leaves it. */
function open(access: DataAccess) {
  return render(
    <DataAccessProvider value={access}>
      <OverlayScreen wallId={WALL_ID} resolveUri={(path) => `file:///data/files/${path}`} />
    </DataAccessProvider>,
  );
}

const close = () => fireEvent.press(screen.getByRole('button', { name: 'Verstanden' }));

function expectOverlayWithoutTip(): void {
  expect(screen.queryByText(TITLE)).toBeNull();
  expect(screen.getByRole('header', { name: 'Basisfoto' })).toBeOnTheScreen();
}

const refuseWrite = (): never => {
  throw new WritesBlockedError();
};

const failWrite = (): never => {
  throw new DatabaseError({
    code: 'write-failed',
    step: 'statement',
    reason: 'error',
    entity: null,
  });
};

describe('the tip on frontal shell photos', () => {
  it('shows on the first opening beside a usable overlay and stores nothing by itself', async () => {
    const { access, markSeen } = accessOver();
    await open(access);

    expect(screen.getByRole('header', { name: TITLE })).toBeOnTheScreen();
    expect(screen.getByText(TEXT)).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: 'Basisfoto' })).toBeOnTheScreen();
    expect(markSeen).not.toHaveBeenCalled();
  });

  it('closes, stores "seen" once and stays away on return and on the next opening', async () => {
    const { access, isSeen, markSeen } = accessOver();
    const { unmount } = await open(access);

    await close();

    expectOverlayWithoutTip();
    expect(markSeen.mock.calls).toEqual([['hint_seen.overlay_photo_tip']]);

    await refocus();
    expectOverlayWithoutTip();
    expect(isSeen.mock.calls).toEqual([['hint_seen.overlay_photo_tip']]);

    await unmount();
    await open(access);
    expectOverlayWithoutTip();
  });

  it('shows again on the next opening if it was not closed', async () => {
    const { access } = accessOver();
    const { unmount } = await open(access);
    await unmount();

    await open(access);

    expect(screen.getByText(TITLE)).toBeOnTheScreen();
  });

  it('stays away without an error if "seen" cannot be read', async () => {
    const { access } = accessOver({
      isSeen: () => {
        throw new DatabaseError({ code: 'read-failed', entity: null });
      },
    });
    await open(access);

    expectOverlayWithoutTip();
    expect(screen.queryByRole('button', { name: 'Erneut versuchen' })).toBeNull();
  });

  it.each([
    ['is blocked', refuseWrite],
    ['fails', failWrite],
  ])(
    'closes without an error if storing %s, and shows on the next opening',
    async (_, markSeen) => {
      const refused = accessOver({ markSeen });
      const { unmount } = await open(refused.access);

      await close();

      expect(refused.markSeen).toHaveBeenCalledTimes(1);
      expectOverlayWithoutTip();
      expect(screen.queryByText(/nicht gespeichert/i)).toBeNull();
      await refocus();
      expectOverlayWithoutTip();

      await unmount();
      await open(refused.access);
      expect(screen.getByText(TITLE)).toBeOnTheScreen();
    },
  );

  it('does not bring a closed tip back after the photos were gone for a while', async () => {
    let photos: readonly Photo[] = [SHELL, FINISHED];
    const { access } = accessOver({ markSeen: refuseWrite, listPhotos: () => photos });
    await open(access);
    await close();

    photos = [SHELL];
    await refocus();
    expect(screen.getByText('Zu wenige Fotos')).toBeOnTheScreen();

    photos = [SHELL, FINISHED];
    await refocus();
    expectOverlayWithoutTip();
  });

  it('does not bring a closed tip back after the wall could not be read for a while', async () => {
    let readable = true;
    const { access } = accessOver({
      markSeen: refuseWrite,
      findWall: () => {
        if (!readable) throw new DatabaseError({ code: 'read-failed', entity: 'wall' });
        return WALL;
      },
    });
    await open(access);
    await close();

    readable = false;
    await refocus();
    expect(screen.queryByText('Nordwand')).toBeNull();

    readable = true;
    await refocus();
    expectOverlayWithoutTip();
  });

  it('shows only once the wall has enough photos for an overlay', async () => {
    let photos: readonly Photo[] = [SHELL];
    const { access } = accessOver({ listPhotos: () => photos });
    await open(access);

    expect(screen.getByText('Zu wenige Fotos')).toBeOnTheScreen();
    expect(screen.queryByText(TITLE)).toBeNull();

    photos = [SHELL, FINISHED];
    await refocus();
    expect(screen.getByText(TITLE)).toBeOnTheScreen();
  });

  it('does not show while the database is unavailable', async () => {
    await open({ kind: 'unavailable', reason: 'unexpected' });

    expect(screen.queryByText(TITLE)).toBeNull();
  });
});
