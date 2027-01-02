import { describe, expect, it } from '@jest/globals';
import { DatabaseError } from '@nordbrise/home-core';

import {
  readStoredPropertyEdit,
  recheckProperty,
  saveProperty,
} from '../../../features/property-edit/save-property';
import { EntryDeletedError } from '../../../services/data-access/entry-deleted';
import { syntheticProperty } from '../../../test-support/fake-read-access';
import { fakePropertyEditStore } from '../../../test-support/fake-property-edit-store';

const HOUSE_ID = '01900000-0000-7000-8000-0000000000a1';
const MISSING_ID = '01900000-0000-7000-8000-0000000000ff';

function storeWithHouse(address: string | null = 'Musterweg 1') {
  return fakePropertyEditStore({
    properties: [{ ...syntheticProperty(HOUSE_ID, 'Haus Muster'), address }],
  });
}

describe('saveProperty', () => {
  it('stores the new name and address of the property, cleaned by home-core', () => {
    const store = storeWithHouse();

    const outcome = saveProperty(store.access.repositories, {
      propertyId: HOUSE_ID,
      name: '  Haus am See ',
      address: ' Seeweg 2\n12345 Musterstadt ',
    });

    expect(outcome).toEqual({ kind: 'saved' });
    expect(store.calls).toEqual([
      {
        id: HOUSE_ID,
        patch: { name: '  Haus am See ', address: ' Seeweg 2\n12345 Musterstadt ' },
      },
    ]);
    expect(store.properties()).toMatchObject([
      { id: HOUSE_ID, name: 'Haus am See', address: 'Seeweg 2\n12345 Musterstadt' },
    ]);
  });

  it.each(['', '   ', '\n\t'])('stores null for an empty address (%j)', (address) => {
    const store = storeWithHouse();

    const outcome = saveProperty(store.access.repositories, {
      propertyId: HOUSE_ID,
      name: 'Haus Muster',
      address,
    });

    expect(outcome).toEqual({ kind: 'saved' });
    expect(store.properties()[0]?.address).toBeNull();
  });

  it('writes nothing when nothing changed, so saving again is safe', () => {
    const store = storeWithHouse();
    const request = { propertyId: HOUSE_ID, name: 'Haus Muster', address: 'Musterweg 1' };

    expect(saveProperty(store.access.repositories, request)).toEqual({ kind: 'saved' });
    expect(saveProperty(store.access.repositories, request)).toEqual({ kind: 'saved' });

    expect(store.writes()).toBe(0);
  });

  it('reports the issue of each field and writes nothing', () => {
    const store = storeWithHouse();

    const outcome = saveProperty(store.access.repositories, {
      propertyId: HOUSE_ID,
      name: ' ',
      address: 'Weg‮1',
    });

    expect(outcome).toEqual({
      kind: 'invalid',
      nameIssue: { field: 'name', code: 'required' },
      addressIssue: { field: 'address', code: 'invalidCharacters', codePoints: [0x202e] },
    });
    expect(store.writes()).toBe(0);
  });

  it.each([
    ['name', { name: '', address: '' }, { field: 'name', code: 'required' }, null],
    [
      'address',
      { name: 'Haus', address: 'x'.repeat(201) },
      null,
      { field: 'address', code: 'tooLong', max: 200, actual: 201 },
    ],
  ])('marks only the %s when only it is refused', (_field, input, nameIssue, addressIssue) => {
    const store = storeWithHouse();

    const outcome = saveProperty(store.access.repositories, { propertyId: HOUSE_ID, ...input });

    expect(outcome).toEqual({ kind: 'invalid', nameIssue, addressIssue });
  });

  it('returns a thrown error as failed and writes nothing', () => {
    const store = storeWithHouse();
    const error = new DatabaseError({
      code: 'write-failed',
      step: 'statement',
      reason: 'error',
      entity: 'property',
    });
    store.queueFailure({ kind: 'throw', error });

    const outcome = saveProperty(store.access.repositories, {
      propertyId: HOUSE_ID,
      name: 'Wohnung',
      address: '',
    });

    expect(outcome).toEqual({ kind: 'failed', error });
    expect(store.properties()[0]).toMatchObject({ name: 'Haus Muster', address: 'Musterweg 1' });
  });

  it('returns failed for a property that is gone', () => {
    const store = storeWithHouse();

    const outcome = saveProperty(store.access.repositories, {
      propertyId: MISSING_ID,
      name: 'Wohnung',
      address: '',
    });

    expect(outcome).toMatchObject({ kind: 'failed', error: expect.any(DatabaseError) });
  });
});

describe('readStoredPropertyEdit', () => {
  it('reads name and address as the form shows them, an empty address for none', () => {
    const read = (address: string | null) =>
      readStoredPropertyEdit(storeWithHouse(address).access.repositories, HOUSE_ID);

    expect(read('Musterweg 1')).toEqual({ name: 'Haus Muster', address: 'Musterweg 1' });
    expect(read(null)).toEqual({ name: 'Haus Muster', address: '' });
  });

  it('answers null if the property is gone or cannot be read', () => {
    const store = storeWithHouse();
    expect(readStoredPropertyEdit(store.access.repositories, MISSING_ID)).toBeNull();

    store.queueReadFailure(new DatabaseError({ code: 'read-failed', entity: 'property' }));
    expect(readStoredPropertyEdit(store.access.repositories, HOUSE_ID)).toBeNull();
  });
});

describe('recheckProperty', () => {
  const typed = { propertyId: HOUSE_ID, name: 'Haus Muster', address: 'Musterweg 1' };

  it('finds the input saved when the stored property holds it', () => {
    expect(recheckProperty(storeWithHouse().access.repositories, typed)).toEqual({
      kind: 'saved',
    });
  });

  it("compares after home-core's cleaning: spaces around the text, a blank address", () => {
    const store = storeWithHouse(null);

    const outcome = recheckProperty(store.access.repositories, {
      propertyId: HOUSE_ID,
      name: '  Haus Muster\n',
      address: ' \n ',
    });

    expect(outcome).toEqual({ kind: 'saved' });
  });

  it.each([
    ['name', { name: 'Wohnung' }],
    ['address', { address: 'Seeweg 2' }],
    ['cleared address', { address: '' }],
  ])('finds the input not saved when the stored %s differs', (_field, change) => {
    const outcome = recheckProperty(storeWithHouse().access.repositories, { ...typed, ...change });

    expect(outcome).toEqual({ kind: 'not-saved' });
  });

  it('finds input that home-core refuses not saved, so saving again shows the issue', () => {
    const outcome = recheckProperty(storeWithHouse().access.repositories, { ...typed, name: ' ' });

    expect(outcome).toEqual({ kind: 'not-saved' });
  });

  it('says that the property is deleted, not that it can be left (#756)', () => {
    const store = storeWithHouse();
    store.trash(HOUSE_ID);

    expect(recheckProperty(store.access.repositories, typed)).toEqual({
      kind: 'failed',
      error: new EntryDeletedError(),
    });
  });

  it('returns a failed read as failed and writes nothing', () => {
    const store = storeWithHouse();
    const error = new DatabaseError({ code: 'read-failed', entity: 'property' });
    store.queueReadFailure(error);

    expect(recheckProperty(store.access.repositories, typed)).toEqual({ kind: 'failed', error });
    expect(store.calls).toHaveLength(0);
  });
});
