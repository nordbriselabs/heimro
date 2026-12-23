// "Papierkorb leeren" (#166), over a fake dialog and fake calls: what the confirmation says, that
// cancelling writes nothing, the progress, what a failure says, and that only the groups still
// blocked at the end get the dialog of ADR-0026 §2, which never offers to delete the blocker.
import { describe, expect, it } from '@jest/globals';
import {
  DatabaseError,
  type BlockedTrashGroup,
  type FailedTrashGroup,
  type TrashGroupListItem,
  type TrashGroupSummary,
} from '@nordbrise/home-core';

import {
  confirmAndEmptyTrash,
  emptyTrashProgressText,
  trashTotals,
  type EmptyTrashProgressView,
  type EmptyTrashRequest,
} from '../../../features/trash/empty-trash';
import { i18n } from '../../../i18n';
import type { AskDialog, Dialog } from '../../../services/dialog';
import type { EmptyTrashOutcome } from '../../../services/trash/empty-trash';

const t = i18n.t.bind(i18n);

const id = (suffix: string): string => `019a0000-0000-7000-8000-${suffix.padStart(12, '0')}`;
const DELETED_AT = Date.UTC(2026, 11, 15, 9, 0, 0);

const ROOM: TrashGroupListItem = {
  root: { entity: 'room', id: id('1') },
  deletedAt: DELETED_AT,
  counts: { room: 1, wall: 2, photo: 3, document: 1 },
  label: { kind: 'name', name: 'Küche' },
};
const PHOTO: TrashGroupListItem = {
  root: { entity: 'photo', id: id('2') },
  deletedAt: DELETED_AT,
  counts: { photo: 1 },
  label: { kind: 'photo', stage: 'shell', takenAt: null },
};

/** An `AskDialog` that answers with `choices` in turn and records every dialog it was shown. */
function fakeAsk(...choices: string[]) {
  const shown: Dialog<string>[] = [];
  const ask = ((dialog: Dialog<string>) => {
    shown.push(dialog);
    const choice = choices.shift();
    if (choice === undefined)
      throw new Error('test: the dialog was shown more often than answered');
    return Promise.resolve(choice);
  }) as AskDialog;
  return { ask, shown };
}

const emptied = (
  overrides: Partial<Extract<EmptyTrashOutcome, { kind: 'emptied' }>> = {},
): EmptyTrashOutcome => ({
  kind: 'emptied',
  purgedGroups: 2,
  blocked: [],
  failed: [],
  stopped: false,
  filesStep: 'done',
  keptFiles: 0,
  ...overrides,
});

const blockedGroup = (
  group: TrashGroupListItem,
  state: 'active' | 'trashed',
  blockerId = id('9'),
): BlockedTrashGroup => ({
  group: { ...group.root, deletedAt: group.deletedAt },
  error: new DatabaseError({
    code: 'purge-blocked',
    entity: group.root.entity,
    id: group.root.id,
    reference: { entity: 'wall', column: 'room_id' },
    blockedBy: { state, entity: 'wall', id: blockerId },
  }),
});

/** Fake calls: the listed groups, queued outcomes and progress the run reports. */
function fakeCalls(groups: readonly TrashGroupListItem[] = [ROOM, PHOTO]) {
  const calls: string[] = [];
  const outcomes: EmptyTrashOutcome[] = [];
  const listFailures: unknown[] = [];
  const reports: EmptyTrashProgressView[] = [];
  /** The groups each run was told the user confirmed. */
  const confirmed: (readonly TrashGroupListItem[])[] = [];
  const blockerSummary: TrashGroupSummary = {
    root: { entity: 'wall', id: id('9') },
    deletedAt: Date.UTC(2026, 11, 1),
    counts: { wall: 1 },
  };
  const request: EmptyTrashRequest = {
    listGroups: () => {
      calls.push('list');
      if (listFailures.length > 0) throw listFailures.shift();
      return groups;
    },
    describeGroup: () => {
      calls.push('describe');
      return blockerSummary;
    },
    empty: async (confirmedGroups, onProgress) => {
      calls.push('empty');
      confirmed.push(confirmedGroups);
      for (const report of reports) await onProgress(report);
      return outcomes.shift() ?? emptied();
    },
  };
  return { calls, outcomes, listFailures, reports, request, confirmed };
}

