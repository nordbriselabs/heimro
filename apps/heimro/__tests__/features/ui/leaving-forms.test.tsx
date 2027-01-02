// What the forms of a photo, the home and a name do with unsaved input (#756): they ask before it is
// dropped, and keep it if "Neu laden" finds the entry deleted. With the real routes in Expo Router's
// test navigator, over the in-memory stores. Synthetic data only.
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { DatabaseError } from '@nordbrise/home-core';
import { router, Stack } from 'expo-router';
import { act, fireEvent, renderRouter, screen } from 'expo-router/testing-library';

import RenameFloorRoute from '../../../app/(tabs)/(home)/floor/rename';
import CreateFloorRoute from '../../../app/(tabs)/(home)/floor/new';
import EditPhotoRoute from '../../../app/(tabs)/(home)/photo/edit';
import EditPropertyRoute from '../../../app/(tabs)/(home)/property/edit';
import CreateRoomRoute from '../../../app/(tabs)/(home)/room/new';
import RenameRoomRoute from '../../../app/(tabs)/(home)/room/rename';
import CreateWallRoute from '../../../app/(tabs)/(home)/wall/new';
import { FirstRoomStep } from '../../../features/onboarding/first-room-step';
import type { ReadyDataAccess } from '../../../services/data-access/data-access';
import { DataAccessProvider } from '../../../services/data-access/data-access-context';
import { spyOnAlert } from '../../../test-support/alert-spy';
import { fakeFloorStore } from '../../../test-support/fake-floor-store';
import { fakePhotoEditStore } from '../../../test-support/fake-photo-edit-store';
import { fakePropertyEditStore } from '../../../test-support/fake-property-edit-store';
import type { QueuedFailure } from '../../../test-support/fake-property-store';
import {
  syntheticFloor,
  syntheticPhoto,
  syntheticProperty,
  syntheticRoom,
} from '../../../test-support/fake-read-access';
import { fakeRoomStore } from '../../../test-support/fake-room-store';
import { fakeTrash, withTrash } from '../../../test-support/fake-trash';
import { fakeWallStore } from '../../../test-support/fake-wall-store';

const HOUSE_ID = '01900000-0000-7000-8000-0000000000a1';
const GROUND_ID = '01900000-0000-7000-8000-0000000000b1';
const KITCHEN_ID = '01900000-0000-7000-8000-0000000000c1';
const WALL_ID = '01900000-0000-7000-8000-0000000000d1';
const PHOTO_ID = '01900000-0000-7000-8000-0000000000e1';
const NOTE = 'Notiz (freiwillig)';
const ADDRESS = 'Adresse (freiwillig)';
const QUESTION = 'Eingaben verwerfen?';
const UNSAVED = /^Hier stehen Eingaben, die noch nicht gespeichert sind/;
const MAYBE_SAVED = /^Vielleicht sind die Eingaben schon gespeichert/;
const DELETED = /^Der Eintrag ist gelöscht\. Die Eingaben bleiben hier stehen/;
const COMMIT_FAILED = new DatabaseError({
  code: 'write-failed',
  step: 'commit',
  reason: 'error',
  entity: null,
});

const house = { ...syntheticProperty(HOUSE_ID, 'Haus Muster'), address: 'Musterweg 1' };
const ground = syntheticFloor(GROUND_ID, HOUSE_ID, 'Erdgeschoss', 0);
const kitchen = syntheticRoom(KITCHEN_ID, 'Küche', GROUND_ID);

/** One form with its store, and the field the test types in. */
interface FormCase {
  readonly access: ReadyDataAccess;
  readonly route: string;
  readonly label: string;
  /** What the field starts with. */
  readonly start: string;
  /** The label of the button that saves. */
  readonly save: string;
  readonly queueFailure: (failure: QueuedFailure) => void;
  /** What is stored now in the field; undefined for a new entry that is not stored. */
  readonly stored: () => string | null | undefined;
  /** Makes the next read of the entry, or of what a new one belongs to, find nothing (trash). */
  readonly hideOnce: () => void;
}

/** The form of a new entry; a test moves the one that landed to the trash and out of it. */
interface NewFormCase extends FormCase {
  readonly toTrash: () => void;
  readonly restore: () => void;
  readonly purge: () => void;
  /** The names of all stored entries. */
  readonly names: () => readonly string[];
}

