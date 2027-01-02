import { describe, expect, it } from '@jest/globals';
import { DatabaseError } from '@nordbrise/home-core';

import {
  readStoredInput,
  recheckContact,
  saveContact,
  type ContactFormInput,
  type ContactTarget,
} from '../../../features/contacts/save-contact';
import { EntryDeletedError } from '../../../services/data-access/entry-deleted';
import { fakeContactStore } from '../../../test-support/fake-contact-store';
import { syntheticContact, syntheticProperty } from '../../../test-support/fake-read-access';

const HOUSE_ID = '01900000-0000-7000-8000-0000000000a1';
const CONTACT_ID = '01900000-0000-7000-8000-0000000000c1';
const NEW: ContactTarget = { kind: 'new', id: CONTACT_ID, propertyId: HOUSE_ID };
const STORED: ContactTarget = { kind: 'stored', id: CONTACT_ID };
const INPUT: ContactFormInput = {
  name: ' Muster GmbH ',
  company: '',
  trade: 'heating',
  phone: '030 23125000',
  email: '',
  website: ' ',
  note: '',
};
const COMMIT_FAILED = new DatabaseError({
  code: 'write-failed',
  step: 'commit',
  reason: 'error',
  entity: null,
});

const emptyStore = () => fakeContactStore({ properties: [syntheticProperty(HOUSE_ID, 'Haus')] });

describe('saveContact', () => {
  it('stores a new contact for its home, cleaned, and returns it', () => {
    const store = emptyStore();

    const outcome = saveContact(store.access.repositories, NEW, INPUT);

    expect(outcome).toEqual({ kind: 'saved', contact: store.contacts()[0] });
    expect(store.contacts()).toMatchObject([
      { id: CONTACT_ID, propertyId: HOUSE_ID, name: 'Muster GmbH', company: null, website: null },
    ]);
  });

  it('reports the missing trade with every other issue, without asking the repository', () => {
    const store = emptyStore();
    const input = { ...INPUT, name: ' ', phone: '1'.repeat(81), trade: null };

    expect(saveContact(store.access.repositories, NEW, input)).toMatchObject({
      kind: 'invalid',
      issues: {
        name: { code: 'required' },
        trade: { code: 'required' },
        phone: { code: 'tooLong', max: 80 },
      },
    });
    expect(store.writeCalls()).toBe(0);
  });

  it('puts changed input into the contact an earlier try of the same form had stored', () => {
    const store = emptyStore();
    store.queueFailure({ kind: 'landThenFail', error: COMMIT_FAILED });
    saveContact(store.access.repositories, NEW, INPUT);

    const outcome = saveContact(store.access.repositories, NEW, { ...INPUT, note: 'Neu' });

    expect(outcome.kind).toBe('saved');
    expect(store.contacts()).toHaveLength(1);
    expect(store.contacts()[0]?.note).toBe('Neu');
  });

  it('hands over any other error', () => {
    const store = emptyStore();
    store.queueFailure({ kind: 'throw', error: COMMIT_FAILED });

    expect(saveContact(store.access.repositories, NEW, INPUT)).toEqual({
      kind: 'failed',
      error: COMMIT_FAILED,
    });
  });
});

describe('readStoredInput', () => {
  it('gives what is stored as the form shows it, and an empty form for a new contact', () => {
    const store = emptyStore();
    const { repositories } = store.access;
    const empty = { name: '', company: '', trade: null, phone: '', email: '', website: '' };
    expect(readStoredInput(repositories, NEW)).toEqual({ ...empty, note: '' });

    saveContact(repositories, NEW, INPUT);

    const shown = { ...INPUT, name: 'Muster GmbH', website: '' };
    expect(readStoredInput(repositories, NEW)).toEqual(shown);
    expect(readStoredInput(repositories, STORED)).toEqual(shown);
  });

  it('gives null if a stored contact is gone or the read fails', () => {
    const store = emptyStore();
    expect(readStoredInput(store.access.repositories, STORED)).toBeNull();

    store.queueReadFailure(COMMIT_FAILED);
    expect(readStoredInput(store.access.repositories, NEW)).toBeNull();
  });
});

describe('recheckContact', () => {
  const recheck = (target: ContactTarget, { stored = true, input = INPUT } = {}): string => {
    const contact = syntheticContact(CONTACT_ID, 'Muster GmbH', {
      propertyId: HOUSE_ID,
      trade: 'heating',
      phone: '030 23125000',
    });
    const store = fakeContactStore({
      properties: [syntheticProperty(HOUSE_ID, 'Haus')],
      contacts: stored ? [contact] : [],
    });
    return recheckContact(store.access.repositories, target, input).kind;
  };

  it('compares the stored contact with the cleaned input', () => {
    expect(recheck(NEW)).toBe('saved');
    expect(recheck(STORED)).toBe('saved');
    expect(recheck(NEW, { input: { ...INPUT, note: 'Neu' } })).toBe('not-saved');
    // Changed to something refused after the try: never stored.
    expect(recheck(STORED, { input: { ...INPUT, name: '' } })).toBe('not-saved');
    expect(recheck(STORED, { input: { ...INPUT, trade: null } })).toBe('not-saved');
  });

  it('offers to save a contact that is not there only if it is new', () => {
    expect(recheck(NEW, { stored: false })).toBe('not-saved');
    expect(recheck(STORED, { stored: false })).toBe('failed');
  });

  it('says that the home of a new contact is deleted, not that it can be left (#760)', () => {
    const store = emptyStore();
    store.removeProperty(HOUSE_ID);

    expect(recheckContact(store.access.repositories, NEW, INPUT)).toMatchObject({
      kind: 'failed',
      error: { code: 'parentDeleted', parent: 'property' },
    });
  });

  it('says that a new contact is in the trash, instead of offering a save that cannot work', () => {
    const store = emptyStore();
    const { repositories } = store.access;
    store.queueFailure({ kind: 'landThenFail', error: COMMIT_FAILED });
    saveContact(repositories, NEW, INPUT);
    store.removeContact(CONTACT_ID);
    const changed = { ...INPUT, note: 'Neu' };

    expect(recheckContact(repositories, NEW, changed)).toEqual({
      kind: 'failed',
      error: expect.any(EntryDeletedError),
    });
    expect(saveContact(repositories, NEW, changed)).toEqual({
      kind: 'failed',
      error: new DatabaseError({ code: 'entity-deleted', entity: 'contact', id: CONTACT_ID }),
    });

    store.restoreContact(CONTACT_ID);
    expect(recheckContact(repositories, NEW, changed)).toEqual({ kind: 'not-saved' });
    expect(saveContact(repositories, NEW, changed).kind).toBe('saved');
    expect(store.contacts()).toMatchObject([{ id: CONTACT_ID, note: 'Neu' }]);
  });

  it('says that a stored contact is deleted, in the trash or for good (#763)', () => {
    const store = emptyStore();
    const { repositories } = store.access;
    const deleted = { kind: 'failed', error: expect.any(EntryDeletedError) };
    saveContact(repositories, NEW, INPUT);
    store.removeContact(CONTACT_ID);
    expect(recheckContact(repositories, STORED, INPUT)).toEqual(deleted);

    store.purgeContact(CONTACT_ID);
    expect(recheckContact(repositories, STORED, INPUT)).toEqual(deleted);
  });

  it('hands over a failed read', () => {
    const store = emptyStore();
    store.queueReadFailure(COMMIT_FAILED);

    expect(recheckContact(store.access.repositories, NEW, INPUT)).toEqual({
      kind: 'failed',
      error: COMMIT_FAILED,
    });
  });
});
