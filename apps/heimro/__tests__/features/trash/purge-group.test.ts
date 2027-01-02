// "Endgültig löschen" of one trash group (#165), over a fake dialog and fake calls: the
// "frühestens" text, what the confirmation says, that cancelling writes nothing, the dialog of
// ADR-0026 §2 for a blocked group, and what a failure says while the group stays in the trash.
import { describe, expect, it } from '@jest/globals';
import {
  DatabaseError,
  TRASH_RETENTION_MS,
  type CascadeCounts,
  type SyncedEntity,
  type TrashGroupRoot,
  type TrashGroupSummary,
} from '@nordbrise/home-core';

import {
  confirmAndPurge,
  earliestPurgeAt,
  earliestPurgeText,
  type PurgeGroupRequest,
} from '../../../features/trash/purge-group';
import { format } from '../../../i18n/format';
import { i18n } from '../../../i18n';
import { RestartRequiredError } from '../../../services/data-access/guarded-repositories';
import type { AskDialog, Dialog } from '../../../services/dialog';
import type { ManualPurgeOutcome } from '../../../services/trash/manual-purge';

const t = i18n.t.bind(i18n);

const ROOT: TrashGroupRoot = { entity: 'room', id: '019a0000-0000-7000-8000-000000000001' };
const BLOCKER_ID = '019a0000-0000-7000-8000-000000000002';
const DELETED_AT = Date.UTC(2026, 11, 15, 9, 0, 0);
const BLOCKER_DELETED_AT = Date.UTC(2026, 11, 1, 9, 0, 0);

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

/** Fake calls: the group's counts, the blocker's summary, queued outcomes and read failures. */
function fakeCalls(counts: CascadeCounts, rootEntity: TrashGroupRoot['entity'] = ROOT.entity) {
  const root: TrashGroupRoot = { entity: rootEntity, id: ROOT.id };
  const calls: string[] = [];
  const outcomes: ManualPurgeOutcome[] = [];
  const describeFailures: unknown[] = [];
  /** The summary each purge was given: what its confirmation showed. */
  const confirmed: TrashGroupSummary[] = [];
  let blockerSummary: TrashGroupSummary | Error = {
    root: { entity: 'photo', id: BLOCKER_ID },
    deletedAt: BLOCKER_DELETED_AT,
    counts: { photo: 1 },
    labelPhotos: 0,
  };
  const request: PurgeGroupRequest = {
    root,
    describeGroup: (root) => {
      calls.push(`describe ${root.entity}`);
      if (root.id !== ROOT.id) {
        if (blockerSummary instanceof Error) throw blockerSummary;
        return blockerSummary;
      }
      if (describeFailures.length > 0) throw describeFailures.shift();
      return { root, deletedAt: DELETED_AT, counts, labelPhotos: 0 };
    },
    purge: (summary) => {
      calls.push('purge');
      confirmed.push(summary);
      return Promise.resolve(
        outcomes.shift() ?? { kind: 'purged', purgedRows: 1, filesStep: 'done', keptFiles: 0 },
      );
    },
  };
  return {
    calls,
    confirmed,
    outcomes,
    describeFailures,
    request,
    setBlocker: (summary: TrashGroupSummary | Error) => {
      blockerSummary = summary;
    },
  };
}

const blockedBy = (state: 'active' | 'trashed', entity: SyncedEntity = 'photo'): DatabaseError =>
  new DatabaseError({
    code: 'purge-blocked',
    entity: ROOT.entity,
    id: ROOT.id,
    reference: { entity, column: 'room_id' },
    blockedBy: { state, entity, id: BLOCKER_ID },
  });

const writeFailed = (): DatabaseError =>
  new DatabaseError({ code: 'write-failed', step: 'statement', reason: 'error', entity: 'photo' });

describe('earliestPurgeAt and earliestPurgeText', () => {
  it('is deleted_at plus 30 days', () => {
    expect(earliestPurgeAt(DELETED_AT)).toBe(DELETED_AT + 30 * 86_400_000);
    expect(earliestPurgeAt(DELETED_AT)).toBe(DELETED_AT + TRASH_RETENTION_MS);
  });

  it('says "frühestens" with the date in the app format', () => {
    expect(earliestPurgeText(DELETED_AT, t)).toBe(
      `Wird frühestens am ${format.date(DELETED_AT + TRASH_RETENTION_MS)} endgültig gelöscht`,
    );
  });

  it.each([
    ['no deleted_at', null],
    ['a deleted_at that is no integer', 1.5],
    ['a sum no date can hold', 8.64e15],
  ])('shows no date for %s', (_case, deletedAt) => {
    expect(earliestPurgeAt(deletedAt)).toBeNull();
    expect(earliestPurgeText(deletedAt, t)).toBeNull();
  });
});

