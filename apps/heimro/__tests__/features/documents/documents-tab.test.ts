import { describe, expect, it } from '@jest/globals';
import { DatabaseError } from '@nordbrise/home-core';

import {
  DOCUMENTS_SECTIONS,
  loadDocumentsTab,
  type DocumentsSection,
} from '../../../features/documents/documents-tab';
import type { Repositories } from '../../../services/data-access/guarded-repositories';
import {
  fakeReadAccess,
  syntheticContact,
  syntheticDevice,
  syntheticDocument,
  syntheticFloor,
  syntheticProperty,
  syntheticRoom,
} from '../../../test-support/fake-read-access';

const HOUSE_ID = '01900000-0000-7000-8000-0000000000a1';
const FLAT_ID = '01900000-0000-7000-8000-0000000000a2';
const GROUND_ID = '01900000-0000-7000-8000-0000000000b1';
const UPPER_ID = '01900000-0000-7000-8000-0000000000b2';

const properties = [
  syntheticProperty(HOUSE_ID, 'Haus Muster'),
  syntheticProperty(FLAT_ID, 'Wohnung Muster'),
];
const floors = [
  syntheticFloor(GROUND_ID, HOUSE_ID, 'Erdgeschoss', 0),
  syntheticFloor(UPPER_ID, HOUSE_ID, 'Obergeschoss', 1),
];
const rooms = [
  syntheticRoom('r1', 'Küche', GROUND_ID),
  syntheticRoom('r2', 'Bad', GROUND_ID),
  syntheticRoom('r3', 'Bad', UPPER_ID),
];

const readFailed = new DatabaseError({ code: 'read-failed', entity: 'document' });

describe('loadDocumentsTab', () => {
  it('reads the documents of the oldest home in the stored order, with its rooms by floor', () => {
    const newest = syntheticDocument('d2', HOUSE_ID, { date: '2026-05-01' });
    const undated = syntheticDocument('d1', HOUSE_ID);
    const access = fakeReadAccess({
      properties,
      floors,
      rooms,
      documents: [newest, syntheticDocument('d3', FLAT_ID), undated],
    });

    expect(loadDocumentsTab(access, 'documents')).toEqual({
      kind: 'documents',
      documents: [newest, undated],
      rooms: [
        { id: 'r1', name: 'Küche', floor: null },
        // Two rooms with one name are told apart by their floor.
        { id: 'r2', name: 'Bad', floor: 'Erdgeschoss' },
        { id: 'r3', name: 'Bad', floor: 'Obergeschoss' },
      ],
      propertyId: HOUSE_ID,
    });
  });

  it('reads the devices by name, each with its room', () => {
    const washer = syntheticDevice('g1', HOUSE_ID, 'Waschmaschine', 'r3');
    const heating = syntheticDevice('g2', HOUSE_ID, 'Heizung', null);
    const lost = syntheticDevice('g3', HOUSE_ID, 'Ofen', 'gone');
    const access = fakeReadAccess({ properties, floors, rooms, devices: [washer, heating, lost] });

    expect(loadDocumentsTab(access, 'devices')).toEqual({
      kind: 'devices',
      devices: [
        { device: heating, room: null },
        { device: lost, room: null },
        { device: washer, room: { id: 'r3', name: 'Bad', floor: 'Obergeschoss' } },
      ],
      propertyId: HOUSE_ID,
    });
  });

  it('reads the contacts of the home and those for all by name', () => {
    const tiler = syntheticContact('k1', 'Zimmer Fliesen', { propertyId: HOUSE_ID });
    const plumber = syntheticContact('k2', 'Ärmel Sanitär');
    const other = syntheticContact('k3', 'Bau Flat', { propertyId: FLAT_ID });
    const access = fakeReadAccess({ properties, contacts: [tiler, plumber, other] });

    expect(loadDocumentsTab(access, 'contacts')).toEqual({
      kind: 'contacts',
      contacts: [plumber, tiler],
      propertyId: properties[0]?.id,
    });
  });

  it.each(DOCUMENTS_SECTIONS)(
    'reports a missing home and safe mode in the section %s',
    (section) => {
      expect(loadDocumentsTab(fakeReadAccess({}), section)).toEqual({ kind: 'no-property' });
      expect(loadDocumentsTab({ kind: 'unavailable', reason: 'unexpected' }, section)).toEqual({
        kind: 'data-unavailable',
      });
    },
  );

  it.each<[keyof Repositories, readonly DocumentsSection[]]>([
    ['document', ['documents']],
    ['device', ['devices']],
    ['contact', ['contacts']],
    ['floor', ['documents', 'devices']],
    ['property', DOCUMENTS_SECTIONS],
  ])('fails only the sections that need it when reading %s throws', (repository, failing) => {
    // Rooms are read only for devices that are there.
    const devices = [syntheticDevice('g1', HOUSE_ID, 'Ofen', 'r1')];
    const access = fakeReadAccess({ properties, floors, rooms, devices });
    if (access.kind !== 'ready') throw new Error('needs a ready access');
    const thrown = (): never => {
      throw readFailed;
    };
    const repositories = {
      ...access.repositories,
      [repository]: { list: thrown, listByProperty: thrown },
    } as unknown as Repositories;

    for (const section of DOCUMENTS_SECTIONS) {
      const load = loadDocumentsTab({ ...access, repositories }, section);
      if (failing.includes(section)) {
        expect(load).toEqual({ kind: 'failed', error: readFailed });
      } else {
        expect(load.kind).toBe(section);
      }
    }
  });
});