function deps(ask: AskDialog, seen: EmptyTrashProgressView[] = []) {
  return {
    ask,
    t,
    onProgress: (progress: EmptyTrashProgressView) => {
      seen.push(progress);
    },
  };
}

describe('trashTotals and emptyTrashProgressText', () => {
  it('adds up the photos and documents of every group, roots included', () => {
    expect(trashTotals([ROOM, PHOTO])).toEqual({ photos: 4, documents: 1 });
    expect(trashTotals([])).toEqual({ photos: 0, documents: 0 });
  });

  it('names the pass, the groups tried and the groups deleted', () => {
    expect(
      emptyTrashProgressText({ pass: 2, triedInPass: 1, groupsInPass: 3, purgedGroups: 4 }, t),
    ).toBe(
      'Papierkorb wird geleert. Durchgang 2: 1 von 3 Einträgen geprüft, 4 endgültig gelöscht.',
    );
  });
});

describe('confirmAndEmptyTrash', () => {
  it('names every photo and document of the trash and that backups still hold them', async () => {
    const fake = fakeCalls();
    const { ask, shown } = fakeAsk('empty');

    await expect(confirmAndEmptyTrash(fake.request, deps(ask))).resolves.toEqual({
      kind: 'done',
      open: null,
      keptFiles: 0,
    });

    expect(shown[0]).toMatchObject({
      title: 'Papierkorb leeren?',
      message:
        'Alles im Papierkorb wird mit 4 Fotos und 1 Dokument endgültig gelöscht. Das lässt sich nicht rückgängig machen. Backups, die vorher erstellt wurden, enthalten es noch.',
      dismissChoice: 'cancel',
    });
    expect(shown[0]?.buttons.map((button) => button.style)).toEqual(['cancel', 'destructive']);
    expect(shown).toHaveLength(1);
    expect(fake.calls).toEqual(['list', 'empty']);
  });

  it('empties only the groups the confirmation counted, as read for it', async () => {
    const fake = fakeCalls([ROOM, PHOTO]);
    const { ask } = fakeAsk('empty');

    await confirmAndEmptyTrash(fake.request, deps(ask));

    // A group trashed while the run waits for the data lock is not among them (ADR-0026 §2).
    expect(fake.confirmed).toEqual([[ROOM, PHOTO]]);
  });

  it('names no photos and no documents as zero', async () => {
    const setting: TrashGroupListItem = {
      root: { entity: 'wall', id: id('3') },
      deletedAt: DELETED_AT,
      counts: { wall: 1 },
      label: { kind: 'name', name: null },
    };
    const { ask, shown } = fakeAsk('cancel');

    await confirmAndEmptyTrash(fakeCalls([setting]).request, deps(ask));

    expect(shown[0]?.message).toContain('mit 0 Fotos und 0 Dokumenten endgültig gelöscht');
  });

  it('writes nothing when the user cancels', async () => {
    const fake = fakeCalls();
    const { ask } = fakeAsk('cancel');

    await expect(confirmAndEmptyTrash(fake.request, deps(ask))).resolves.toEqual({
      kind: 'cancelled',
    });
    expect(fake.calls).toEqual(['list']);
  });

  it('asks nothing and writes nothing for an empty trash', async () => {
    const fake = fakeCalls([]);
    const { ask, shown } = fakeAsk();

    await expect(confirmAndEmptyTrash(fake.request, deps(ask))).resolves.toEqual({
      kind: 'cancelled',
    });
    expect(shown).toEqual([]);
    expect(fake.calls).toEqual(['list']);
  });

  it('passes every progress report on', async () => {
    const fake = fakeCalls();
    fake.reports.push(
      { pass: 1, triedInPass: 1, groupsInPass: 2, purgedGroups: 1 },
      { pass: 1, triedInPass: 2, groupsInPass: 2, purgedGroups: 2 },
    );
    const seen: EmptyTrashProgressView[] = [];
    const { ask } = fakeAsk('empty');

    await confirmAndEmptyTrash(fake.request, deps(ask, seen));

    expect(seen).toEqual(fake.reports);
  });

  it('explains a failed read and starts over on "Erneut versuchen"', async () => {
    const fake = fakeCalls();
    fake.listFailures.push(new Error('synthetic read failure'));
    const { ask, shown } = fakeAsk('retry', 'empty');

    await expect(confirmAndEmptyTrash(fake.request, deps(ask))).resolves.toMatchObject({
      kind: 'done',
    });
    expect(shown[0]).toMatchObject({
      title: 'Papierkorb nicht vollständig geleert',
      message:
        'Heimro konnte den Papierkorb nicht lesen. Es wurde nichts gelöscht. Erneut versuchen.',
    });
    expect(fake.calls).toEqual(['list', 'list', 'empty']);
  });

  it('ends after a failed read the user closes', async () => {
    const fake = fakeCalls();
    fake.listFailures.push(new Error('synthetic read failure'));
    const { ask } = fakeAsk('close');

    await expect(confirmAndEmptyTrash(fake.request, deps(ask))).resolves.toEqual({
      kind: 'failed',
      reload: false,
    });
  });

  it.each([
    ['not-normal-mode', 'Heimro kann die Daten gerade nicht ändern.'],
    ['restore-marker', 'Eine Wiederherstellung aus einem Backup ist noch nicht abgeschlossen.'],
  ] as const)('explains %s with "Schließen" only', async (kind, start) => {
    const fake = fakeCalls();
    fake.outcomes.push({ kind });
    const { ask, shown } = fakeAsk('empty', 'close');

    await expect(confirmAndEmptyTrash(fake.request, deps(ask))).resolves.toEqual({
      kind: 'failed',
      reload: false,
    });
    expect(shown[1]?.message.startsWith(start)).toBe(true);
    expect(shown[1]?.message).toContain('Der Papierkorb ist unverändert.');
    expect(shown[1]?.buttons.map((button) => button.choice)).toEqual(['close']);
  });

  it('explains replaced data without a retry, and that nothing was deleted (#354)', async () => {
    const fake = fakeCalls();
    fake.outcomes.push({ kind: 'data-replaced' });
    const { ask, shown } = fakeAsk('empty', 'close');

    await expect(confirmAndEmptyTrash(fake.request, deps(ask))).resolves.toEqual({
      kind: 'failed',
      reload: false,
    });
    expect(shown[1]).toEqual({
      title: 'Papierkorb nicht geleert',
      message:
        'Heimro hat die Daten inzwischen neu geladen, zum Beispiel aus einem Backup. Es wurde nichts gelöscht. Den Papierkorb neu öffnen und nachsehen, was jetzt darin liegt.',
      buttons: [{ choice: 'close', label: 'Schließen', style: 'cancel' }],
      dismissChoice: 'close',
    });
    expect(fake.calls).toEqual(['list', 'empty']);
  });

  it('offers "Erneut versuchen" after a failed check, with a fresh confirmation', async () => {
    const fake = fakeCalls();
    fake.outcomes.push({ kind: 'check-failed' });
    const { ask, shown } = fakeAsk('empty', 'retry', 'empty');

    await expect(confirmAndEmptyTrash(fake.request, deps(ask))).resolves.toMatchObject({
      kind: 'done',
    });
    expect(shown.map((dialog) => dialog.title)).toEqual([
      'Papierkorb leeren?',
      'Papierkorb nicht vollständig geleert',
      'Papierkorb leeren?',
    ]);
    expect(fake.calls).toEqual(['list', 'empty', 'list', 'empty']);
  });

  it('ends after a failed check the user closes', async () => {
    const fake = fakeCalls();
    fake.outcomes.push({ kind: 'check-failed' });
    const { ask } = fakeAsk('empty', 'close');

    await expect(confirmAndEmptyTrash(fake.request, deps(ask))).resolves.toEqual({
      kind: 'failed',
      reload: false,
    });
  });

  it('says that deleted groups stay deleted after a run that threw, and reloads', async () => {
    const fake = fakeCalls();
    fake.outcomes.push({ kind: 'failed', error: new Error('synthetic run failure') });
    const { ask, shown } = fakeAsk('empty', 'reload');

    await expect(confirmAndEmptyTrash(fake.request, deps(ask))).resolves.toEqual({
      kind: 'failed',
      reload: true,
    });
    expect(shown[1]?.message).toBe(
      'Beim Leeren des Papierkorbs ist ein Fehler aufgetreten. Was endgültig gelöscht ist, bleibt gelöscht, alles andere liegt unverändert im Papierkorb. Neu laden und erneut versuchen.',
    );
    expect(shown[1]?.buttons.map((button) => button.choice)).toEqual(['reload']);
  });

  it('names how many groups failed, then reads the trash again', async () => {
    const fake = fakeCalls();
    const failed: FailedTrashGroup[] = [ROOM, PHOTO].map((group) => ({
      group: { ...group.root, deletedAt: group.deletedAt },
      error: new DatabaseError({
        code: 'write-failed',
        step: 'statement',
        reason: 'error',
        entity: group.root.entity,
      }),
    }));
    fake.outcomes.push(emptied({ purgedGroups: 0, failed }));
    const { ask, shown } = fakeAsk('empty', 'reload');

    await expect(confirmAndEmptyTrash(fake.request, deps(ask))).resolves.toEqual({
      kind: 'done',
      open: null,
      keptFiles: 0,
    });
    expect(
      shown[1]?.message.startsWith(
        '2 Einträge ließen sich nicht endgültig löschen oder haben sich seit der Bestätigung geändert.',
      ),
    ).toBe(true);
    // After a failed commit a group may or may not be gone: the text claims nothing about it.
    expect(shown[1]?.message).not.toContain('halb gelöscht');
    expect(shown[1]?.message).toContain('Neu laden, um zu sehen, was noch im Papierkorb liegt');
  });

  it('names one failed group in the singular', async () => {
    const fake = fakeCalls();
    fake.outcomes.push(
      emptied({
        failed: [
          {
            group: { ...PHOTO.root, deletedAt: DELETED_AT },
            error: new DatabaseError({ code: 'rollback-failed' }),
          },
        ],
        stopped: false,
      }),
    );
    const { ask, shown } = fakeAsk('empty', 'reload');

    await confirmAndEmptyTrash(fake.request, deps(ask));

    expect(
      shown[1]?.message.startsWith(
        '1 Eintrag ließ sich nicht endgültig löschen oder hat sich seit der Bestätigung geändert.',
      ),
    ).toBe(true);
  });

  it('asks for a restart after a stopped run', async () => {
    const fake = fakeCalls();
    fake.outcomes.push(
      emptied({
        stopped: true,
        failed: [
          {
            group: { ...PHOTO.root, deletedAt: DELETED_AT },
            error: new DatabaseError({ code: 'rollback-failed' }),
          },
        ],
      }),
    );
    const { ask, shown } = fakeAsk('empty', 'close');

    await expect(confirmAndEmptyTrash(fake.request, deps(ask))).resolves.toEqual({
      kind: 'done',
      open: null,
      keptFiles: 0,
    });
    expect(shown[1]?.message).toContain('Bis zum Neustart ändert Heimro keine Daten.');
    // The last group's state is not certain after `rollback-failed`.
    expect(shown[1]?.message).not.toContain('alles andere liegt noch im Papierkorb');
    expect(shown).toHaveLength(2);
  });

  it('shows each group still blocked with the dialog of ADR-0026 §2, named by its title', async () => {
    const fake = fakeCalls();
    fake.outcomes.push(
      emptied({ blocked: [blockedGroup(ROOM, 'trashed'), blockedGroup(PHOTO, 'active')] }),
    );
    const { ask, shown } = fakeAsk('empty', 'close', 'close');

    await expect(confirmAndEmptyTrash(fake.request, deps(ask))).resolves.toEqual({
      kind: 'done',
      open: null,
      keptFiles: 0,
    });
    expect(shown.map((dialog) => dialog.title)).toEqual([
      'Papierkorb leeren?',
      'Raum Küche bleibt im Papierkorb',
      'Foto, Rohbau bleibt im Papierkorb',
    ]);
    expect(shown[1]?.message).toContain('Ein anderer Eintrag im Papierkorb hängt noch an diesem');
    expect(shown[2]?.message).toContain('der nicht im Papierkorb liegt');
    // Never an offer to delete the blocking item for good.
    for (const dialog of shown.slice(1)) {
      expect(dialog.buttons.map((button) => button.choice)).toEqual(['close', 'open']);
      expect(dialog.buttons.map((button) => button.style)).not.toContain('destructive');
    }
  });

  it('stops at the blocked dialog whose item the user opens', async () => {
    const fake = fakeCalls();
    fake.outcomes.push(
      emptied({ blocked: [blockedGroup(ROOM, 'trashed'), blockedGroup(PHOTO, 'active')] }),
    );
    const { ask, shown } = fakeAsk('empty', 'open');

    await expect(confirmAndEmptyTrash(fake.request, deps(ask))).resolves.toEqual({
      kind: 'done',
      open: { state: 'trashed', entity: 'wall', id: id('9') },
      keptFiles: 0,
    });
    expect(shown).toHaveLength(2);
  });

  it.each([['close'], ['open']])(
    'hands on the files that stay, whatever failed or is blocked (%s)',
    async (answer) => {
      const fake = fakeCalls();
      fake.outcomes.push(
        emptied({
          keptFiles: 3,
          blocked: [blockedGroup(ROOM, 'active')],
          failed: [
            {
              group: { ...PHOTO.root, deletedAt: DELETED_AT },
              error: new DatabaseError({ code: 'entity-not-found', entity: 'photo', id: id('2') }),
            },
          ],
        }),
      );
      const { ask, shown } = fakeAsk('empty', 'reload', answer);

      await expect(confirmAndEmptyTrash(fake.request, deps(ask))).resolves.toMatchObject({
        kind: 'done',
        keptFiles: 3,
      });
      expect(shown).toHaveLength(3);
    },
  );

  it('names a blocked group the list no longer has by its kind', async () => {
    const fake = fakeCalls([PHOTO]);
    fake.outcomes.push(emptied({ blocked: [blockedGroup(ROOM, 'active')] }));
    const { ask, shown } = fakeAsk('empty', 'close');

    await confirmAndEmptyTrash(fake.request, deps(ask));

    expect(shown[1]?.title).toBe('Raum bleibt im Papierkorb');
  });

  it('skips a blocked entry without a purge-blocked error', async () => {
    const fake = fakeCalls();
    fake.outcomes.push(
      emptied({
        blocked: [
          {
            group: { ...ROOM.root, deletedAt: DELETED_AT },
            error: new DatabaseError({ code: 'rollback-failed' }),
          },
        ],
      }),
    );
    const { ask, shown } = fakeAsk('empty');

    await confirmAndEmptyTrash(fake.request, deps(ask));

    expect(shown).toHaveLength(1);
  });
});
