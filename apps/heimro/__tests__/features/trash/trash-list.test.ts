// What the trash screen reads and how it names a group (#189), over a fake trash repository: the
// outcomes of the read, the title of each kind of root, and what went along without the root.
import { describe, expect, it } from '@jest/globals';
import { DatabaseError, type TrashGroupListItem } from '@nordbrise/home-core';

import {
  loadTrashList,
  trashGroupContents,
  trashGroupTitle,
} from '../../../features/trash/trash-list';
import { format } from '../../../i18n/format';
import { i18n } from '../../../i18n';
import type { DataAccess } from '../../../services/data-access/data-access';
import { fakeReadAccess } from '../../../test-support/fake-read-access';
import { fakeTrashList, withTrash } from '../../../test-support/fake-trash';

const t = i18n.t.bind(i18n);

const ROOM_ID = '01900000-0000-7000-8000-000000000001';
const PHOTO_ID = '01900000-0000-7000-8000-000000000002';
const TAKEN_AT = Date.UTC(2026, 2, 12, 10, 0, 0);

/** A trash group with the given root, label and counts (the root counted with its table). */
function group(
  entity: TrashGroupListItem['root']['entity'],
  label: TrashGroupListItem['label'],
  counts: TrashGroupListItem['counts'] = { [entity]: 1 },
): TrashGroupListItem {
  return { root: { entity, id: ROOM_ID }, deletedAt: TAKEN_AT, counts, labelPhotos: 0, label };
}

function accessWith(groups: readonly TrashGroupListItem[]) {
  const trash = fakeTrashList(groups);
  const ready = fakeReadAccess({});
  if (ready.kind !== 'ready') throw new Error('expected a ready access');
  return { trash, access: withTrash(ready, trash) };
}

describe('loadTrashList', () => {
  it('returns the groups in the order the repository lists them', () => {
    const groups = [
      group('room', { kind: 'name', name: 'Küche' }),
      group('wall', { kind: 'name', name: 'Nordwand' }),
    ];
    const { access } = accessWith(groups);

    expect(loadTrashList(access)).toEqual({ kind: 'ready', groups });
  });

  it('returns an empty list for an empty trash', () => {
    expect(loadTrashList(accessWith([]).access)).toEqual({ kind: 'ready', groups: [] });
  });

  it('returns the error of a failed read instead of throwing', () => {
    const { trash, access } = accessWith([]);
    const error = new DatabaseError({ code: 'read-failed', entity: 'room' });
    trash.queueListFailure(error);

    expect(loadTrashList(access)).toEqual({ kind: 'failed', error });
  });

  it('reads nothing when the database did not start', () => {
    const access: DataAccess = { kind: 'unavailable', reason: 'data-folder-unexpected' };

    expect(loadTrashList(access)).toEqual({ kind: 'data-unavailable' });
  });
});

describe('trashGroupTitle', () => {
  it.each([
    ['property', 'Haus Muster', 'Zuhause Haus Muster'],
    ['floor', 'Erdgeschoss', 'Geschoss Erdgeschoss'],
    ['room', 'Küche', 'Raum Küche'],
    ['wall', 'Nordwand', 'Wand Nordwand'],
    ['contact', 'Muster GmbH', 'Kontakt Muster GmbH'],
    ['device', 'Therme', 'Gerät Therme'],
    ['document', 'Rechnung Therme', 'Dokument Rechnung Therme'],
  ] as const)('names a %s by its kind and name', (entity, name, title) => {
    expect(trashGroupTitle(group(entity, { kind: 'name', name }), t)).toBe(title);
  });

  it('shows a name with braces as it is, never as a placeholder', () => {
    expect(trashGroupTitle(group('room', { kind: 'name', name: '{{kind}}' }), t)).toBe(
      'Raum {{kind}}',
    );
  });

  it('names the kind alone when the stored name is unreadable', () => {
    expect(trashGroupTitle(group('room', { kind: 'name', name: null }), t)).toBe('Raum');
  });

  it('names a photo by the day it was taken, in the app format, and its stage', () => {
    const photo = group('photo', { kind: 'photo', stage: 'shell', takenAt: TAKEN_AT });

    expect(trashGroupTitle(photo, t)).toBe(`Foto vom ${format.date(TAKEN_AT)}, Rohbau`);
  });

  it('names a label photo as "Etikett" with its date (ADR-0062)', () => {
    const photo = group('photo', { kind: 'photo', stage: 'label', takenAt: TAKEN_AT });

    expect(trashGroupTitle(photo, t)).toBe(`Foto vom ${format.date(TAKEN_AT)}, Etikett`);
  });

  it('names a photo without a readable date by its stage only', () => {
    const photo = group('photo', { kind: 'photo', stage: 'before_plaster', takenAt: null });

    expect(trashGroupTitle(photo, t)).toBe('Foto, Vor dem Verputzen');
  });

  it.each([
    ['material', 'Material'],
    ['photo_alignment', 'Ausrichtung zweier Fotos'],
    ['setting', 'Einstellung'],
  ] as const)('names a %s root without a name by its kind', (entity, title) => {
    expect(trashGroupTitle(group(entity, { kind: 'none' }), t)).toBe(title);
  });
});

describe('trashGroupContents', () => {
  it('names what went along, without the root', () => {
    const room = group('room', { kind: 'name', name: 'Küche' }, { room: 1, wall: 2, photo: 5 });

    expect(trashGroupContents(room, t)).toBe('2 Wände, 5 Fotos');
  });

  it('counts other rows of the root table that went along', () => {
    const floor = group('floor', { kind: 'name', name: 'EG' }, { floor: 1, room: 1 });
    const property = group('property', { kind: 'name', name: 'Haus' }, { property: 1, floor: 2 });

    expect(trashGroupContents(floor, t)).toBe('1 Raum');
    expect(trashGroupContents(property, t)).toBe('2 Geschosse');
  });

  it('names no negative count when the counts miss the root', () => {
    const room = group('room', { kind: 'name', name: 'Küche' }, { wall: 1 });

    expect(trashGroupContents(room, t)).toBe('1 Wand');
  });

  it('is null when only the root lies in the trash', () => {
    expect(trashGroupContents(group('wall', { kind: 'name', name: 'Nordwand' }), t)).toBeNull();
  });

  it('names what is drawn on a photo, as its delete dialog does', () => {
    const photo = {
      ...group(
        'photo',
        { kind: 'photo', stage: 'finished', takenAt: TAKEN_AT },
        { photo: 1, annotation: 3, measurement: 1, calibration: 1 },
      ),
      root: { entity: 'photo', id: PHOTO_ID },
    } as const;

    expect(trashGroupContents(photo, t)).toBe('3 Einzeichnungen, 1 Maß');
  });

  it('names the measurements of a marking, as its delete dialog does (#222)', () => {
    const marking = group('annotation', { kind: 'none' }, { annotation: 1, measurement: 2 });

    expect(trashGroupTitle(marking, t)).toBe('Einzeichnung');
    expect(trashGroupContents(marking, t)).toBe('2 Maße');
    expect(trashGroupContents(group('annotation', { kind: 'none' }), t)).toBeNull();
  });
});
