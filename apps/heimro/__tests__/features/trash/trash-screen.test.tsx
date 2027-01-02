// The trash screen (#189) without a navigator, over a fake trash repository: the list of groups,
// the empty state, a failed read with "Erneut versuchen", safe mode, the read on return and the
// place for each row's actions. The route from the More tab is tested in
// __tests__/app/navigation.test.tsx.
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  DatabaseError,
  TRASH_RETENTION_MS,
  type SyncedEntity,
  type TrashGroupListItem,
  type TrashGroupSummary,
} from '@nordbrise/home-core';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';

import { earliestPurgeText } from '../../../features/trash/purge-group';
import { TrashScreen, type TrashScreenProps } from '../../../features/trash/trash-screen';
import { i18n } from '../../../i18n';
import { format } from '../../../i18n/format';
import type { DataAccess } from '../../../services/data-access/data-access';
import { DataAccessProvider } from '../../../services/data-access/data-access-context';
import type { AskDialog, Dialog } from '../../../services/dialog';
import { createKeptPurgedFilesCounter } from '../../../services/housekeeping/kept-purged-files';
import type { EmptyTrashOutcome } from '../../../services/trash/empty-trash';
import type { ManualPurgeOutcome } from '../../../services/trash/manual-purge';
import { blur, refocus } from '../../../test-support/fake-focus';
import { fakeReadAccess } from '../../../test-support/fake-read-access';
import { fakeTrashList, withTrash, type FakeTrashList } from '../../../test-support/fake-trash';

jest.mock('expo-router', () => ({
  router: { push: jest.fn() },
  useFocusEffect: jest.requireActual<typeof import('../../../test-support/fake-focus')>(
    '../../../test-support/fake-focus',
  ).fakeUseFocusEffect,
}));

const KITCHEN_ID = '01900000-0000-7000-8000-000000000001';
const PHOTO_ID = '01900000-0000-7000-8000-000000000002';
const WALL_ID = '01900000-0000-7000-8000-000000000003';
const DELETED_AT = Date.UTC(2026, 11, 15, 9, 0, 0);
const TAKEN_AT = Date.UTC(2026, 2, 12, 10, 0, 0);

const KITCHEN: TrashGroupListItem = {
  root: { entity: 'room', id: KITCHEN_ID },
  deletedAt: DELETED_AT,
  counts: { room: 1, wall: 2, photo: 5 },
  labelPhotos: 0,
  label: { kind: 'name', name: 'Küche' },
};

const PHOTO: TrashGroupListItem = {
  root: { entity: 'photo', id: PHOTO_ID },
  deletedAt: DELETED_AT - 1_000,
  counts: { photo: 1 },
  labelPhotos: 0,
  label: { kind: 'photo', stage: 'shell', takenAt: TAKEN_AT },
};

const EMPTY_TITLE = 'Der Papierkorb ist leer';

beforeEach(() => {
  jest.mocked(router.push).mockClear();
});

const t = i18n.t.bind(i18n);

function earliestText(deletedAt: number | null): string {
  const text = earliestPurgeText(deletedAt, t);
  if (text === null) throw new Error('expected a date');
  return text;
}

