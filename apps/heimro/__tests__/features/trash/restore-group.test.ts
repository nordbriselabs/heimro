// The flow of "Wiederherstellen" (#191) over fakes: the cleared-assignments note, the blocked
// dialogs and the error wording. The screen's side is tested in trash-screen.test.tsx.
import { describe, expect, it } from '@jest/globals';
import {
  DatabaseError,
  type RestoreOutcome,
  type SyncedEntity,
  type TrashGroupListItem,
  type TrashGroupRoot,
} from '@nordbrise/home-core';

import {
  clearedAssignmentsNote,
  confirmAndRestore,
  restoreBlockedOf,
  type RestoreGroupRequest,
} from '../../../features/trash/restore-group';
import { i18n } from '../../../i18n';
import type { AskDialog, Dialog } from '../../../services/dialog';
import { WritesBlockedError } from '../../../services/data-access/guarded-repositories';

const t = i18n.t.bind(i18n);

const ROOM_ID = '01900000-0000-7000-8000-000000000011';
const WALL_ID = '01900000-0000-7000-8000-000000000012';
const PHOTO_A = '01900000-0000-7000-8000-000000000013';
const PHOTO_B = '01900000-0000-7000-8000-000000000014';
const DEVICE_ID = '01900000-0000-7000-8000-000000000015';
const CONTACT_ID = '01900000-0000-7000-8000-000000000016';

const ROOM: TrashGroupListItem = {
  root: { entity: 'room', id: ROOM_ID },
  deletedAt: 1_000,
  counts: { room: 1 },
  labelPhotos: 0,
  label: { kind: 'name', name: 'Küche' },
};
const WALL: TrashGroupListItem = {
  root: { entity: 'wall', id: WALL_ID },
  deletedAt: 2_000,
  counts: { wall: 1, photo: 2 },
  labelPhotos: 0,
  label: { kind: 'name', name: 'Nordwand' },
};

