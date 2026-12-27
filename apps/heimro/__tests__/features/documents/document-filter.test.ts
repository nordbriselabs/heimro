import { describe, expect, it } from '@jest/globals';

import {
  filterDocuments,
  filterForRooms,
  isFiltering,
  NO_FILTER,
  WITHOUT_ROOM,
  type DocumentFilter,
} from '../../../features/documents/document-filter';
import { syntheticDocument } from '../../../test-support/fake-read-access';

const HOUSE_ID = '01900000-0000-7000-8000-0000000000a1';
const KITCHEN_ID = '01900000-0000-7000-8000-0000000000c1';
const BATH_ID = '01900000-0000-7000-8000-0000000000c2';
const GONE_ID = '01900000-0000-7000-8000-0000000000c9';

const rooms = [
  { id: KITCHEN_ID, name: 'Küche', floor: null },
  { id: BATH_ID, name: 'Bad', floor: null },
];
const documents = [
  syntheticDocument('d1', HOUSE_ID, { kind: 'invoice', roomId: KITCHEN_ID }),
  syntheticDocument('d2', HOUSE_ID, { kind: 'manual', roomId: KITCHEN_ID }),
  syntheticDocument('d3', HOUSE_ID, { kind: 'invoice', roomId: BATH_ID }),
  syntheticDocument('d4', HOUSE_ID, { kind: 'invoice' }),
  syntheticDocument('d5', HOUSE_ID, { kind: 'quote', roomId: GONE_ID }),
];

describe('filterDocuments', () => {
  it.each<[string, DocumentFilter, readonly string[]]>([
    ['nothing', NO_FILTER, ['d1', 'd2', 'd3', 'd4', 'd5']],
    ['a kind', { kind: 'invoice', room: null }, ['d1', 'd3', 'd4']],
    ['a room', { kind: null, room: KITCHEN_ID }, ['d1', 'd2']],
    ['both', { kind: 'invoice', room: KITCHEN_ID }, ['d1']],
    ['both without a match', { kind: 'contract', room: BATH_ID }, []],
    // Also the one whose room is not in the list: no button would find it otherwise.
    ['no room', { kind: null, room: WITHOUT_ROOM }, ['d4', 'd5']],
    ['a kind and no room', { kind: 'invoice', room: WITHOUT_ROOM }, ['d4']],
  ])('filters by %s and keeps the order', (_case, filter, expected) => {
    expect(filterDocuments(documents, filter, rooms).map(({ id }) => id)).toEqual(expected);
  });
});

describe('filterForRooms', () => {
  it('drops a room that is gone and keeps the kind', () => {
    expect(filterForRooms({ kind: 'invoice', room: GONE_ID }, rooms)).toEqual({
      kind: 'invoice',
      room: null,
    });
  });

  it.each([NO_FILTER, { kind: null, room: WITHOUT_ROOM }, { kind: null, room: BATH_ID }])(
    'keeps %j',
    (filter) => {
      expect(filterForRooms(filter, rooms)).toBe(filter);
    },
  );
});

describe('isFiltering', () => {
  it('is on with a kind, a room or both', () => {
    expect(isFiltering(NO_FILTER)).toBe(false);
    expect(isFiltering({ kind: 'other', room: null })).toBe(true);
    expect(isFiltering({ kind: null, room: WITHOUT_ROOM })).toBe(true);
  });
});