const KITCHEN_LABEL = `Raum Küche, 2 Wände, 5 Fotos, ${earliestText(DELETED_AT)}`;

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
    const photoEarliest = earliestText(PHOTO.deletedAt);
    expect(screen.getByText('Raum Küche')).toBeOnTheScreen();
    expect(screen.getByText('2 Wände, 5 Fotos')).toBeOnTheScreen();
    expect(screen.getByText(photoTitle)).toBeOnTheScreen();
    expect(screen.getByLabelText(KITCHEN_LABEL)).toBeOnTheScreen();
    const labels = screen
      // The rows' texts; their buttons' labels end in "wiederherstellen".
      .getAllByLabelText(/^(Raum|Foto).*gelöscht$/)
      .map((row) => row.props.accessibilityLabel);
    expect(labels).toEqual([KITCHEN_LABEL, `${photoTitle}, ${photoEarliest}`]);
    expect(screen.queryByText(EMPTY_TITLE)).toBeNull();
  });

  it('shows each group\'s "frühestens" date, and none for an unreadable deleted_at', async () => {
    const undated: TrashGroupListItem = {
      root: { entity: 'wall', id: WALL_ID },
      deletedAt: null,
      counts: { wall: 1 },
      labelPhotos: 0,
      label: { kind: 'name', name: 'Nordwand' },
    };
    await renderScreen(readyAccess(fakeTrashList([KITCHEN, undated])));

    expect(screen.getByText(earliestText(DELETED_AT))).toBeOnTheScreen();
    expect(earliestText(DELETED_AT)).toBe(
      `Wird frühestens am ${format.date(DELETED_AT + TRASH_RETENTION_MS)} endgültig gelöscht`,
    );
    expect(screen.getAllByText(/frühestens/)).toHaveLength(1);
    expect(screen.getByLabelText('Wand Nordwand')).toBeOnTheScreen();
  });

  it('offers only "Wiederherstellen" without a purge', async () => {
    await renderScreen(readyAccess(fakeTrashList([KITCHEN])));

    expect(screen.getAllByRole('button').map((button) => button.props.accessibilityLabel)).toEqual([
      'Raum Küche wiederherstellen',
    ]);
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

/** An `AskDialog` that answers with `choices` in turn and records the title of every dialog. */
function fakeAsk(...choices: string[]) {
  const titles: string[] = [];
  const ask = ((dialog: Dialog<string>) => {
    titles.push(dialog.title);
    const choice = choices.shift();
    if (choice === undefined)
      throw new Error('test: the dialog was shown more often than answered');
    return Promise.resolve(choice);
  }) as AskDialog;
  return { ask, titles };
}

const blockedBy = (state: 'active' | 'trashed', entity: SyncedEntity, id: string): DatabaseError =>
  new DatabaseError({
    code: 'purge-blocked',
    entity: 'room',
    id: KITCHEN_ID,
    reference: { entity, column: 'room_id' },
    blockedBy: { state, entity, id },
  });

/**
 * A purge over `trash`: every call records the confirmed root; a queued outcome answers it, else
 * the group leaves the list and the purge succeeds.
 */
function fakePurge(trash: FakeTrashList, groups: readonly TrashGroupListItem[]) {
  const outcomes: ManualPurgeOutcome[] = [];
  const confirmed: TrashGroupSummary[] = [];
  const purge = (summary: TrashGroupSummary): Promise<ManualPurgeOutcome> => {
    confirmed.push(summary);
    const queued = outcomes.shift();
    if (queued !== undefined) return Promise.resolve(queued);
    trash.setGroups(groups.filter((group) => group.root.id !== summary.root.id));
    return Promise.resolve({ kind: 'purged', purgedRows: 1, filesStep: 'done', keptFiles: 0 });
  };
  return { purge, outcomes, confirmed };
}

/**
 * An `AskDialog` whose dialogs stay open until the test answers them. `answer` answers the open one
 * and lets the flow run on.
 */
function openAsk() {
  const titles: string[] = [];
  let resolveOpen: (choice: string) => void = () => {
    throw new Error('test: no dialog is open');
  };
  const ask = ((dialog: Dialog<string>) => {
    titles.push(dialog.title);
    return new Promise<string>((resolve) => {
      resolveOpen = resolve;
    });
  }) as AskDialog;
  const answer = (choice: string) =>
    act(async () => {
      resolveOpen(choice);
      await new Promise<void>((resolve) => setTimeout(() => resolve(), 0));
    });
  return { ask, titles, answer };
}

/**
 * Renders the screen over `trash`; `replaceData` hands it other data as a renewal does
 * (`DataAccessProvider`), so the screen of before is gone. The new trash holds `newTrash`.
 */
async function renderReplaceable(trash: FakeTrashList, props: TrashScreenProps) {
  const app = (access: DataAccess) => (
    <DataAccessProvider value={access}>
      <TrashScreen {...props} />
    </DataAccessProvider>
  );
  const view = await render(app(readyAccess(trash)));
  const newTrash = fakeTrashList([KITCHEN]);
  const replaceData = async () => {
    await view.rerender(app(readyAccess(newTrash)));
  };
  return { newTrash, replaceData };
}

describe("TrashScreen: the automatic purge's pending note (#167)", () => {
  const NOTE_ONE =
    '1 Datei bleibt vorerst auf dem Gerät, deine Einträge sind gelöscht. Es ist nichts zu tun.';

  it('shows the pending count once on the visit, above the list, and resets it', async () => {
    const counter = createKeptPurgedFilesCounter();
    counter.recordAutomatic(1);
    const take = () => counter.takePending();

    await renderScreen(readyAccess(fakeTrashList([KITCHEN])), { takePendingKeptFiles: take });

    expect(screen.getByText(NOTE_ONE)).toBeOnTheScreen();
    expect(screen.getByLabelText(KITCHEN_LABEL)).toBeOnTheScreen();
    expect(counter.read()).toEqual({ manual: 0, automatic: 1, pending: 0 });

    await refocus();
    expect(screen.queryByText(NOTE_ONE)).toBeNull();
  });

  it('shows nothing for a pending count of 0', async () => {
    await renderScreen(readyAccess(fakeTrashList([])), { takePendingKeptFiles: () => 0 });

    expect(screen.getByText(EMPTY_TITLE)).toBeOnTheScreen();
    expect(screen.queryByText(/vorerst/)).toBeNull();
  });
});

describe('TrashScreen "Endgültig löschen"', () => {
  const PURGE_KITCHEN = 'Raum Küche endgültig löschen';

  async function setUp(groups: readonly TrashGroupListItem[], ...choices: string[]) {
    const trash = fakeTrashList(groups);
    const fake = fakePurge(trash, groups);
    const dialogs = fakeAsk(...choices);
    await renderScreen(readyAccess(trash), { purge: fake.purge, ask: dialogs.ask });
    return { trash, fake, dialogs };
  }

  it('offers it on each row, named for a screen reader', async () => {
    await setUp([KITCHEN, PHOTO]);

    expect(screen.getByRole('button', { name: PURGE_KITCHEN })).toBeOnTheScreen();
    expect(screen.getAllByText('Endgültig löschen')).toHaveLength(2);
  });

  it('removes the group from the list after the confirmed purge', async () => {
    const { trash, fake, dialogs } = await setUp([KITCHEN, PHOTO], 'purge');

    await fireEvent.press(screen.getByRole('button', { name: PURGE_KITCHEN }));

    expect(dialogs.titles).toEqual(['Endgültig löschen?']);
    expect(fake.confirmed).toEqual([
      {
        root: KITCHEN.root,
        deletedAt: KITCHEN.deletedAt,
        counts: KITCHEN.counts,
        labelPhotos: KITCHEN.labelPhotos,
      },
    ]);
    expect(screen.queryByText('Raum Küche')).toBeNull();
    expect(screen.getByText(`Foto vom ${format.date(TAKEN_AT)}, Rohbau`)).toBeOnTheScreen();
    expect(trash.listCalls()).toBe(2);
  });

  it('leaves the group as it is on cancel and purges nothing', async () => {
    const { trash, fake } = await setUp([KITCHEN], 'cancel');

    await fireEvent.press(screen.getByRole('button', { name: PURGE_KITCHEN }));

    expect(fake.confirmed).toEqual([]);
    expect(screen.getByLabelText(KITCHEN_LABEL)).toBeOnTheScreen();
    expect(trash.listCalls()).toBe(1);
  });

  it('leaves the group visible after a failure the user closed', async () => {
    const { trash, fake, dialogs } = await setUp([KITCHEN], 'purge', 'close');
    fake.outcomes.push({
      kind: 'failed',
      error: new DatabaseError({
        code: 'write-failed',
        step: 'statement',
        reason: 'error',
        entity: 'room',
      }),
    });

    await fireEvent.press(screen.getByRole('button', { name: PURGE_KITCHEN }));

    expect(dialogs.titles).toEqual(['Endgültig löschen?', 'Nicht endgültig gelöscht']);
    expect(screen.getByLabelText(KITCHEN_LABEL)).toBeOnTheScreen();
    expect(trash.listCalls()).toBe(1);
  });

  it('reads the trash again after a failure answered with "Neu laden"', async () => {
    const { trash, fake } = await setUp([KITCHEN], 'purge', 'reload');
    fake.outcomes.push({
      kind: 'failed',
      error: new DatabaseError({ code: 'entity-not-found', entity: 'room', id: KITCHEN_ID }),
    });

    await fireEvent.press(screen.getByRole('button', { name: PURGE_KITCHEN }));

    expect(screen.getByLabelText(KITCHEN_LABEL)).toBeOnTheScreen();
    expect(trash.listCalls()).toBe(2);
  });

  it('shows a blocking group of the trash at its row when the user opens it', async () => {
    const { fake } = await setUp([KITCHEN, PHOTO], 'purge', 'open');
    fake.outcomes.push({ kind: 'failed', error: blockedBy('trashed', 'photo', PHOTO_ID) });
    const photoLabel = `Foto vom ${format.date(TAKEN_AT)}, Rohbau, ${earliestText(PHOTO.deletedAt)}`;
    expect(screen.getByLabelText(photoLabel)).not.toBeSelected();

    await fireEvent.press(screen.getByRole('button', { name: PURGE_KITCHEN }));

    expect(screen.getByLabelText(photoLabel)).toBeSelected();
    expect(screen.getByLabelText(KITCHEN_LABEL)).not.toBeSelected();
    expect(router.push).not.toHaveBeenCalled();
  });

  it('opens an active blocking Room on its screen', async () => {
    const { fake } = await setUp([KITCHEN], 'purge', 'open');
    fake.outcomes.push({ kind: 'failed', error: blockedBy('active', 'room', WALL_ID) });

    await fireEvent.press(screen.getByRole('button', { name: PURGE_KITCHEN }));

    expect(router.push).toHaveBeenCalledWith(
      { pathname: '/room/[roomId]', params: { roomId: WALL_ID } },
      { withAnchor: true },
    );
    expect(screen.getByLabelText(KITCHEN_LABEL)).toBeOnTheScreen();
  });

  it('opens nothing from a dialog of the data before they were replaced (#355)', async () => {
    const trash = fakeTrashList([KITCHEN]);
    const fake = fakePurge(trash, [KITCHEN]);
    fake.outcomes.push({ kind: 'failed', error: blockedBy('active', 'room', WALL_ID) });
    const dialogs = openAsk();
    const { newTrash, replaceData } = await renderReplaceable(trash, {
      purge: fake.purge,
      ask: dialogs.ask,
    });
    await fireEvent.press(screen.getByRole('button', { name: PURGE_KITCHEN }));
    await dialogs.answer('purge');
    expect(dialogs.titles).toEqual(['Endgültig löschen?', 'Noch nicht endgültig löschbar']);

    await replaceData();
    await dialogs.answer('open');

    expect(router.push).not.toHaveBeenCalled();
    expect(screen.getByLabelText(KITCHEN_LABEL)).toBeOnTheScreen();
    expect(newTrash.listCalls()).toBe(1);
  });

  it('ends without navigation for an active blocking item that has no screen', async () => {
    const { fake, dialogs } = await setUp([KITCHEN], 'purge', 'open');
    fake.outcomes.push({ kind: 'failed', error: blockedBy('active', 'material', WALL_ID) });

    await fireEvent.press(screen.getByRole('button', { name: PURGE_KITCHEN }));

    expect(dialogs.titles).toEqual(['Endgültig löschen?', 'Noch nicht endgültig löschbar']);
    expect(router.push).not.toHaveBeenCalled();
    expect(screen.getByLabelText(KITCHEN_LABEL)).toBeOnTheScreen();
  });

  it('opens nothing when the user closes the blocked dialog', async () => {
    const { fake } = await setUp([KITCHEN, PHOTO], 'purge', 'close');
    fake.outcomes.push({ kind: 'failed', error: blockedBy('trashed', 'photo', PHOTO_ID) });

    await fireEvent.press(screen.getByRole('button', { name: PURGE_KITCHEN }));

    expect(screen.getByLabelText(KITCHEN_LABEL)).not.toBeSelected();
    expect(router.push).not.toHaveBeenCalled();
  });

  it('shows the calm note after a purge that left files, also over the empty trash (#167)', async () => {
    const { fake } = await setUp([KITCHEN], 'purge');
    fake.outcomes.push({ kind: 'purged', purgedRows: 1, filesStep: 'done', keptFiles: 2 });

    await fireEvent.press(screen.getByRole('button', { name: PURGE_KITCHEN }));

    expect(
      screen.getByText(
        '2 Dateien bleiben vorerst auf dem Gerät, deine Einträge sind gelöscht. Es ist nichts zu tun.',
      ),
    ).toBeOnTheScreen();
    // A note, no error: no dialog beyond the confirmation, no button of its own.
    expect(screen.getAllByRole('button', { name: PURGE_KITCHEN })).toHaveLength(1);
  });

  it('shows no note after a purge that removed every file', async () => {
    await setUp([KITCHEN], 'purge');

    await fireEvent.press(screen.getByRole('button', { name: PURGE_KITCHEN }));

    expect(screen.getByText(EMPTY_TITLE)).toBeOnTheScreen();
    expect(screen.queryByText(/vorerst/)).toBeNull();
  });

  it('starts no second flow while a dialog is open', async () => {
    const trash = fakeTrashList([KITCHEN]);
    const fake = fakePurge(trash, [KITCHEN]);
    let answer: (choice: string) => void = () => undefined;
    const titles: string[] = [];
    const ask = ((dialog: Dialog<string>) => {
      titles.push(dialog.title);
      return new Promise<string>((resolve) => {
        answer = resolve;
      });
    }) as AskDialog;
    await renderScreen(readyAccess(trash), { purge: fake.purge, ask });

    await fireEvent.press(screen.getByRole('button', { name: PURGE_KITCHEN }));
    await fireEvent.press(screen.getByRole('button', { name: PURGE_KITCHEN }));
    expect(titles).toEqual(['Endgültig löschen?']);

    await act(async () => {
      answer('cancel');
      await Promise.resolve();
    });
    await fireEvent.press(screen.getByRole('button', { name: PURGE_KITCHEN }));
    expect(titles).toEqual(['Endgültig löschen?', 'Endgültig löschen?']);
  });
});

describe('TrashScreen "Papierkorb leeren"', () => {
  const EMPTY_BUTTON = 'Papierkorb leeren';
  const PHOTO_LABEL = `Foto vom ${format.date(TAKEN_AT)}, Rohbau, ${earliestText(PHOTO.deletedAt)}`;

  /** Waits a little, so the flow runs its awaits and the run's pauses between groups. */
  const settle = (): Promise<void> =>
    new Promise<void>((resolve) => setTimeout(() => resolve(), 10));

  /** Presses `name` and lets the flow run its awaits and timers. */
  async function pressAndSettle(name: string) {
    await act(async () => {
      fireEvent.press(screen.getByRole('button', { name }));
      await settle();
    });
  }

  /**
   * A run over `trash`: reports one progress through the screen's callback, waits for the gate a
   * test may set with `hold`, then leaves `left` in the trash and answers with `emptied`.
   */
  function fakeEmpty(trash: FakeTrashList, left: readonly TrashGroupListItem[] = []) {
    const runs: number[] = [];
    let gate: Promise<void> = Promise.resolve();
    const empty: NonNullable<TrashScreenProps['empty']> = async (
      _confirmed,
      _readFrom,
      onProgress,
    ) => {
      runs.push(runs.length + 1);
      await onProgress({ pass: 1, triedInPass: 1, groupsInPass: 2, purgedGroups: 1 });
      await gate;
      trash.setGroups(left);
      return {
        kind: 'emptied',
        purgedGroups: 2,
        blocked: [],
        failed: [],
        stopped: false,
        filesStep: 'done',
        keptFiles: 0,
      };
    };
    return {
      empty,
      runs,
      hold: () => {
        let release: () => void = () => undefined;
        gate = new Promise<void>((resolve) => (release = resolve));
        return () => release();
      },
    };
  }

  /** A run that leaves the Kitchen blocked by its active Wall. */
  const blockedByActiveWall = (): Extract<EmptyTrashOutcome, { kind: 'emptied' }> => ({
    kind: 'emptied',
    purgedGroups: 0,
    blocked: [
      {
        group: { ...KITCHEN.root, deletedAt: KITCHEN.deletedAt },
        error: blockedBy('active', 'wall', WALL_ID),
      },
    ],
    failed: [],
    stopped: false,
    filesStep: 'skipped',
    keptFiles: 0,
  });

  it('offers it only for a trash that is not empty', async () => {
    const trash = fakeTrashList([]);
    await renderScreen(readyAccess(trash), { empty: fakeEmpty(trash).empty });

    expect(screen.queryByRole('button', { name: EMPTY_BUTTON })).toBeNull();
  });

  it('offers nothing without an empty call', async () => {
    await renderScreen(readyAccess(fakeTrashList([KITCHEN])));

    expect(screen.queryByRole('button', { name: EMPTY_BUTTON })).toBeNull();
  });

  it('empties the trash after the confirmation, then shows the empty trash', async () => {
    const trash = fakeTrashList([KITCHEN, PHOTO]);
    const fake = fakeEmpty(trash);
    const dialogs = fakeAsk('empty');
    await renderScreen(readyAccess(trash), { empty: fake.empty, ask: dialogs.ask });

    await pressAndSettle(EMPTY_BUTTON);

    expect(dialogs.titles).toEqual(['Papierkorb leeren?']);
    expect(fake.runs).toEqual([1]);
    expect(screen.getByRole('header', { name: EMPTY_TITLE })).toBeOnTheScreen();
  });

  it('shows the progress while the run goes and starts no second run', async () => {
    const trash = fakeTrashList([KITCHEN, PHOTO]);
    const fake = fakeEmpty(trash);
    const release = fake.hold();
    const dialogs = fakeAsk('empty');
    await renderScreen(readyAccess(trash), { empty: fake.empty, ask: dialogs.ask });

    await pressAndSettle(EMPTY_BUTTON);

    expect(
      screen.getByText(
        'Papierkorb wird geleert. Durchgang 1: 1 von 2 Einträgen geprüft, 1 endgültig gelöscht.',
      ),
    ).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: EMPTY_BUTTON })).toBeDisabled();
    // The rows stay on the screen meanwhile.
    expect(screen.getByLabelText(KITCHEN_LABEL)).toBeOnTheScreen();
    await pressAndSettle(EMPTY_BUTTON);
    expect(fake.runs).toEqual([1]);
    expect(dialogs.titles).toEqual(['Papierkorb leeren?']);

    await act(async () => {
      release();
      await settle();
    });
    expect(screen.queryByText(/Papierkorb wird geleert/)).toBeNull();
    expect(screen.getByRole('header', { name: EMPTY_TITLE })).toBeOnTheScreen();
  });

  it('leaves the trash as it is on cancel', async () => {
    const trash = fakeTrashList([KITCHEN]);
    const fake = fakeEmpty(trash);
    const dialogs = fakeAsk('cancel');
    await renderScreen(readyAccess(trash), { empty: fake.empty, ask: dialogs.ask });

    await pressAndSettle(EMPTY_BUTTON);

    expect(fake.runs).toEqual([]);
    expect(screen.getByLabelText(KITCHEN_LABEL)).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: EMPTY_BUTTON })).toBeEnabled();
    // The screen's read and the confirmation's; no read after the cancel.
    expect(trash.listCalls()).toBe(2);
  });

  it('shows a group still blocked and opens its blocker in the trash', async () => {
    const trash = fakeTrashList([KITCHEN, PHOTO]);
    const empty: NonNullable<TrashScreenProps['empty']> = () =>
      Promise.resolve({
        kind: 'emptied',
        purgedGroups: 0,
        blocked: [
          {
            group: { ...KITCHEN.root, deletedAt: KITCHEN.deletedAt },
            error: blockedBy('trashed', 'photo', PHOTO_ID),
          },
        ],
        failed: [],
        stopped: false,
        filesStep: 'skipped',
        keptFiles: 0,
      });
    const dialogs = fakeAsk('empty', 'open');
    await renderScreen(readyAccess(trash), { empty, ask: dialogs.ask });

    await pressAndSettle(EMPTY_BUTTON);

    expect(dialogs.titles).toEqual(['Papierkorb leeren?', 'Raum Küche bleibt im Papierkorb']);
    expect(screen.getByLabelText(PHOTO_LABEL)).toBeSelected();
  });

  it('reads the trash again after a failure answered with "Neu laden"', async () => {
    const trash = fakeTrashList([KITCHEN]);
    const empty: NonNullable<TrashScreenProps['empty']> = () =>
      Promise.resolve({ kind: 'failed', error: new Error('synthetic run failure') });
    const dialogs = fakeAsk('empty', 'reload');
    await renderScreen(readyAccess(trash), { empty, ask: dialogs.ask });

    await pressAndSettle(EMPTY_BUTTON);

    // The screen's read, the confirmation's, and the read after "Neu laden".
    expect(trash.listCalls()).toBe(3);
    expect(screen.getByLabelText(KITCHEN_LABEL)).toBeOnTheScreen();
  });

  it('opens nothing once the user left the screen during the run', async () => {
    const trash = fakeTrashList([KITCHEN]);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const empty: NonNullable<TrashScreenProps['empty']> = async () => {
      await gate;
      return blockedByActiveWall();
    };
    const dialogs = fakeAsk('empty', 'open');
    const view = await render(
      <DataAccessProvider value={readyAccess(trash)}>
        <TrashScreen empty={empty} ask={dialogs.ask} />
      </DataAccessProvider>,
    );

    await pressAndSettle(EMPTY_BUTTON);
    await act(async () => {
      view.unmount();
    });
    await act(async () => {
      release();
      await settle();
    });

    expect(dialogs.titles).toEqual(['Papierkorb leeren?', 'Raum Küche bleibt im Papierkorb']);
    expect(router.push).not.toHaveBeenCalled();
  });

  it('opens an active blocker on its own screen while the screen is still shown', async () => {
    const trash = fakeTrashList([KITCHEN]);
    const empty: NonNullable<TrashScreenProps['empty']> = () =>
      Promise.resolve(blockedByActiveWall());
    const dialogs = fakeAsk('empty', 'open');
    await renderScreen(readyAccess(trash), { empty, ask: dialogs.ask });

    await pressAndSettle(EMPTY_BUTTON);

    expect(router.push).toHaveBeenCalledWith(
      { pathname: '/wall/[wallId]', params: { wallId: WALL_ID } },
      { withAnchor: true },
    );
  });

  describe('the calm note on files that stay for now (#285)', () => {
    const NOTE_TWO =
      '2 Dateien bleiben vorerst auf dem Gerät, deine Einträge sind gelöscht. Es ist nichts zu tun.';

    const emptied = (
      overrides: Partial<Extract<EmptyTrashOutcome, { kind: 'emptied' }>> = {},
    ): EmptyTrashOutcome => ({
      kind: 'emptied',
      purgedGroups: 1,
      blocked: [],
      failed: [],
      stopped: false,
      filesStep: 'done',
      keptFiles: 2,
      ...overrides,
    });

    /**
     * The screen wired to a counter as on the device. Every run waits for `release` and answers
     * with the next of `outcomes`.
     */
    async function setUp(outcomes: EmptyTrashOutcome[], ...choices: string[]) {
      const trash = fakeTrashList([KITCHEN]);
      const counter = createKeptPurgedFilesCounter();
      let open: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => (open = resolve));
      const empty: NonNullable<TrashScreenProps['empty']> = async () => {
        await gate;
        const outcome = outcomes.shift();
        if (outcome === undefined) throw new Error('test: more runs than outcomes');
        // As `emptyTrashUnderLock` does before it returns.
        if (outcome.kind === 'emptied') counter.recordManual(outcome.keptFiles);
        return outcome;
      };
      const takePending = () => counter.takePending();
      const view = await render(
        <DataAccessProvider value={readyAccess(trash)}>
          <TrashScreen
            empty={empty}
            ask={fakeAsk(...choices).ask}
            takePendingKeptFiles={takePending}
            deferKeptFilesNote={(count) => counter.deferNote(count)}
          />
        </DataAccessProvider>,
      );
      const release = () =>
        act(async () => {
          open();
          await settle();
        });
      return { trash, counter, view, release };
    }

    it('shows the number after the run, also over the empty trash, and only once', async () => {
      const { trash, counter, release } = await setUp([emptied()], 'empty');
      await pressAndSettle(EMPTY_BUTTON);
      expect(screen.queryByText(/vorerst/)).toBeNull();

      trash.setGroups([]);
      await release();

      expect(screen.getByText(NOTE_TWO)).toBeOnTheScreen();
      expect(screen.getByText(EMPTY_TITLE)).toBeOnTheScreen();
      expect(counter.read().pending).toBe(0);
      await refocus();
      expect(screen.queryByText(/vorerst/)).toBeNull();
    });

    it('shows nothing when no file stays', async () => {
      const { release } = await setUp([emptied({ keptFiles: 0 })], 'empty');
      await release();

      await pressAndSettle(EMPTY_BUTTON);

      expect(screen.queryByText(/vorerst/)).toBeNull();
    });

    it('shows it beside a group that stays blocked', async () => {
      const { blocked } = blockedByActiveWall();
      const { release } = await setUp([emptied({ blocked })], 'empty', 'close');
      await release();

      await pressAndSettle(EMPTY_BUTTON);

      expect(screen.getByText(NOTE_TWO)).toBeOnTheScreen();
      expect(screen.getByLabelText(KITCHEN_LABEL)).toBeOnTheScreen();
    });

    it.each<[string, EmptyTrashOutcome, string]>([
      ['threw', { kind: 'failed', error: new Error('synthetic run failure') }, 'reload'],
      ['stopped', emptied({ stopped: true, filesStep: 'skipped', keptFiles: 0 }), 'close'],
    ])(
      'shows no number after a run that %s, not even the last one',
      async (_name, outcome, choice) => {
        const { release } = await setUp([emptied(), outcome], 'empty', 'empty', choice);
        await release();
        await pressAndSettle(EMPTY_BUTTON);
        expect(screen.getByText(NOTE_TWO)).toBeOnTheScreen();

        await pressAndSettle(EMPTY_BUTTON);

        expect(screen.queryByText(/vorerst/)).toBeNull();
      },
    );

    it('keeps it for the next visit when the screen was closed during the run', async () => {
      const { counter, view, release } = await setUp([emptied()], 'empty');
      await pressAndSettle(EMPTY_BUTTON);
      await act(async () => {
        view.unmount();
      });

      await release();

      expect(counter.read().pending).toBe(2);
    });

    it('shows it when the user comes back from another tab', async () => {
      const { release } = await setUp([emptied()], 'empty');
      await pressAndSettle(EMPTY_BUTTON);
      await blur();

      await release();
      await refocus();

      expect(screen.getByText(NOTE_TWO)).toBeOnTheScreen();
    });

    it('keeps it for the return when the user opens the blocking item', async () => {
      const { blocked } = blockedByActiveWall();
      const { counter, release } = await setUp([emptied({ blocked })], 'empty', 'open');
      await release();

      await pressAndSettle(EMPTY_BUTTON);

      expect(router.push).toHaveBeenCalledTimes(1);
      expect(counter.read().pending).toBe(2);
      await refocus();
      expect(screen.getByText(NOTE_TWO)).toBeOnTheScreen();
    });
  });

  it('reads nothing again after a failure the user closed', async () => {
    const trash = fakeTrashList([KITCHEN]);
    const empty: NonNullable<TrashScreenProps['empty']> = () =>
      Promise.resolve({ kind: 'not-normal-mode' });
    const dialogs = fakeAsk('empty', 'close');
    await renderScreen(readyAccess(trash), { empty, ask: dialogs.ask });

    await pressAndSettle(EMPTY_BUTTON);

    expect(trash.listCalls()).toBe(2);
    expect(screen.getByRole('button', { name: EMPTY_BUTTON })).toBeEnabled();
  });
});

