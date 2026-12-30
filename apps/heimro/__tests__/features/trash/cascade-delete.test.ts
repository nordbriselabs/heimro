// The delete flow with its quantity dialog (#37), over a fake dialog and fake trash calls: what
// the confirmation says, that cancelling writes nothing, and what a failure says and offers.
import { describe, expect, it } from '@jest/globals';
import { DatabaseError, type CascadeCounts } from '@nordbrise/home-core';

import {
  cascadeCountsText,
  confirmAndDelete,
  type CascadeDeleteRequest,
} from '../../../features/trash/cascade-delete';
import { i18n } from '../../../i18n';
import { WritesBlockedError } from '../../../services/data-access/guarded-repositories';
import type { AskDialog, Dialog } from '../../../services/dialog';

const t = i18n.t.bind(i18n);

/** An `AskDialog` that answers with `choices` in turn and records every dialog it was shown. */
function fakeAsk(...choices: string[]) {
  const shown: Dialog<string>[] = [];
  const ask = ((dialog: Dialog<string>) => {
    shown.push(dialog);
    const choice = choices.shift();
    if (choice === undefined) {
      throw new Error('test: the dialog was shown more often than answered');
    }
    return Promise.resolve(choice);
  }) as AskDialog;
  return { ask, shown };
}

/** Fake trash calls: `counts` for the preview, failures queued per call. */
function fakeTrash(counts: CascadeCounts) {
  const calls: string[] = [];
  const countFailures: unknown[] = [];
  const moveFailures: unknown[] = [];
  const callsOf = (name: string) => ({
    name,
    countCascade: () => {
      calls.push('count');
      if (countFailures.length > 0) throw countFailures.shift();
      return counts;
    },
    moveToTrash: () => {
      calls.push('move');
      if (moveFailures.length > 0) throw moveFailures.shift();
      return counts;
    },
  });
  const request = (
    kind: Exclude<CascadeDeleteRequest['kind'], 'device'>,
    name: string,
  ): CascadeDeleteRequest => ({ kind, ...callsOf(name) });
  const deviceRequest = (name: string, countDocuments: () => number): CascadeDeleteRequest => ({
    kind: 'device',
    ...callsOf(name),
    countDocuments,
  });
  return { calls, countFailures, moveFailures, request, deviceRequest };
}

const writeFailed = () =>
  new DatabaseError({ code: 'write-failed', step: 'statement', reason: 'error', entity: 'room' });

describe('cascadeCountsText', () => {
  it('A-F1-2: names 2 walls and 5 photos', () => {
    expect(cascadeCountsText({ wall: 2, photo: 5 }, t)).toBe('2 Wände, 5 Fotos');
  });

  it('uses the singular for one item and a fixed order, whatever the order of the counts', () => {
    expect(
      cascadeCountsText(
        { contact: 1, photo: 1, room: 3, floor: 1, wall: 1, material: 2, device: 1 },
        t,
      ),
    ).toBe('1 Geschoss, 3 Räume, 1 Wand, 1 Foto, 2 Materialien, 1 Gerät, 1 Kontakt');
    expect(cascadeCountsText({ document: 2, reminder: 1, event: 3 }, t)).toBe(
      '2 Dokumente, 1 Erinnerung, 3 Ereignisse',
    );
  });

  it('leaves out the parts of a photo or an event and counts of zero', () => {
    expect(
      cascadeCountsText(
        { photo: 2, annotation: 4, measurement: 1, calibration: 1, event_photo: 2, wall: 0 },
        t,
      ),
    ).toBe('2 Fotos');
  });

  it('is null when nothing the user would recognise goes along', () => {
    expect(cascadeCountsText({}, t)).toBeNull();
    expect(cascadeCountsText({ annotation: 3 }, t)).toBeNull();
  });
});