const NOTHING_CLEARED: RestoreOutcome = {
  restoredRows: 1,
  movedLinkRows: 0,
  clearedAssignments: [],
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

/** A request over answers per call of `restore`: an outcome, or an error to throw. */
function request(
  root: TrashGroupRoot,
  answers: (RestoreOutcome | { readonly error: unknown })[],
  groups: () => readonly TrashGroupListItem[] = () => [ROOM, WALL],
) {
  const calls: TrashGroupRoot[] = [];
  const value: RestoreGroupRequest = {
    root,
    restore: (called) => {
      calls.push(called);
      const answer = answers.shift() ?? NOTHING_CLEARED;
      if ('error' in answer) throw answer.error;
      return answer;
    },
    listGroups: groups,
  };
  return { value, calls };
}

const blocked = (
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

describe('clearedAssignmentsNote', () => {
  it('is null when nothing was cleared', () => {
    expect(clearedAssignmentsNote(WALL.root, 'Wand Nordwand', [], [ROOM], t)).toBeNull();
  });

  it('counts the rows of one table that lost the same kind of assignment', () => {
    const note = clearedAssignmentsNote(
      WALL.root,
      'Wand Nordwand',
      [
        { entity: 'photo', id: PHOTO_A, column: 'room_id', trashedIn: ROOM.root },
        { entity: 'photo', id: PHOTO_B, column: 'room_id', trashedIn: ROOM.root },
      ],
      [ROOM],
      t,
    );
    expect(note).toBe('2 Fotos sind jetzt ohne Raum. Der Raum liegt im Papierkorb bei Raum Küche.');
  });

  it('names a target outside the list without a name, and other kinds of assignment', () => {
    const note = clearedAssignmentsNote(
      WALL.root,
      null,
      [
        { entity: 'device', id: DEVICE_ID, column: 'property_id', trashedIn: ROOM.root },
        { entity: 'contact', id: CONTACT_ID, column: 'other_id', trashedIn: ROOM.root },
        { entity: 'setting', id: CONTACT_ID, column: 'wall_id', trashedIn: WALL.root },
      ],
      [],
      t,
    );
    expect(note).toBe(
      [
        '1 Gerät ist jetzt ohne Zuhause. Das Zuhause liegt im Papierkorb.',
        '1 Kontakt ist jetzt ohne Zuordnung. Die Zuordnung liegt im Papierkorb.',
        '1 Eintrag ist jetzt ohne Wand. Die Wand liegt im Papierkorb.',
      ].join(' '),
    );
  });

  it('names the restored root by its title when it lost its assignment itself', () => {
    const root = { entity: 'photo', id: PHOTO_A } as const;
    const note = clearedAssignmentsNote(
      root,
      'Foto vom 12.03.2026, Rohbau',
      [{ entity: 'photo', id: PHOTO_A, column: 'wall_id', trashedIn: WALL.root }],
      [WALL],
      t,
    );
    expect(note).toBe(
      'Foto vom 12.03.2026, Rohbau ist jetzt ohne Wand. Die Wand liegt im Papierkorb bei Wand Nordwand.',
    );
  });
});

describe('clearedAssignmentsNote for contacts (#481)', () => {
  const contact = (id: string) =>
    ({ entity: 'contact', id, column: 'property_id', trashedIn: ROOM.root }) as const;

  it.each([
    [[contact(CONTACT_ID)], '1 Kontakt gehört jetzt zu keinem Zuhause mehr und gilt für alle.'],
    [
      [contact(CONTACT_ID), contact(DEVICE_ID)],
      '2 Kontakte gehören jetzt zu keinem Zuhause mehr und gelten für alle.',
    ],
  ])('says that they are there for every home now', (cleared, text) => {
    expect(clearedAssignmentsNote(WALL.root, null, cleared, [], t)).toBe(
      `${text} Das Zuhause liegt im Papierkorb.`,
    );
  });
});

describe('restoreBlockedOf', () => {
  it('returns the detail of restore-blocked only', () => {
    expect(restoreBlockedOf(blocked('active', 'room', ROOM_ID).error)?.blockedBy.id).toBe(ROOM_ID);
    expect(
      restoreBlockedOf(
        new DatabaseError({ code: 'entity-not-found', entity: 'room', id: ROOM_ID }),
      ),
    ).toBeNull();
    expect(restoreBlockedOf(new Error('synthetic'))).toBeNull();
  });
});

describe('confirmAndRestore', () => {
  it('restores without a dialog and reloads', async () => {
    const { value, calls } = request(ROOM.root, []);
    const { ask, dialogs } = recordingAsk();

    const outcome = await confirmAndRestore(value, { ask, t });

    expect(outcome).toEqual({ restored: true, reload: true, open: null, note: null });
    expect(calls).toEqual([ROOM.root]);
    expect(dialogs).toEqual([]);
  });

  it('names the items by kind when the trash list cannot be read', async () => {
    const { value } = request(WALL.root, [blocked('trashed', 'room', ROOM_ID)], () => {
      throw new DatabaseError({ code: 'read-failed', entity: 'room' });
    });
    const { ask, dialogs } = recordingAsk('close');

    const outcome = await confirmAndRestore(value, { ask, t });

    expect(dialogs[0]?.message).toBe(
      'Dieser Eintrag hängt an einem Eintrag, der selbst im Papierkorb liegt: ein Raum. Solange das so ist, kann der Eintrag nicht zurück. Es wurde nichts verändert.',
    );
    expect(dialogs[0]?.buttons.map((button) => button.choice)).toEqual(['close']);
    expect(outcome).toEqual({ restored: false, reload: false, open: null, note: null });
  });

  it('offers no "Öffnen" for an active blocking item without a screen', async () => {
    const { value } = request(WALL.root, [blocked('active', 'calibration', PHOTO_A)]);
    const { ask, dialogs } = recordingAsk('close');

    const outcome = await confirmAndRestore(value, { ask, t });

    expect(dialogs[0]?.message).toContain('eine Kalibrierung');
    expect(dialogs[0]?.buttons.map((button) => button.choice)).toEqual(['close']);
    expect(outcome.open).toBeNull();
  });

  it('returns the active blocking item the user opens', async () => {
    const { value } = request(WALL.root, [blocked('active', 'room', ROOM_ID)]);
    const { ask } = recordingAsk('open');

    const outcome = await confirmAndRestore(value, { ask, t });

    expect(outcome).toEqual({
      restored: false,
      reload: false,
      open: { state: 'active', entity: 'room', id: ROOM_ID },
      note: null,
    });
  });

  it('keeps the note of a blocking group restored first and reloads if the group then fails', async () => {
    const roomNote: RestoreOutcome = {
      restoredRows: 1,
      movedLinkRows: 0,
      clearedAssignments: [
        { entity: 'photo', id: PHOTO_A, column: 'wall_id', trashedIn: WALL.root },
      ],
    };
    const { value, calls } = request(WALL.root, [
      blocked('trashed', 'room', ROOM_ID),
      roomNote,
      { error: new WritesBlockedError() },
    ]);
    const { ask, dialogs } = recordingAsk('restore-first', 'restore', 'close');

    const outcome = await confirmAndRestore(value, { ask, t });

    expect(calls).toEqual([WALL.root, ROOM.root, WALL.root]);
    expect(dialogs[1]?.message).toBe(
      'Raum Küche kommt zuerst aus dem Papierkorb zurück. Danach versucht Heimro erneut, den Eintrag wiederherzustellen.',
    );
    expect(dialogs[2]?.message).toContain('Der Eintrag liegt unverändert im Papierkorb.');
    expect(outcome).toEqual({
      restored: false,
      reload: true,
      open: null,
      note: '1 Foto ist jetzt ohne Wand. Die Wand liegt im Papierkorb bei Wand Nordwand.',
    });
  });

  it('ends without restoring the group when the blocking group could not be restored', async () => {
    const { value, calls } = request(WALL.root, [
      blocked('trashed', 'room', ROOM_ID),
      { error: new DatabaseError({ code: 'entity-not-found', entity: 'room', id: ROOM_ID }) },
    ]);
    const { ask } = recordingAsk('restore-first', 'restore', 'reload');

    const outcome = await confirmAndRestore(value, { ask, t });

    expect(calls).toEqual([WALL.root, ROOM.root]);
    expect(outcome).toEqual({ restored: false, reload: true, open: null, note: null });
  });

  it('says the restore may have landed after a failed COMMIT and reloads', async () => {
    const { value } = request(ROOM.root, [
      {
        error: new DatabaseError({
          code: 'write-failed',
          step: 'commit',
          reason: 'error',
          entity: 'room',
        }),
      },
    ]);
    const { ask, dialogs } = recordingAsk('reload');

    const outcome = await confirmAndRestore(value, { ask, t });

    expect(dialogs[0]?.title).toBe('Wiederherstellen nicht bestätigt');
    expect(dialogs[0]?.dismissChoice).toBe('reload');
    expect(outcome).toEqual({ restored: false, reload: true, open: null, note: null });
  });

  it('shows only "Schließen" for a full storage, never the error text', async () => {
    const { value } = request(ROOM.root, [
      {
        error: new DatabaseError(
          { code: 'write-failed', step: 'statement', reason: 'storage-full', entity: 'room' },
          { cause: new Error('SQLITE_FULL') },
        ),
      },
    ]);
    const { ask, dialogs } = recordingAsk('close');

    await confirmAndRestore(value, { ask, t });

    expect(dialogs[0]?.buttons.map((button) => button.choice)).toEqual(['close']);
    expect(dialogs[0]?.message).not.toContain('SQLITE_FULL');
  });
});