/** The first ID a fake store hands out; the form keeps it for its entry. */
const firstId = (letter: 'c' | 'd' | 'e') => `01900000-0000-7000-8000-00000000${letter}001`;

const photoForm = (): FormCase => {
  const store = fakePhotoEditStore([syntheticPhoto(PHOTO_ID, WALL_ID, { note: 'Steckdose' })]);
  const { photo } = store.access.repositories;
  return {
    ...store,
    route: `/photo/edit?photoId=${PHOTO_ID}`,
    label: NOTE,
    start: 'Steckdose',
    save: 'Speichern',
    stored: () => store.photos()[0]?.note,
    hideOnce: () => jest.spyOn(photo, 'findById').mockReturnValueOnce(null),
  };
};

const propertyForm = (label: string, start: string, field: 'name' | 'address') => (): FormCase => {
  const store = fakePropertyEditStore({ properties: [house] });
  const { property } = store.access.repositories;
  return {
    ...store,
    route: `/property/edit?propertyId=${HOUSE_ID}`,
    label,
    start,
    save: 'Speichern',
    stored: () => store.properties()[0]?.[field],
    hideOnce: () => jest.spyOn(property, 'findById').mockReturnValueOnce(null),
  };
};

const renameRoomForm = (): FormCase => {
  const store = fakeRoomStore({ properties: [house], floors: [ground], rooms: [kitchen] });
  const { room } = store.access.repositories;
  return {
    ...store,
    route: `/room/rename?roomId=${KITCHEN_ID}`,
    label: 'Name',
    start: 'Küche',
    save: 'Speichern',
    stored: () => store.rooms[0]?.name,
    hideOnce: () => jest.spyOn(room, 'findById').mockReturnValueOnce(null),
  };
};

const renameFloorForm = (): FormCase => {
  const store = fakeFloorStore({ properties: [house], floors: [ground] });
  const { floor } = store.access.repositories;
  return {
    ...store,
    route: `/floor/rename?floorId=${GROUND_ID}`,
    label: 'Name',
    start: 'Erdgeschoss',
    save: 'Speichern',
    stored: () => store.floors[0]?.name,
    hideOnce: () => jest.spyOn(floor, 'findById').mockReturnValueOnce(null),
  };
};

const createRoomForm = (): NewFormCase => {
  const store = fakeRoomStore({ properties: [house], floors: [ground] });
  const { floor } = store.access.repositories;
  return {
    ...store,
    route: `/room/new?floorId=${GROUND_ID}`,
    label: 'Eigener Name',
    start: '',
    save: 'Raum anlegen',
    toTrash: () => store.removeRoom(firstId('e')),
    restore: () => store.restoreRoom(firstId('e')),
    purge: () => store.purgeRoom(firstId('e')),
    names: () => store.rooms.map(({ name }) => name),
    stored: () => store.rooms[0]?.name,
    hideOnce: () => jest.spyOn(floor, 'findById').mockReturnValueOnce(null),
  };
};

const createFloorForm = (): NewFormCase => {
  const store = fakeFloorStore({ properties: [house] });
  const { property } = store.access.repositories;
  return {
    ...store,
    route: `/floor/new?propertyId=${HOUSE_ID}`,
    label: 'Name',
    start: '',
    save: 'Geschoss anlegen',
    toTrash: () => store.removeFloor(firstId('d')),
    restore: () => store.restoreFloor(firstId('d')),
    purge: () => store.purgeFloor(firstId('d')),
    names: () => store.floors.map(({ name }) => name),
    stored: () => store.floors[0]?.name,
    hideOnce: () => jest.spyOn(property, 'findById').mockReturnValueOnce(null),
  };
};

const createWallForm = (): NewFormCase => {
  const store = fakeWallStore({ rooms: [kitchen] });
  const { room } = store.access.repositories;
  return {
    ...store,
    route: `/wall/new?roomId=${KITCHEN_ID}`,
    label: 'Name',
    start: '',
    save: 'Wand anlegen',
    toTrash: () => store.removeWall(firstId('c')),
    restore: () => store.restoreWall(firstId('c')),
    purge: () => store.purgeWall(firstId('c')),
    names: () => store.walls.map(({ name }) => name),
    stored: () => store.walls[0]?.name,
    hideOnce: () => jest.spyOn(room, 'findById').mockReturnValueOnce(null),
  };
};