describe('TrashScreen "Wiederherstellen" (#191)', () => {
  const RESTORE_KITCHEN = 'Raum Küche wiederherstellen';
  const RESTORE_WALL = 'Wand Nordwand wiederherstellen';
  const PHOTO_TITLE = `Foto vom ${format.date(TAKEN_AT)}, Rohbau`;
  const NORTH_WALL: TrashGroupListItem = {
    root: { entity: 'wall', id: WALL_ID },
    deletedAt: DELETED_AT - 2_000,
    counts: { wall: 1 },
    labelPhotos: 0,
    label: { kind: 'name', name: 'Nordwand' },
  };

  /** An `AskDialog` that answers with `choices` in turn and records every dialog. */
  function recordingAsk(...choices: string[]) {
    const dialogs: Dialog<string>[] = [];
    const ask = ((dialog: Dialog<string>) => {
      dialogs.push(dialog);
      const choice = choices.shift();
      if (choice === undefined) throw new Error('test: a dialog was shown that was not expected');
      return Promise.resolve(choice);
    }) as AskDialog;
    return { ask, dialogs };
  }

  async function setUp(groups: readonly TrashGroupListItem[], ...choices: string[]) {
    const trash = fakeTrashList(groups);
    const recorded = recordingAsk(...choices);
    await renderScreen(readyAccess(trash), { ask: recorded.ask });
    return { trash, recorded };
  }

  const restoreBlocked = (
    state: 'active' | 'trashed',
    entity: SyncedEntity,
    id: string,
  ): { readonly error: DatabaseError } => ({
    error: new DatabaseError({
      code: 'restore-blocked',
      entity: 'wall',
      id: WALL_ID,
      reference: state === 'trashed' ? { entity: 'wall', column: 'room_id' } : null,
      blockedBy: { state, entity, id },
    }),
  });

  it('restores the group without a dialog, and it leaves the list', async () => {
    const { trash, recorded } = await setUp([KITCHEN, PHOTO]);

    await fireEvent.press(screen.getByRole('button', { name: RESTORE_KITCHEN }));

    expect(trash.restoreCalls).toEqual([KITCHEN.root]);
    expect(recorded.dialogs).toEqual([]);
    expect(screen.queryByText('Raum Küche')).toBeNull();
    expect(screen.getByText(PHOTO_TITLE)).toBeOnTheScreen();
  });

  it('names a cleared assignment in a calm note, in words and without IDs', async () => {
    const { trash } = await setUp([KITCHEN, PHOTO]);
    trash.queueRestore({
      restoredRows: 1,
      movedLinkRows: 0,
      clearedAssignments: [
        { entity: 'photo', id: PHOTO_ID, column: 'wall_id', trashedIn: KITCHEN.root },
      ],
    });

    await fireEvent.press(screen.getByRole('button', { name: `${PHOTO_TITLE} wiederherstellen` }));

    const note = `${PHOTO_TITLE} ist jetzt ohne Wand. Die Wand liegt im Papierkorb bei Raum Küche.`;
    expect(screen.getByText(note)).toBeOnTheScreen();
    expect(screen.queryByText(new RegExp(PHOTO_ID))).toBeNull();
    expect(screen.queryByText(/wall_id/)).toBeNull();
    expect(screen.getByText('Raum Küche')).toBeOnTheScreen();
  });

  it('shows no note after a restore that cleared nothing', async () => {
    await setUp([KITCHEN]);

    await fireEvent.press(screen.getByRole('button', { name: RESTORE_KITCHEN }));

    expect(screen.getByText(EMPTY_TITLE)).toBeOnTheScreen();
    expect(screen.queryByText(/ist jetzt ohne/)).toBeNull();
  });

  it('keeps the group whole after write-failed and restores it on "Erneut versuchen"', async () => {
    const { trash, recorded } = await setUp([KITCHEN], 'retry');
    trash.queueRestore({
      error: new DatabaseError(
        { code: 'write-failed', step: 'statement', reason: 'error', entity: 'room' },
        { cause: new Error('SQLITE_IOERR') },
      ),
    });

    await fireEvent.press(screen.getByRole('button', { name: RESTORE_KITCHEN }));

    const [failure] = recorded.dialogs;
    expect(failure?.title).toBe('Nicht wiederhergestellt');
    expect(failure?.message).toContain('Der Eintrag liegt unverändert im Papierkorb.');
    expect(failure?.message).not.toContain('SQLITE_IOERR');
    expect(failure?.buttons.map((button) => button.label)).toEqual([
      'Schließen',
      'Erneut versuchen',
    ]);
    expect(trash.restoreCalls).toEqual([KITCHEN.root, KITCHEN.root]);
    expect(screen.getByText(EMPTY_TITLE)).toBeOnTheScreen();
  });

  it('leaves the group in the list after write-failed the user closed', async () => {
    const { trash } = await setUp([KITCHEN], 'close');
    trash.queueRestore({
      error: new DatabaseError({
        code: 'write-failed',
        step: 'statement',
        reason: 'error',
        entity: 'room',
      }),
    });

    await fireEvent.press(screen.getByRole('button', { name: RESTORE_KITCHEN }));

    expect(screen.getByLabelText(KITCHEN_LABEL)).toBeOnTheScreen();
    expect(trash.restoreCalls).toHaveLength(1);
  });

  it('explains a group no longer in the trash and reads the trash again', async () => {
    const { trash, recorded } = await setUp([KITCHEN, PHOTO], 'reload');
    // Restored elsewhere meanwhile: the list on the screen is out of date.
    trash.setGroups([PHOTO]);

    await fireEvent.press(screen.getByRole('button', { name: RESTORE_KITCHEN }));

    expect(recorded.dialogs.map((dialog) => dialog.message)).toEqual([
      'Der Eintrag liegt nicht mehr so im Papierkorb, wie er angezeigt wurde. Er wurde inzwischen wiederhergestellt oder endgültig gelöscht. Neu laden, um den aktuellen Stand zu sehen.',
    ]);
    expect(screen.queryByText('Raum Küche')).toBeNull();
    expect(screen.getByText(PHOTO_TITLE)).toBeOnTheScreen();
  });

  it('asks for a restart after rollback-failed, without a retry', async () => {
    const { trash, recorded } = await setUp([KITCHEN], 'close');
    trash.queueRestore({ error: new DatabaseError({ code: 'rollback-failed' }) });

    await fireEvent.press(screen.getByRole('button', { name: RESTORE_KITCHEN }));

    expect(recorded.dialogs[0]?.title).toBe('Bitte Heimro neu starten');
    expect(recorded.dialogs[0]?.buttons.map((button) => button.choice)).toEqual(['close']);
    expect(trash.restoreCalls).toHaveLength(1);
  });

  it('names a trashed blocking group, changes nothing on close', async () => {
    const { trash, recorded } = await setUp([KITCHEN, NORTH_WALL], 'close');
    trash.queueRestore(restoreBlocked('trashed', 'room', KITCHEN_ID));

    await fireEvent.press(screen.getByRole('button', { name: RESTORE_WALL }));

    expect(recorded.dialogs[0]?.title).toBe('Nicht wiederhergestellt');
    expect(recorded.dialogs[0]?.message).toBe(
      'Wand Nordwand hängt an Raum Küche, und Raum Küche liegt selbst im Papierkorb. Erst wenn Raum Küche wiederhergestellt ist, kann der Eintrag zurück. Es wurde nichts verändert.',
    );
    expect(trash.restoreCalls).toEqual([NORTH_WALL.root]);
    expect(screen.getByText('Raum Küche')).toBeOnTheScreen();
    expect(screen.getByText('Wand Nordwand')).toBeOnTheScreen();
  });

  it('restores the blocking group first after its own confirmation, then the group', async () => {
    const { trash, recorded } = await setUp([KITCHEN, NORTH_WALL], 'restore-first', 'restore');
    trash.queueRestore(restoreBlocked('trashed', 'room', KITCHEN_ID));

    await fireEvent.press(screen.getByRole('button', { name: RESTORE_WALL }));

    expect(recorded.dialogs.map((dialog) => dialog.title)).toEqual([
      'Nicht wiederhergestellt',
      'Raum Küche wiederherstellen?',
    ]);
    expect(recorded.dialogs[0]?.buttons.map((button) => button.label)).toEqual([
      'Schließen',
      'Zuerst Raum Küche wiederherstellen',
    ]);
    expect(trash.restoreCalls).toEqual([NORTH_WALL.root, KITCHEN.root, NORTH_WALL.root]);
    expect(screen.getByText(EMPTY_TITLE)).toBeOnTheScreen();
  });

  it('restores nothing when the user cancels the confirmation of the blocking group', async () => {
    const { trash } = await setUp([KITCHEN, NORTH_WALL], 'restore-first', 'cancel');
    trash.queueRestore(restoreBlocked('trashed', 'room', KITCHEN_ID));

    await fireEvent.press(screen.getByRole('button', { name: RESTORE_WALL }));

    expect(trash.restoreCalls).toEqual([NORTH_WALL.root]);
    expect(screen.getByText('Raum Küche')).toBeOnTheScreen();
    expect(screen.getByText('Wand Nordwand')).toBeOnTheScreen();
  });

  it('names an active blocking item and opens it where it has a screen', async () => {
    const { trash, recorded } = await setUp([NORTH_WALL], 'open');
    trash.queueRestore(restoreBlocked('active', 'room', KITCHEN_ID));

    await fireEvent.press(screen.getByRole('button', { name: RESTORE_WALL }));

    expect(recorded.dialogs[0]?.message).toBe(
      'Wand Nordwand kann nicht zurück, weil an derselben Stelle schon ein Eintrag aktiv ist: ein Raum. Es kann nur einen davon geben. Es wurde nichts verändert.',
    );
    expect(router.push).toHaveBeenCalledWith(
      { pathname: '/room/[roomId]', params: { roomId: KITCHEN_ID } },
      { withAnchor: true },
    );
    expect(screen.getByText('Wand Nordwand')).toBeOnTheScreen();
  });

  it('opens nothing from a dialog of the data before they were replaced (#355)', async () => {
    const trash = fakeTrashList([NORTH_WALL]);
    trash.queueRestore(restoreBlocked('active', 'room', KITCHEN_ID));
    const dialogs = openAsk();
    const { newTrash, replaceData } = await renderReplaceable(trash, { ask: dialogs.ask });
    await fireEvent.press(screen.getByRole('button', { name: RESTORE_WALL }));
    expect(dialogs.titles).toHaveLength(1);

    await replaceData();
    await dialogs.answer('open');

    expect(router.push).not.toHaveBeenCalled();
    expect(screen.getByLabelText(KITCHEN_LABEL)).toBeOnTheScreen();
    expect(newTrash.listCalls()).toBe(1);
  });

  it('starts no second restore while a dialog is open', async () => {
    const trash = fakeTrashList([KITCHEN]);
    trash.queueRestore({
      error: new DatabaseError({
        code: 'write-failed',
        step: 'statement',
        reason: 'error',
        entity: 'room',
      }),
    });
    let answer: (choice: string) => void = () => undefined;
    const ask = ((_dialog: Dialog<string>) =>
      new Promise<string>((resolve) => {
        answer = resolve;
      })) as AskDialog;
    await renderScreen(readyAccess(trash), { ask });

    await fireEvent.press(screen.getByRole('button', { name: RESTORE_KITCHEN }));
    await fireEvent.press(screen.getByRole('button', { name: RESTORE_KITCHEN }));
    expect(trash.restoreCalls).toHaveLength(1);

    await act(async () => {
      answer('close');
      await Promise.resolve();
    });
    await fireEvent.press(screen.getByRole('button', { name: RESTORE_KITCHEN }));
    expect(trash.restoreCalls).toHaveLength(2);
  });
});