describe('confirmAndDelete', () => {
  it('A-F1-2: shows the counts, and after "Löschen" moves everything to the trash', async () => {
    const trash = fakeTrash({ wall: 2, photo: 5 });
    const { ask, shown } = fakeAsk('delete');

    const outcome = await confirmAndDelete(trash.request('room', 'Küche'), { ask, t });

    expect(outcome).toEqual({ kind: 'deleted' });
    expect(trash.calls).toEqual(['count', 'move']);
    expect(shown).toHaveLength(1);
    const [dialog] = shown;
    expect(dialog?.title).toBe('„Küche“ löschen?');
    expect(dialog?.message).toContain('2 Wände, 5 Fotos');
    expect(dialog?.message).toContain('Papierkorb');
    expect(dialog?.message).toContain('wiederherstellen');
    expect(dialog?.buttons.map(({ choice, label, style }) => [choice, label, style])).toEqual([
      ['cancel', 'Abbrechen', 'cancel'],
      ['delete', 'Löschen', 'destructive'],
    ]);
    expect(dialog?.dismissChoice).toBe('cancel');
  });

  it('writes nothing after "Abbrechen" (closing the dialog answers the same)', async () => {
    const trash = fakeTrash({ wall: 2, photo: 5 });
    const { ask } = fakeAsk('cancel');

    const outcome = await confirmAndDelete(trash.request('room', 'Küche'), { ask, t });

    expect(outcome).toEqual({ kind: 'cancelled' });
    expect(trash.calls).toEqual(['count']);
  });

  it.each([
    ['property', 'Das Zuhause kommt in den Papierkorb'],
    ['floor', 'Das Geschoss kommt in den Papierkorb'],
    ['room', 'Der Raum kommt in den Papierkorb'],
    ['wall', 'Die Wand hat keine Fotos und kommt in den Papierkorb'],
  ] as const)('names a %s without content in its own words', async (kind, text) => {
    const trash = fakeTrash({});
    const { ask, shown } = fakeAsk('cancel');

    await confirmAndDelete(trash.request(kind, 'Haus'), { ask, t });

    expect(shown[0]?.message).toContain(text);
    expect(shown[0]?.message).not.toContain(':');
  });

  it.each([
    ['property', 'Das Zuhause kommt mit allem, was dazugehört, in den Papierkorb: 1 Geschoss.'],
    ['floor', 'Das Geschoss kommt mit allem, was darin ist, in den Papierkorb: 1 Geschoss.'],
    ['room', 'Der Raum kommt mit allem, was darin ist, in den Papierkorb: 1 Geschoss.'],
    [
      'wall',
      'Die Wand hat keine Fotos und kommt mit allem, was zu ihr gehört, in den Papierkorb: 1 Geschoss.',
    ],
  ] as const)('names the content of a %s', async (kind, text) => {
    const trash = fakeTrash({ floor: 1 });
    const { ask, shown } = fakeAsk('cancel');

    await confirmAndDelete(trash.request(kind, 'Haus'), { ask, t });

    expect(shown[0]?.message).toContain(text);
  });

  it('names the markings and measurements a photo takes along, nothing else (#164)', async () => {
    const trash = fakeTrash({
      annotation: 3,
      measurement: 1,
      calibration: 1,
      photo_alignment: 2,
      event_photo: 1,
    });
    const { ask, shown } = fakeAsk('cancel');

    await confirmAndDelete(trash.request('photo', 'Foto vom 22.11.2025'), { ask, t });

    expect(shown[0]?.title).toBe('„Foto vom 22.11.2025“ löschen?');
    expect(shown[0]?.message).toBe(
      'Das Foto kommt mit allem, was darauf eingezeichnet ist, in den Papierkorb: 3 Einzeichnungen, 1 Maß. Von dort lässt sich alles wiederherstellen.',
    );
  });

  it('names a photo without markings or measurements in its own words (#164)', async () => {
    const trash = fakeTrash({ calibration: 1 });
    const { ask, shown } = fakeAsk('cancel');

    await confirmAndDelete(trash.request('photo', 'Foto vom 22.11.2025'), { ask, t });

    expect(shown[0]?.message).toBe(
      'Das Foto kommt in den Papierkorb. Von dort lässt es sich wiederherstellen.',
    );
    expect(trash.calls).toEqual(['count']);
  });

  it('names only the measurements a marking takes along, and that the photo stays (#222)', async () => {
    const trash = fakeTrash({ measurement: 2 });
    const { ask, shown } = fakeAsk('delete');

    const outcome = await confirmAndDelete(trash.request('annotation', 'Strom, Linie'), { ask, t });

    expect(shown[0]?.title).toBe('„Strom, Linie“ löschen?');
    expect(shown[0]?.message).toBe(
      'Die Markierung kommt mit ihren Maßen in den Papierkorb: 2 Maße. Das Foto bleibt unverändert. Vom Papierkorb aus lässt sich alles wiederherstellen.',
    );
    expect(outcome).toEqual({ kind: 'deleted' });
  });

  it('names a marking without measurements in its own words (#222)', async () => {
    const trash = fakeTrash({});
    const { ask, shown } = fakeAsk('cancel');

    await confirmAndDelete(trash.request('annotation', 'Gas, Punkt'), { ask, t });

    expect(shown[0]?.message).toBe(
      'Die Markierung kommt in den Papierkorb. Das Foto bleibt unverändert. Von dort lässt sie sich wiederherstellen.',
    );
    expect(trash.calls).toEqual(['count']);
  });

  it('says of a contact what stays and what the documents keep (#481)', async () => {
    const trash = fakeTrash({});
    const { ask, shown } = fakeAsk('cancel');

    await confirmAndDelete(trash.request('contact', 'Erika Beispiel'), { ask, t });

    expect(shown[0]?.title).toBe('„Erika Beispiel“ löschen?');
    expect(shown[0]?.message).toBe(
      'Der Kontakt kommt in den Papierkorb. Von dort lässt er sich wiederherstellen. Dokumente und Geräte, die mit ihm verknüpft sind, bleiben. An den Dokumenten steht weiter der Firmenname als Text, ohne Firma der Name.',
    );
  });

  it.each([
    [0, 'Mit ihm ist kein Dokument verknüpft.'],
    [1, '1 Dokument, das mit ihm verknüpft ist, bleibt.'],
    [1200, '1.200 Dokumente, die mit ihm verknüpft sind, bleiben.'],
  ])('names the %i documents of a device that stay (#481)', async (count, text) => {
    const trash = fakeTrash({});
    const { ask, shown } = fakeAsk('cancel');

    await confirmAndDelete(
      trash.deviceRequest('Therme', () => count),
      { ask, t },
    );

    expect(shown[0]?.message).toBe(
      `Das Gerät kommt in den Papierkorb. Von dort lässt es sich wiederherstellen. ${text}`,
    );
  });

  it('deletes a device whose documents cannot be counted, and says that they stay (#481)', async () => {
    const trash = fakeTrash({});
    const { ask, shown } = fakeAsk('delete');

    const outcome = await confirmAndDelete(
      trash.deviceRequest('Therme', () => {
        throw new DatabaseError({
          code: 'unknown-enum-value',
          table: 'document',
          id: 'x',
          column: 'kind',
        });
      }),
      { ask, t },
    );

    expect(shown[0]?.message).toMatch(/Dokumente, die mit ihm verknüpft sind, bleiben[.]$/);
    expect(outcome).toEqual({ kind: 'deleted' });
  });

  it.each([
    [
      { event_document: 1 },
      'Das Dokument kommt in den Papierkorb. Von dort lässt es sich wiederherstellen.',
    ],
    [
      { reminder: 1, event_document: 1 },
      'Das Dokument kommt mit allem, was dazugehört, in den Papierkorb: 1 Erinnerung. Von dort lässt sich alles wiederherstellen.',
    ],
  ])('says that a document can be restored (%j, #481)', async (counts, message) => {
    const trash = fakeTrash(counts);
    const { ask, shown } = fakeAsk('cancel');

    await confirmAndDelete(trash.request('document', 'Rechnung'), { ask, t });

    expect(shown[0]?.message).toBe(message);
  });

  it('after a failed write says what now, and "Erneut versuchen" counts and asks again', async () => {
    const trash = fakeTrash({ wall: 2, photo: 5 });
    trash.moveFailures.push(writeFailed());
    const { ask, shown } = fakeAsk('delete', 'retry', 'delete');

    const outcome = await confirmAndDelete(trash.request('room', 'Küche'), { ask, t });

    expect(outcome).toEqual({ kind: 'deleted' });
    expect(trash.calls).toEqual(['count', 'move', 'count', 'move']);
    const failure = shown[1];
    expect(failure?.title).toBe('Nicht gelöscht');
    expect(failure?.message).toBe(t('dataAccess.error.writeFailed'));
    expect(failure?.buttons.map(({ choice, label }) => [choice, label])).toEqual([
      ['close', 'Schließen'],
      ['retry', 'Erneut versuchen'],
    ]);
    expect(failure?.dismissChoice).toBe('close');
  });

  it('ends as failed without reload when the failure dialog is closed', async () => {
    const trash = fakeTrash({ wall: 2 });
    trash.moveFailures.push(writeFailed());
    const { ask } = fakeAsk('delete', 'close');

    const outcome = await confirmAndDelete(trash.request('room', 'Küche'), { ask, t });

    expect(outcome).toEqual({ kind: 'failed', reload: false });
    expect(trash.calls).toEqual(['count', 'move']);
  });

  it('shows a failed preview without asking to delete, and retries the preview', async () => {
    const trash = fakeTrash({ wall: 1 });
    trash.countFailures.push(new DatabaseError({ code: 'read-failed', entity: 'room' }));
    const { ask, shown } = fakeAsk('retry', 'cancel');

    const outcome = await confirmAndDelete(trash.request('room', 'Küche'), { ask, t });

    expect(outcome).toEqual({ kind: 'cancelled' });
    expect(trash.calls).toEqual(['count', 'count']);
    expect(shown[0]?.title).toBe(t('dataAccess.error.notLoadedTitle'));
    expect(shown[0]?.message).toBe(t('dataAccess.error.readFailed'));
    expect(shown[1]?.message).toContain('1 Wand');
  });

  it.each([
    ['entity-not-found', new DatabaseError({ code: 'entity-not-found', entity: 'room', id: 'x' })],
    ['entity-deleted', new DatabaseError({ code: 'entity-deleted', entity: 'room', id: 'x' })],
  ])('after %s says the item is gone already and reloads', async (_code, error) => {
    const trash = fakeTrash({});
    trash.moveFailures.push(error);
    const { ask, shown } = fakeAsk('delete', 'reload');

    const outcome = await confirmAndDelete(trash.request('room', 'Küche'), { ask, t });

    expect(outcome).toEqual({ kind: 'failed', reload: true });
    const failure = shown[1];
    expect(failure?.title).toBe('Nicht gelöscht');
    expect(failure?.message).toBe(t('cascadeDelete.alreadyGone'));
    expect(failure?.buttons.map(({ choice, label }) => [choice, label])).toEqual([
      ['reload', 'Neu laden'],
    ]);
  });

  it('reloads after an uncertain commit even when the dialog is dismissed', async () => {
    const trash = fakeTrash({ wall: 1 });
    trash.moveFailures.push(
      new DatabaseError({ code: 'write-failed', step: 'commit', reason: 'error', entity: null }),
    );
    const { ask, shown } = fakeAsk('delete', 'reload');

    const outcome = await confirmAndDelete(trash.request('room', 'Küche'), { ask, t });

    expect(outcome).toEqual({ kind: 'failed', reload: true });
    expect(shown[1]?.title).toBe('Löschen nicht bestätigt');
    expect(shown[1]?.message).toBe(t('cascadeDelete.commitUncertain'));
    expect(shown[1]?.message).not.toContain('speichern');
    expect(shown[1]?.dismissChoice).toBe('reload');
  });

  it.each([
    [
      'a failed rollback',
      new DatabaseError({ code: 'rollback-failed' }),
      'dataAccess.error.rollbackFailed',
    ],
    [
      'a full storage',
      new DatabaseError({
        code: 'write-failed',
        step: 'statement',
        reason: 'storage-full',
        entity: 'room',
      }),
      'dataAccess.error.storageFull',
    ],
  ] as const)('after %s offers only to close the message', async (_name, error, message) => {
    const trash = fakeTrash({});
    trash.moveFailures.push(error);
    const { ask, shown } = fakeAsk('delete', 'close');

    const outcome = await confirmAndDelete(trash.request('room', 'Küche'), { ask, t });

    expect(outcome).toEqual({ kind: 'failed', reload: false });
    expect(shown[1]?.message).toBe(t(message));
    expect(shown[1]?.buttons.map(({ choice }) => choice)).toEqual(['close']);
  });

  it('says that a restore blocks writes, with a retry', async () => {
    const trash = fakeTrash({});
    trash.moveFailures.push(new WritesBlockedError());
    const { ask, shown } = fakeAsk('delete', 'close');

    await confirmAndDelete(trash.request('room', 'Küche'), { ask, t });

    expect(shown[1]?.title).toBe('Nicht gelöscht');
    expect(shown[1]?.message).toBe(t('cascadeDelete.writesBlocked'));
    expect(shown[1]?.message).toContain('Es wurde nichts gelöscht.');
    expect(shown[1]?.message).not.toContain('speichern');
    expect(shown[1]?.buttons.map(({ choice }) => choice)).toEqual(['close', 'retry']);
  });

  it('names the photos, materials and events of a wall, and leaves out counts of zero', async () => {
    const trash = fakeTrash({ photo: 3, material: 1, event: 0 });
    const { ask, shown } = fakeAsk('cancel');

    const outcome = await confirmAndDelete(trash.request('wall', 'Nordwand'), { ask, t });

    expect(outcome).toEqual({ kind: 'cancelled' });
    expect(trash.calls).toEqual(['count']);
    expect(shown[0]?.title).toBe('„Nordwand“ löschen?');
    expect(shown[0]?.message).toBe(
      'Die Wand kommt mit allem, was zu ihr gehört, in den Papierkorb: 3 Fotos, 1 Material. Von dort lässt sich alles wiederherstellen.',
    );
  });

  it.each([
    [{ material: 1 }, '1 Material'],
    [{ event: 2 }, '2 Ereignisse'],
    [{ photo: 0, material: 2, event: 1 }, '2 Materialien, 1 Ereignis'],
  ] as const)(
    '#163: says a wall has no photos when only other content goes along (%j)',
    async (counts, items) => {
      const trash = fakeTrash(counts);
      const { ask, shown } = fakeAsk('cancel');

      await confirmAndDelete(trash.request('wall', 'Nordwand'), { ask, t });

      expect(shown[0]?.message).toBe(
        `Die Wand hat keine Fotos und kommt mit allem, was zu ihr gehört, in den Papierkorb: ${items}. Von dort lässt sich alles wiederherstellen.`,
      );
    },
  );

  it('names no photo count of zero for a room', async () => {
    const trash = fakeTrash({ material: 1 });
    const { ask, shown } = fakeAsk('cancel');

    await confirmAndDelete(trash.request('room', 'Küche'), { ask, t });

    expect(shown[0]?.message).toBe(
      'Der Raum kommt mit allem, was darin ist, in den Papierkorb: 1 Material. Von dort lässt sich alles wiederherstellen.',
    );
  });
});