/** The forms of an entry that is stored already. */
const STORED_FORMS = [
  ['"Foto bearbeiten"', photoForm],
  ['"Zuhause bearbeiten" (name)', propertyForm('Name', 'Haus Muster', 'name')],
  ['"Zuhause bearbeiten" (address)', propertyForm(ADDRESS, 'Musterweg 1', 'address')],
  ['"Raum umbenennen"', renameRoomForm],
  ['"Geschoss umbenennen"', renameFloorForm],
] as const;

/** The forms of a new entry, with the title once what it belongs to is deleted. */
const NEW_FORMS = [
  ['"Raum anlegen"', createRoomForm, 'Geschoss gelöscht'],
  ['"Geschoss anlegen"', createFloorForm, 'Zuhause gelöscht'],
  ['"Wand anlegen"', createWallForm, 'Raum gelöscht'],
] as const;

const ALL_FORMS = [
  ...STORED_FORMS,
  ...NEW_FORMS.map(([name, formCase]) => [name, formCase] as const),
] as const;

/** Opens an empty page and the form of `route` on top of it. */
async function open({ access, route }: Pick<FormCase, 'access' | 'route'>) {
  const Layout = () => (
    <DataAccessProvider value={access}>
      <Stack />
    </DataAccessProvider>
  );
  const rendered = await renderRouter(
    {
      _layout: Layout,
      index: () => null,
      'photo/edit': EditPhotoRoute,
      'property/edit': EditPropertyRoute,
      'room/new': CreateRoomRoute,
      'room/rename': RenameRoomRoute,
      'floor/new': CreateFloorRoute,
      'floor/rename': RenameFloorRoute,
      'wall/new': CreateWallRoute,
    },
    { initialUrl: '/' },
  );
  await act(() => router.push(route as '/'));
  return rendered;
}

const type = (label: string, text: string) =>
  fireEvent.changeText(screen.getByLabelText(label), text);
const press = (name: string) => fireEvent.press(screen.getByRole('button', { name }));
const valueOf = (label: string): unknown => screen.getByLabelText(label).props.value;
const goBack = () => act(() => router.back());

afterEach(() => {
  jest.restoreAllMocks();
});

describe.each(ALL_FORMS)('leaving %s', (_name, formCase) => {
  it('asks nothing without a change, also once a change is taken back', async () => {
    const alert = spyOnAlert();
    const form = formCase();
    const rendered = await open(form);
    await type(form.label, 'Anders');
    await type(form.label, form.start);

    await goBack();

    expect(alert.shown()).toEqual([]);
    expect(rendered.getPathname()).toBe('/');
  });

  it('asks before changed input is dropped, and keeps it unless told', async () => {
    const alert = spyOnAlert();
    const form = formCase();
    const before = form.stored();
    const rendered = await open(form);
    const path = rendered.getPathname();
    await type(form.label, 'Anders');

    await goBack();
    expect(alert.last()).toMatchObject({
      title: QUESTION,
      message: expect.stringMatching(UNSAVED),
    });
    await alert.press('Weiter bearbeiten');
    expect(rendered.getPathname()).toBe(path);
    expect(valueOf(form.label)).toBe('Anders');

    await goBack();
    await alert.press('Verwerfen');
    expect(alert.shown()).toHaveLength(2);
    expect(rendered.getPathname()).toBe('/');
    expect(form.stored()).toBe(before);
  });

  it('asks nothing after a save', async () => {
    const alert = spyOnAlert();
    const form = formCase();
    const rendered = await open(form);
    await type(form.label, 'Anders');

    await press(form.save);

    expect(form.stored()).toBe('Anders');
    expect(rendered.getPathname()).toBe('/');
    expect(alert.shown()).toEqual([]);
  });

  it('says that the input may be stored after an unconfirmed save, and leaves once it is', async () => {
    const alert = spyOnAlert();
    const form = formCase();
    form.queueFailure({ kind: 'landThenFail', error: COMMIT_FAILED });
    const rendered = await open(form);
    await type(form.label, 'Anders');
    await press(form.save);

    await goBack();
    expect(alert.last()).toMatchObject({
      title: QUESTION,
      message: expect.stringMatching(MAYBE_SAVED),
    });
    await alert.press('Weiter bearbeiten');
    await press('Neu laden');

    expect(alert.shown()).toHaveLength(1);
    expect(rendered.getPathname()).toBe('/');
  });

  it('asks nothing for what was stored before, once a failed save wrote nothing', async () => {
    const alert = spyOnAlert();
    const form = formCase();
    form.queueFailure({
      kind: 'throw',
      error: new DatabaseError({
        code: 'write-failed',
        step: 'statement',
        reason: 'error',
        entity: null,
      }),
    });
    const rendered = await open(form);
    await type(form.label, 'Anders');
    await press(form.save);
    await goBack();
    expect(alert.last().message).toMatch(UNSAVED);
    await alert.press('Weiter bearbeiten');

    await type(form.label, form.start);
    await goBack();

    expect(alert.shown()).toHaveLength(1);
    expect(rendered.getPathname()).toBe('/');
  });
});

