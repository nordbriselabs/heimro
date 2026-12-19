// The trash screen (#189) without a navigator, over a fake trash repository: the list of groups,
// the empty state, a failed read with "Erneut versuchen", safe mode, the read on return and the
// place for each row's actions. The route from the More tab is tested in
// __tests__/app/navigation.test.tsx.
import { describe, expect, it, jest } from '@jest/globals';
import { DatabaseError, type TrashGroupListItem } from '@nordbrise/home-core';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { Pressable, Text } from 'react-native';

import { TrashScreen, type TrashScreenProps } from '../../../features/trash/trash-screen';
import { format } from '../../../i18n/format';
import type { DataAccess } from '../../../services/data-access/data-access';
import { DataAccessProvider } from '../../../services/data-access/data-access-context';
import { refocus } from '../../../test-support/fake-focus';
import { fakeReadAccess } from '../../../test-support/fake-read-access';
import { fakeTrashList, withTrash, type FakeTrashList } from '../../../test-support/fake-trash';

jest.mock('expo-router', () => ({
  useFocusEffect: jest.requireActual<typeof import('../../../test-support/fake-focus')>(
    '../../../test-support/fake-focus',
  ).fakeUseFocusEffect,
}));

const KITCHEN_ID = '01900000-0000-7000-8000-000000000001';
const PHOTO_ID = '01900000-0000-7000-8000-000000000002';
const DELETED_AT = Date.UTC(2026, 11, 15, 9, 0, 0);
const TAKEN_AT = Date.UTC(2026, 2, 12, 10, 0, 0);

const KITCHEN: TrashGroupListItem = {
  root: { entity: 'room', id: KITCHEN_ID },
  deletedAt: DELETED_AT,
  counts: { room: 1, wall: 2, photo: 5 },
  label: { kind: 'name', name: 'Küche' },
};

const PHOTO: TrashGroupListItem = {
  root: { entity: 'photo', id: PHOTO_ID },
  deletedAt: DELETED_AT - 1_000,
  counts: { photo: 1 },
  label: { kind: 'photo', stage: 'shell', takenAt: TAKEN_AT },
};

const EMPTY_TITLE = 'Der Papierkorb ist leer';

function readyAccess(trash: FakeTrashList): DataAccess {
  const ready = fakeReadAccess({});
  if (ready.kind !== 'ready') throw new Error('expected a ready access');
  return withTrash(ready, trash);
}

async function renderScreen(access: DataAccess, props: TrashScreenProps = {}) {
  await render(
    <DataAccessProvider value={access}>
      <TrashScreen {...props} />
    </DataAccessProvider>,
  );
}

describe('TrashScreen', () => {
  it('lists each group with its kind, name and what went along, newest first', async () => {
    await renderScreen(readyAccess(fakeTrashList([KITCHEN, PHOTO])));

    const photoTitle = `Foto vom ${format.date(TAKEN_AT)}, Rohbau`;
    expect(screen.getByText('Raum Küche')).toBeOnTheScreen();
    expect(screen.getByText('2 Wände, 5 Fotos')).toBeOnTheScreen();
    expect(screen.getByText(photoTitle)).toBeOnTheScreen();
    expect(screen.getByLabelText('Raum Küche, 2 Wände, 5 Fotos')).toBeOnTheScreen();
    expect(screen.getByLabelText(photoTitle)).toBeOnTheScreen();
    const labels = screen
      .getAllByLabelText(/^(Raum|Foto)/)
      .map((row) => row.props.accessibilityLabel);
    expect(labels).toEqual(['Raum Küche, 2 Wände, 5 Fotos', photoTitle]);
    expect(screen.queryByText(EMPTY_TITLE)).toBeNull();
  });

  it('shows no "frühestens" date and no actions yet', async () => {
    await renderScreen(readyAccess(fakeTrashList([KITCHEN])));

    expect(screen.queryByText(/frühestens/)).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('gives each row a place for its actions, with the group and a reload', async () => {
    const trash = fakeTrashList([KITCHEN, PHOTO]);
    await renderScreen(readyAccess(trash), {
      renderActions: (group, reload) => (
        <Pressable accessibilityRole="button" onPress={reload}>
          <Text>{`Aktion ${group.root.entity}`}</Text>
        </Pressable>
      ),
    });

    expect(screen.getByText('Aktion room')).toBeOnTheScreen();
    expect(screen.getByText('Aktion photo')).toBeOnTheScreen();
    // The action sits beside the row's text, so a screen reader reaches it on its own.
    expect(screen.getByRole('button', { name: 'Aktion room' })).toBeOnTheScreen();

    trash.setGroups([PHOTO]);
    await fireEvent.press(screen.getByText('Aktion room'));

    expect(screen.queryByText('Raum Küche')).toBeNull();
    expect(screen.getByText('Aktion photo')).toBeOnTheScreen();
    expect(trash.listCalls()).toBe(2);
  });

  it('shows a calm empty state for an empty trash', async () => {
    await renderScreen(readyAccess(fakeTrashList([])));

    expect(screen.getByRole('header', { name: EMPTY_TITLE })).toBeOnTheScreen();
    expect(
      screen.getByText(
        'Was gelöscht wird, kommt zuerst hierher. Gerade liegt nichts im Papierkorb.',
      ),
    ).toBeOnTheScreen();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('explains a failed read without the error text and reads again on "Erneut versuchen"', async () => {
    const trash = fakeTrashList([KITCHEN]);
    trash.queueListFailure(
      new DatabaseError(
        { code: 'read-failed', entity: 'room' },
        { cause: new Error('SQLITE_IOERR') },
      ),
    );
    await renderScreen(readyAccess(trash));

    expect(screen.getByRole('header', { name: 'Daten nicht geladen' })).toBeOnTheScreen();
    expect(screen.queryByText(/SQLITE_IOERR/)).toBeNull();
    expect(screen.queryByText('Raum Küche')).toBeNull();

    await fireEvent.press(screen.getByRole('button', { name: 'Erneut versuchen' }));

    expect(screen.getByText('Raum Küche')).toBeOnTheScreen();
    expect(trash.listCalls()).toBe(2);
  });

  it('shows the general message with a next step for an unexpected error', async () => {
    const trash = fakeTrashList([]);
    trash.queueListFailure(new Error('boom'));
    await renderScreen(readyAccess(trash));

    expect(screen.queryByText(/boom/)).toBeNull();
    expect(screen.getAllByRole('button')).toHaveLength(1);
  });

  it('explains that the data did not open when the database did not start', async () => {
    await renderScreen({ kind: 'unavailable', reason: 'data-folder-unexpected' });

    expect(screen.getByRole('header', { name: 'Daten nicht geladen' })).toBeOnTheScreen();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('reads the trash again when the user comes back to the screen', async () => {
    const trash = fakeTrashList([KITCHEN]);
    await renderScreen(readyAccess(trash));
    expect(screen.getByText('Raum Küche')).toBeOnTheScreen();

    trash.setGroups([]);
    await refocus();

    expect(screen.getByRole('header', { name: EMPTY_TITLE })).toBeOnTheScreen();
    expect(trash.listCalls()).toBe(2);
  });
});