describe('confirmAndPurge', () => {
  it('passes on how many files stay on the device (#167)', async () => {
    const fake = fakeCalls({ photo: 1 });
    fake.outcomes.push({ kind: 'purged', purgedRows: 1, filesStep: 'done', keptFiles: 2 });
    const { ask } = fakeAsk('purge');

    await expect(confirmAndPurge(fake.request, { ask, t })).resolves.toEqual({
      kind: 'purged',
      keptFiles: 2,
    });
  });

  it('names the photos and documents and that earlier backups still hold them', async () => {
    const fake = fakeCalls({ room: 1, wall: 2, photo: 3, document: 1 });
    const { ask, shown } = fakeAsk('purge');

    await expect(confirmAndPurge(fake.request, { ask, t })).resolves.toEqual({
      kind: 'purged',
      keptFiles: 0,
    });

    expect(shown[0]).toEqual({
      title: 'Endgültig löschen?',
      message:
        'Der Eintrag wird mit 3 Fotos und 1 Dokument endgültig gelöscht. Das lässt sich nicht rückgängig machen. Backups, die vorher erstellt wurden, enthalten ihn noch. Auch ältere Datenbestände auf diesem Gerät können ihn noch enthalten.',
      buttons: [
        { choice: 'cancel', label: 'Abbrechen', style: 'cancel' },
        { choice: 'purge', label: 'Endgültig löschen', style: 'destructive' },
      ],
      dismissChoice: 'cancel',
    });
    expect(fake.calls).toEqual(['describe room', 'purge']);
  });

  it('names no photos and no documents too', async () => {
    const fake = fakeCalls({ room: 1 });
    const { ask, shown } = fakeAsk('purge');

    await confirmAndPurge(fake.request, { ask, t });

    expect(shown[0]?.message).toContain('mit 0 Fotos und 0 Dokumenten endgültig gelöscht');
  });

  it.each([
    [
      'a photo alone',
      'photo',
      { photo: 1 },
      'Dieses Foto wird endgültig gelöscht. Das lässt sich nicht rückgängig machen. Backups, die vorher erstellt wurden, enthalten es noch. Auch ältere Datenbestände auf diesem Gerät können es noch enthalten.',
    ],
    [
      'a photo with documents',
      'photo',
      { photo: 1, document: 2, annotation: 3 },
      'Dieses Foto wird mit 2 Dokumenten endgültig gelöscht. Das lässt sich nicht rückgängig machen. Backups, die vorher erstellt wurden, enthalten es noch. Auch ältere Datenbestände auf diesem Gerät können es noch enthalten.',
    ],
    [
      'a photo with another photo and a document',
      'photo',
      { photo: 2, document: 1 },
      'Dieses Foto wird mit 1 weiteren Foto und 1 Dokument endgültig gelöscht. Das lässt sich nicht rückgängig machen. Backups, die vorher erstellt wurden, enthalten es noch. Auch ältere Datenbestände auf diesem Gerät können es noch enthalten.',
    ],
    [
      'a document alone',
      'document',
      { document: 1 },
      'Dieses Dokument wird endgültig gelöscht. Das lässt sich nicht rückgängig machen. Backups, die vorher erstellt wurden, enthalten es noch. Auch ältere Datenbestände auf diesem Gerät können es noch enthalten.',
    ],
    [
      'a document with photos and other documents',
      'document',
      { document: 3, photo: 1 },
      'Dieses Dokument wird mit 1 Foto und 2 weiteren Dokumenten endgültig gelöscht. Das lässt sich nicht rückgängig machen. Backups, die vorher erstellt wurden, enthalten es noch. Auch ältere Datenbestände auf diesem Gerät können es noch enthalten.',
    ],
    [
      'a document with one other document',
      'document',
      { document: 2 },
      'Dieses Dokument wird mit 1 weiteren Dokument endgültig gelöscht. Das lässt sich nicht rückgängig machen. Backups, die vorher erstellt wurden, enthalten es noch. Auch ältere Datenbestände auf diesem Gerät können es noch enthalten.',
    ],
    [
      'a photo whose counts miss itself',
      'photo',
      {},
      'Dieses Foto wird endgültig gelöscht. Das lässt sich nicht rückgängig machen. Backups, die vorher erstellt wurden, enthalten es noch. Auch ältere Datenbestände auf diesem Gerät können es noch enthalten.',
    ],
  ] as const)(
    'names %s as the item itself and only other counts that are not zero',
    async (_case, entity, counts, message) => {
      const fake = fakeCalls(counts, entity);
      const { ask, shown } = fakeAsk('purge');

      await confirmAndPurge(fake.request, { ask, t });

      expect(shown[0]?.title).toBe('Endgültig löschen?');
      expect(shown[0]?.message).toBe(message);
    },
  );

  it.each(['cancel'])('writes nothing on %s', async (choice) => {
    const fake = fakeCalls({ photo: 1 });
    const { ask } = fakeAsk(choice);

    await expect(confirmAndPurge(fake.request, { ask, t })).resolves.toEqual({
      kind: 'cancelled',
    });
    expect(fake.calls).toEqual(['describe room']);
  });

  it('names a trashed blocking item in words with its dates, and offers to open it in the trash', async () => {
    const fake = fakeCalls({ room: 1 });
    fake.outcomes.push({ kind: 'failed', error: blockedBy('trashed') });
    const { ask, shown } = fakeAsk('purge', 'open');

    await expect(confirmAndPurge(fake.request, { ask, t })).resolves.toEqual({
      kind: 'blocked',
      open: { state: 'trashed', entity: 'photo', id: BLOCKER_ID },
    });

    const dialog = shown[1];
    expect(dialog?.title).toBe('Noch nicht endgültig löschbar');
    expect(dialog?.message).toBe(
      `Ein anderer Eintrag im Papierkorb hängt noch an diesem: ein Foto im Papierkorb vom ${format.date(BLOCKER_DELETED_AT)}. Er wird frühestens am ${format.date(BLOCKER_DELETED_AT + TRASH_RETENTION_MS)} endgültig gelöscht. Danach lässt sich dieser Eintrag endgültig löschen. Es wurde nichts gelöscht.`,
    );
    expect(dialog?.buttons.map((button) => button.label)).toEqual([
      'Schließen',
      'Im Papierkorb öffnen',
    ]);
    // Never by table or ID, and never an offer to delete the other item for good.
    expect(dialog?.message).not.toContain(BLOCKER_ID);
    expect(dialog?.message).not.toContain('photo');
    expect(dialog?.buttons.map((button) => button.label)).not.toContain('Endgültig löschen');
    expect(fake.calls).toEqual(['describe room', 'purge', 'describe photo']);
  });

  it.each([
    ['its group cannot be read', new Error('synthetic read failure')],
    [
      'its deleted_at is unreadable',
      { root: { entity: 'photo', id: BLOCKER_ID }, deletedAt: null, counts: {}, labelPhotos: 0 },
    ],
  ] as const)('names a trashed blocking item without a date when %s', async (_case, summary) => {
    const fake = fakeCalls({ room: 1 });
    fake.setBlocker(summary as TrashGroupSummary | Error);
    fake.outcomes.push({ kind: 'failed', error: blockedBy('trashed', 'wall') });
    const { ask, shown } = fakeAsk('purge', 'close');

    await expect(confirmAndPurge(fake.request, { ask, t })).resolves.toEqual({
      kind: 'blocked',
      open: null,
    });
    expect(shown[1]?.message).toBe(
      'Ein anderer Eintrag im Papierkorb hängt noch an diesem: eine Wand im Papierkorb. Erst wenn er endgültig gelöscht ist, lässt sich dieser Eintrag endgültig löschen. Es wurde nichts gelöscht.',
    );
  });

  it('offers to open an active blocking item where it lives, never the trash', async () => {
    const fake = fakeCalls({ room: 1 });
    fake.outcomes.push({ kind: 'failed', error: blockedBy('active', 'photo_alignment') });
    const { ask, shown } = fakeAsk('purge', 'open');

    await expect(confirmAndPurge(fake.request, { ask, t })).resolves.toEqual({
      kind: 'blocked',
      open: { state: 'active', entity: 'photo_alignment', id: BLOCKER_ID },
    });
    expect(shown[1]?.message).toBe(
      'Ein anderer Eintrag, der nicht im Papierkorb liegt, hängt noch an diesem: eine Ausrichtung zweier Fotos. Den Eintrag öffnen und ihm einen anderen Ort zuweisen, dann erneut versuchen. Es wurde nichts gelöscht.',
    );
    expect(shown[1]?.buttons.map((button) => button.label)).toEqual(['Schließen', 'Öffnen']);
    // The active item is not read from the trash.
    expect(fake.calls).toEqual(['describe room', 'purge']);
  });

  it('names every kind of item in words', async () => {
    const entities: SyncedEntity[] = [
      'property',
      'floor',
      'room',
      'wall',
      'photo',
      'material',
      'device',
      'document',
      'reminder',
      'event',
      'contact',
      'annotation',
      'measurement',
      'calibration',
      'photo_alignment',
      'event_photo',
      'event_material',
      'event_document',
      'setting',
    ];
    for (const entity of entities) {
      const fake = fakeCalls({ room: 1 });
      fake.outcomes.push({ kind: 'failed', error: blockedBy('active', entity) });
      const { ask, shown } = fakeAsk('purge', 'close');

      await confirmAndPurge(fake.request, { ask, t });

      expect(shown[1]?.message).not.toContain('trashPurge.item');
      expect(shown[1]?.message).not.toContain(entity);
    }
  });

  it('explains write-failed: the group stays in the trash, and a retry starts over', async () => {
    const fake = fakeCalls({ photo: 2 });
    fake.outcomes.push({ kind: 'failed', error: writeFailed() });
    const { ask, shown } = fakeAsk('purge', 'retry', 'purge');

    await expect(confirmAndPurge(fake.request, { ask, t })).resolves.toEqual({
      kind: 'purged',
      keptFiles: 0,
    });

    expect(shown[1]).toEqual({
      title: 'Nicht endgültig gelöscht',
      message:
        'Beim endgültigen Löschen hat das Gerät einen Fehler gemeldet. Der Eintrag liegt unverändert im Papierkorb. Erneut versuchen. Klappt es wieder nicht, kann ein Neustart von Heimro helfen. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann Heimro ganz schließen und wieder öffnen.',
      buttons: [
        { choice: 'close', label: 'Schließen', style: 'cancel' },
        { choice: 'retry', label: 'Erneut versuchen', style: 'default' },
      ],
      dismissChoice: 'close',
    });
    // The retry reads the group again before it asks.
    expect(fake.calls).toEqual(['describe room', 'purge', 'describe room', 'purge']);
  });

  it('explains rollback-failed with the restart message and no button but Schließen', async () => {
    const fake = fakeCalls({ photo: 1 });
    fake.outcomes.push({ kind: 'failed', error: new DatabaseError({ code: 'rollback-failed' }) });
    const { ask, shown } = fakeAsk('purge', 'close');

    await expect(confirmAndPurge(fake.request, { ask, t })).resolves.toEqual({
      kind: 'failed',
      reload: false,
    });
    expect(shown[1]?.title).toBe('Bitte Heimro neu starten');
    expect(shown[1]?.buttons.map((button) => button.choice)).toEqual(['close']);
  });

  it('reloads after an uncertain COMMIT', async () => {
    const fake = fakeCalls({ photo: 1 });
    fake.outcomes.push({
      kind: 'failed',
      error: new DatabaseError({
        code: 'write-failed',
        step: 'commit',
        reason: 'error',
        entity: null,
      }),
    });
    const { ask, shown } = fakeAsk('purge', 'reload');

    await expect(confirmAndPurge(fake.request, { ask, t })).resolves.toEqual({
      kind: 'failed',
      reload: true,
    });
    expect(shown[1]?.title).toBe('Endgültiges Löschen nicht bestätigt');
    expect(shown[1]?.message).toContain('vielleicht trotzdem gelöscht');
  });

  it('reloads when the group is no longer in the trash as listed', async () => {
    const fake = fakeCalls({ photo: 1 });
    fake.describeFailures.push(
      new DatabaseError({ code: 'entity-not-found', entity: 'room', id: ROOT.id }),
    );
    const { ask, shown } = fakeAsk('reload');

    await expect(confirmAndPurge(fake.request, { ask, t })).resolves.toEqual({
      kind: 'failed',
      reload: true,
    });
    expect(shown[0]?.message).toContain('liegt nicht mehr so im Papierkorb');
    expect(fake.calls).toEqual(['describe room']);
  });

  // Security review on #177: the numbers are read outside the lock, so the purge gets what the
  // dialog showed, and home-core refuses a group that changed since with entity-not-found.
  it('hands the purge the summary it showed, so a changed group is refused', async () => {
    const fake = fakeCalls({ room: 1, photo: 2 });
    const { ask } = fakeAsk('purge');

    await confirmAndPurge(fake.request, { ask, t });

    expect(fake.confirmed).toEqual([
      { root: ROOT, deletedAt: DELETED_AT, counts: { room: 1, photo: 2 }, labelPhotos: 0 },
    ]);
  });

  it('explains a group that changed after the confirmation and reads the trash again', async () => {
    const fake = fakeCalls({ room: 1, photo: 2 });
    fake.outcomes.push({
      kind: 'failed',
      error: new DatabaseError({ code: 'entity-not-found', entity: 'room', id: ROOT.id }),
    });
    const { ask, shown } = fakeAsk('purge', 'reload');

    await expect(confirmAndPurge(fake.request, { ask, t })).resolves.toEqual({
      kind: 'failed',
      reload: true,
    });
    expect(shown[1]).toEqual({
      title: 'Nicht endgültig gelöscht',
      message:
        'Der Eintrag liegt nicht mehr so im Papierkorb, wie er angezeigt wurde. Es wurde nichts gelöscht. Neu laden, um den aktuellen Stand zu sehen.',
      buttons: [{ choice: 'reload', label: 'Neu laden', style: 'default' }],
      dismissChoice: 'reload',
    });
    expect(fake.calls).toEqual(['describe room', 'purge']);
  });

  it('shows only Schließen where no button helps', async () => {
    const fake = fakeCalls({ photo: 1 });
    fake.describeFailures.push(new RestartRequiredError());
    const { ask, shown } = fakeAsk('close');

    await confirmAndPurge(fake.request, { ask, t });

    expect(shown[0]?.buttons.map((button) => button.choice)).toEqual(['close']);
  });

  it('explains replaced data without a retry and claims nothing about the item (#354)', async () => {
    const fake = fakeCalls({ photo: 1 });
    fake.outcomes.push({ kind: 'data-replaced' });
    const { ask, shown } = fakeAsk('purge', 'close');

    await expect(confirmAndPurge(fake.request, { ask, t })).resolves.toEqual({
      kind: 'failed',
      reload: false,
    });
    expect(shown[1]).toEqual({
      title: 'Nicht endgültig gelöscht',
      message:
        'Heimro hat die Daten inzwischen neu geladen, zum Beispiel aus einem Backup. Es wurde nichts gelöscht. Den Papierkorb neu öffnen und nachsehen, was jetzt darin liegt.',
      buttons: [{ choice: 'close', label: 'Schließen', style: 'cancel' }],
      dismissChoice: 'close',
    });
    expect(fake.calls).toEqual(['describe room', 'purge']);
  });

  it.each([
    ['restore-marker', 'Eine Wiederherstellung aus einem Backup', ['close']],
    ['check-failed', 'Heimro konnte nicht prüfen', ['close', 'retry']],
  ] as const)('explains %s and keeps the group', async (kind, text, choices) => {
    const fake = fakeCalls({ photo: 1 });
    fake.outcomes.push({ kind });
    const { ask, shown } = fakeAsk('purge', 'close');

    await expect(confirmAndPurge(fake.request, { ask, t })).resolves.toEqual({
      kind: 'failed',
      reload: false,
    });
    expect(shown[1]?.title).toBe('Nicht endgültig gelöscht');
    expect(shown[1]?.message).toContain(text);
    expect(shown[1]?.message).toContain('Der Eintrag liegt unverändert im Papierkorb.');
    expect(shown[1]?.buttons.map((button) => button.choice)).toEqual(choices);
  });

  it('claims only that nothing was deleted when the database is not open normally (#355)', async () => {
    const fake = fakeCalls({ photo: 1 });
    fake.outcomes.push({ kind: 'not-normal-mode' });
    const { ask, shown } = fakeAsk('purge', 'close');

    await expect(confirmAndPurge(fake.request, { ask, t })).resolves.toEqual({
      kind: 'failed',
      reload: false,
    });
    // The start may have failed after the data were replaced: the item may not be there any more.
    expect(shown[1]).toEqual({
      title: 'Nicht endgültig gelöscht',
      message:
        'Heimro kann die Daten gerade nicht ändern. Es wurde nichts gelöscht. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann Heimro ganz schließen, wieder öffnen und erneut versuchen.',
      buttons: [{ choice: 'close', label: 'Schließen', style: 'cancel' }],
      dismissChoice: 'close',
    });
  });
});