describe.each(STORED_FORMS)('%s with its entry deleted meanwhile', (_name, formCase) => {
  it('says so on "Neu laden", keeps the input, and saves it once the entry is back', async () => {
    const alert = spyOnAlert();
    const form = formCase();
    form.queueFailure({ kind: 'throw', error: COMMIT_FAILED });
    const rendered = await open(form);
    const path = rendered.getPathname();
    await type(form.label, 'Anders');
    await press(form.save);

    form.hideOnce();
    await press('Neu laden');

    expect(rendered.getPathname()).toBe(path);
    expect(screen.getByRole('header', { name: 'Eintrag gelöscht' })).toBeOnTheScreen();
    expect(screen.getByText(DELETED)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: form.save })).toBeNull();
    expect(valueOf(form.label)).toBe('Anders');
    await goBack();
    expect(alert.last().title).toBe(QUESTION);
    await alert.press('Weiter bearbeiten');

    await press('Neu laden');
    await press(form.save);

    expect(form.stored()).toBe('Anders');
    expect(rendered.getPathname()).toBe('/');
    expect(alert.shown()).toHaveLength(1);
  });
});

describe.each(NEW_FORMS)('%s on "Neu laden" (#760)', (_name, formCase, parentDeleted) => {
  it('says that what the entry belongs to is deleted, and saves once it is back', async () => {
    const alert = spyOnAlert();
    const form = formCase();
    form.queueFailure({ kind: 'throw', error: COMMIT_FAILED });
    const rendered = await open(form);
    const path = rendered.getPathname();
    await type(form.label, 'Anders');
    await press(form.save);

    form.hideOnce();
    await press('Neu laden');

    expect(rendered.getPathname()).toBe(path);
    expect(screen.getByRole('header', { name: parentDeleted })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: form.save })).toBeNull();
    expect(valueOf(form.label)).toBe('Anders');
    await goBack();
    expect(alert.last().title).toBe(QUESTION);
    await alert.press('Weiter bearbeiten');

    await press('Neu laden');
    await press(form.save);

    expect(form.stored()).toBe('Anders');
    expect(rendered.getPathname()).toBe('/');
    expect(alert.shown()).toHaveLength(1);
  });

  it('asks before a name typed after the try that landed is dropped', async () => {
    const alert = spyOnAlert();
    const form = formCase();
    form.queueFailure({ kind: 'landThenFail', error: COMMIT_FAILED });
    const rendered = await open(form);
    const path = rendered.getPathname();
    await type(form.label, 'Andres');
    await press(form.save);
    await type(form.label, 'Anders');
    await press('Neu laden');
    expect(rendered.getPathname()).toBe(path);

    await goBack();
    expect(alert.last().message).toMatch(UNSAVED);
    await alert.press('Weiter bearbeiten');

    // What is stored already can be left without a question.
    await type(form.label, 'Andres');
    await goBack();
    expect(alert.shown()).toHaveLength(1);
    expect(rendered.getPathname()).toBe('/');
    expect(form.stored()).toBe('Andres');
  });
});

describe.each(NEW_FORMS)('%s with the new entry in the trash (#763)', (_name, formCase, _title) => {
  /** A first name landed unconfirmed, and another one is typed. */
  const openAfterLanding = async () => {
    const form = formCase();
    form.queueFailure({ kind: 'landThenFail', error: COMMIT_FAILED });
    const rendered = await open(form);
    await type(form.label, 'Andres');
    await press(form.save);
    await type(form.label, 'Anders');
    return { form, rendered, path: rendered.getPathname() };
  };
  const expectDeleted = (form: NewFormCase) => {
    expect(screen.getByRole('header', { name: 'Eintrag gelöscht' })).toBeOnTheScreen();
    expect(screen.getByText(DELETED)).toBeOnTheScreen();
    expect(screen.queryByText(/noch nicht angelegt/)).toBeNull();
    expect(screen.queryByRole('button', { name: form.save })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Umbenennen' })).toBeNull();
    expect(valueOf(form.label)).toBe('Anders');
  };

  it('says so, keeps the name, and renames the entry once it is restored', async () => {
    const { form, rendered, path } = await openAfterLanding();
    form.toTrash();

    await press('Neu laden');
    expect(rendered.getPathname()).toBe(path);
    expectDeleted(form);

    form.restore();
    await press('Neu laden');
    await press('Umbenennen');
    expect(form.names()).toEqual(['Anders']);
    expect(rendered.getPathname()).toBe('/');
  });

  it('says so if it is deleted while "Umbenennen" is the step, and creates it once it is gone for good', async () => {
    const { form, rendered } = await openAfterLanding();
    await press('Neu laden');
    form.toTrash();

    await press('Umbenennen');
    await press('Neu laden');
    expectDeleted(form);

    form.purge();
    await press('Neu laden');
    await press(form.save);
    expect(form.names()).toEqual(['Anders']);
    expect(rendered.getPathname()).toBe('/');
  });
});

describe('"Foto bearbeiten"', () => {
  it('asks on "Abbrechen" too, also if only the stage changed', async () => {
    const alert = spyOnAlert();
    const rendered = await open(photoForm());
    await fireEvent.press(screen.getByRole('radio', { name: 'Fertig' }));

    await press('Abbrechen');
    expect(alert.last().title).toBe(QUESTION);
    expect(rendered.getPathname()).toBe('/photo/edit');
    await alert.press('Verwerfen');

    expect(rendered.getPathname()).toBe('/');
  });

  it('leaves on "Abbrechen" without a question if nothing changed', async () => {
    const alert = spyOnAlert();
    const rendered = await open(photoForm());

    await press('Abbrechen');

    expect(alert.shown()).toEqual([]);
    expect(rendered.getPathname()).toBe('/');
  });
});

describe('"Zuhause löschen" with changed input', () => {
  const openHome = async (trash: ReturnType<typeof fakeTrash>) => {
    const form = propertyForm(ADDRESS, 'Musterweg 1', 'address')();
    const rendered = await open({ ...form, access: withTrash(form.access, trash) });
    await type(ADDRESS, 'Seeweg 2');
    await press('Zuhause löschen');
    return rendered;
  };

  it('asks nothing more once the home is deleted', async () => {
    const alert = spyOnAlert();
    const trash = fakeTrash({});
    const rendered = await openHome(trash);

    await alert.press('Löschen');

    expect(trash.moved).toHaveLength(1);
    expect(alert.shown()).toHaveLength(1);
    expect(rendered.getPathname()).toBe('/');
  });

  it('asks before it leaves if nobody knows whether the home is deleted', async () => {
    const alert = spyOnAlert();
    const trash = fakeTrash({});
    trash.queueMoveFailure(COMMIT_FAILED);
    const rendered = await openHome(trash);
    await alert.press('Löschen');

    await alert.press('Neu laden');

    expect(alert.last().title).toBe(QUESTION);
    expect(rendered.getPathname()).toBe('/property/edit');
    expect(valueOf(ADDRESS)).toBe('Seeweg 2');
  });
});

describe('the step "Erster Raum"', () => {
  it('never asks: it is no page of its own that could be left', async () => {
    const alert = spyOnAlert();
    const { access } = createRoomForm();
    const rendered = await renderRouter(
      {
        index: () => null,
        step: () => (
          <FirstRoomStep
            access={access}
            property={house}
            floors={[ground]}
            onCreated={jest.fn()}
            onSkip={jest.fn()}
          />
        ),
      },
      { initialUrl: '/' },
    );
    await act(() => router.push('/step' as '/'));
    await type('Eigener Name', 'Bad');

    await goBack();

    expect(alert.shown()).toEqual([]);
    expect(rendered.getPathname()).toBe('/');
  });
});
