import { describe, expect, it } from '@jest/globals';
import { DatabaseError, type Document } from '@nordbrise/home-core';

import {
  documentFormInput,
  recheckDocument,
  saveDocument,
  typedValueIssue,
  type DocumentFormInput,
} from '../../../features/documents/save-document';
import { EntryDeletedError } from '../../../services/data-access/entry-deleted';
import { fakeDocumentStore } from '../../../test-support/fake-document-store';
import { syntheticDocument, syntheticProperty } from '../../../test-support/fake-read-access';

const HOUSE_ID = '01900000-0000-7000-8000-0000000000a1';
const DOCUMENT_ID = '01900000-0000-7000-8000-0000000000f1';
const INVOICE = syntheticDocument(DOCUMENT_ID, HOUSE_ID, {
  title: 'Rechnung Therme',
  kind: 'invoice',
  vendor: 'Muster GmbH',
  date: '2026-05-01',
  amountCents: 123456,
  warrantyUntil: '2028-05-01',
});
const LINKED = {
  ...INVOICE,
  roomId: 'room',
  deviceId: 'device',
  contactId: 'contact',
};
const COMMIT_FAILED = new DatabaseError({
  code: 'write-failed',
  step: 'commit',
  reason: 'error',
  entity: null,
});

const newStore = (document: Document = INVOICE) =>
  fakeDocumentStore({
    properties: [syntheticProperty(HOUSE_ID, 'Haus')],
    documents: [document],
  });

/** Saves the form of `document` after changing `input`. */
function save(input: Partial<DocumentFormInput>, document: Document = INVOICE) {
  const store = newStore(document);
  const outcome = saveDocument(store.access.repositories, DOCUMENT_ID, {
    ...documentFormInput(document),
    ...input,
  });
  return { outcome, stored: store.documents()[0], patches: store.patches() };
}

describe('saveDocument', () => {
  it('stores every field, cleaned, the amount in cents and the days as calendar days', () => {
    const { outcome, stored } = save({
      title: ' Wartung ',
      kind: 'contract',
      vendor: ' ',
      date: '3.2.2027',
      amountCents: '1.000,5',
      warrantyUntil: '',
    });

    expect(outcome).toEqual({ kind: 'saved' });
    expect(stored).toEqual({
      ...INVOICE,
      title: 'Wartung',
      kind: 'contract',
      vendor: null,
      date: '2027-02-03',
      amountCents: 100050,
      warrantyUntil: null,
    });
  });

  it('hands over only what changed, so links and every other field stay', () => {
    const { outcome, stored, patches } = save({ title: 'Neu' }, LINKED);

    expect(outcome).toEqual({ kind: 'saved' });
    expect(patches).toEqual([{ title: 'Neu' }]);
    expect(stored).toEqual({ ...LINKED, title: 'Neu' });
  });

  it('never changes the vendor while a contact is linked: the text comes from the contact', () => {
    const { stored, patches } = save({ vendor: 'Anders', title: 'Neu' }, LINKED);

    expect(patches).toEqual([{ title: 'Neu' }]);
    expect(stored?.vendor).toBe('Muster GmbH');
  });

  it.each<Partial<Document>>([
    { date: '2026-05-01', warrantyUntil: '2020-01-01' },
    { date: '2026-02-31' },
    { amountCents: 100_000_000_001 },
  ])('changes the title of a document whose other values today’s rules refuse: %j', (odd) => {
    // Only a restored backup can hold them; they must not block another change.
    const document = { ...INVOICE, ...odd };

    const { outcome, stored } = save({ title: 'Neu' }, document);

    expect(outcome).toEqual({ kind: 'saved' });
    expect(stored).toEqual({ ...document, title: 'Neu' });
  });

  it('reports what cannot be read together with every other issue and writes nothing', () => {
    const { outcome, stored, patches } = save({
      title: '',
      date: '3.2.27',
      amountCents: '1.234',
      warrantyUntil: 'bald',
    });

    expect(outcome).toMatchObject({
      kind: 'invalid',
      issues: {
        title: { code: 'required' },
        date: { code: 'shortYear' },
        amountCents: { code: 'ambiguous' },
        warrantyUntil: { code: 'unreadable' },
      },
    });
    expect(patches).toEqual([]);
    expect(stored).toEqual(INVOICE);
    expect(save({ amountCents: 'viel' }).outcome).toEqual({
      kind: 'invalid',
      issues: { amountCents: { code: 'unreadable' } },
    });
  });

  it('refuses a warranty that ends before the stored date', () => {
    const { outcome, stored } = save({ warrantyUntil: '30.4.2026' });

    expect(outcome).toMatchObject({
      kind: 'invalid',
      issues: { warrantyUntil: { code: 'beforeDay' } },
    });
    expect(stored).toEqual(INVOICE);
  });

  it.each<[string, Partial<DocumentFormInput>]>([
    ['a missing title', { title: '' }],
    ['an unreadable amount', { amountCents: 'viel' }],
  ])('names a warranty before the stored date together with %s', (_case, other) => {
    const refused = { kind: 'invalid', issues: { warrantyUntil: { code: 'beforeDay' } } };

    expect(save({ warrantyUntil: '30.4.2026', ...other }).outcome).toMatchObject(refused);
    expect(save({ date: '2.5.2028', ...other }).outcome).toMatchObject(refused);
    // Stored like this and not touched, it is no reason to refuse.
    const odd = { ...INVOICE, warrantyUntil: '2020-01-01' };
    expect(save(other, odd).outcome).not.toMatchObject(refused);
  });

  it('removes the contact and keeps its name as a text, or stores what was typed instead', () => {
    const removed = save({ contactId: null }, LINKED);
    expect(removed.patches).toEqual([{ contactId: null }]);
    expect(removed.stored).toEqual({ ...LINKED, contactId: null });

    const typed = save({ contactId: null, vendor: 'Muster & Co.' }, LINKED);
    expect(typed.stored).toEqual({ ...LINKED, contactId: null, vendor: 'Muster & Co.' });
  });

  it('hands over a new contact without a vendor, which comes from the contact', () => {
    const store = newStore();
    store.queueFailure({ kind: 'throw', error: COMMIT_FAILED });

    saveDocument(store.access.repositories, DOCUMENT_ID, {
      ...documentFormInput(INVOICE),
      contactId: 'contact',
      vendor: 'Neue Firma',
    });

    expect(store.patches()).toEqual([{ contactId: 'contact' }]);
  });

  it.each<[DatabaseError['detail'], object]>([
    [
      { code: 'assignment-mismatch', entity: 'document', column: 'room_id' },
      { kind: 'invalid', issues: { roomId: { code: 'otherRoom' } } },
    ],
    [
      { code: 'entity-deleted', entity: 'room', id: 'r' },
      { kind: 'invalid', issues: { roomId: { code: 'gone' } } },
    ],
    [
      { code: 'entity-deleted', entity: 'floor', id: 'f' },
      { kind: 'invalid', issues: { roomId: { code: 'gone' } } },
    ],
    [
      { code: 'entity-not-found', entity: 'device', id: 'd' },
      { kind: 'invalid', issues: { deviceId: { code: 'gone' } } },
    ],
    [
      { code: 'entity-deleted', entity: 'contact', id: 'c' },
      { kind: 'invalid', issues: { contactId: { code: 'gone' } } },
    ],
    [{ code: 'entity-deleted', entity: 'document', id: 'x' }, { kind: 'gone' }],
    [{ code: 'entity-deleted', entity: 'property', id: 'p' }, { kind: 'gone' }],
    [{ code: 'entity-deleted', entity: 'wall', id: 'w' }, { kind: 'failed' }],
    // A room or device of another home is never offered.
    [
      { code: 'assignment-mismatch', entity: 'document', column: 'property_id' },
      { kind: 'failed' },
    ],
  ])('maps %j', (detail, outcome) => {
    const store = newStore();
    store.queueFailure({ kind: 'throw', error: new DatabaseError(detail) });

    expect(
      saveDocument(store.access.repositories, DOCUMENT_ID, {
        ...documentFormInput(INVOICE),
        title: 'Neu',
      }),
    ).toMatchObject(outcome);
    expect(store.documents()).toEqual([INVOICE]);
  });

  it('says that the document is gone', () => {
    const store = newStore();
    store.remove(DOCUMENT_ID);

    expect(
      saveDocument(store.access.repositories, DOCUMENT_ID, documentFormInput(INVOICE)),
    ).toEqual({ kind: 'gone' });
  });

  it('stores what the form shows also after a try that landed although it failed', () => {
    const store = newStore();
    const input = documentFormInput(INVOICE);
    store.queueFailure({ kind: 'landThenFail', error: COMMIT_FAILED });
    const first = { ...input, title: 'Neu', amountCents: '5' };
    expect(saveDocument(store.access.repositories, DOCUMENT_ID, first)).toEqual({
      kind: 'failed',
      error: COMMIT_FAILED,
    });

    // The title is back to what the form started with, but no longer to what is stored.
    saveDocument(store.access.repositories, DOCUMENT_ID, { ...first, title: input.title });

    expect(store.documents()).toEqual([{ ...INVOICE, amountCents: 500 }]);
  });
});

describe('recheckDocument', () => {
  const recheck = (input: Partial<DocumentFormInput>) =>
    recheckDocument(newStore().access.repositories, DOCUMENT_ID, {
      ...documentFormInput(INVOICE),
      ...input,
    }).kind;

  it('compares the stored document with the cleaned input', () => {
    expect(recheck({})).toBe('saved');
    expect(recheck({ title: ' Rechnung Therme ', amountCents: '1.234,56 €' })).toBe('saved');
    expect(recheck({ date: '1.5.2026' })).toBe('saved');
    expect(recheck({ title: 'Neu' })).toBe('not-saved');
    expect(recheck({ amountCents: '' })).toBe('not-saved');
    // Changed to something refused after the try: never stored.
    expect(recheck({ title: '' })).toBe('not-saved');
    expect(recheck({ amountCents: '1.234' })).toBe('not-saved');
    expect(recheck({ roomId: 'room' })).toBe('not-saved');
    expect(recheck({ contactId: 'contact' })).toBe('not-saved');
  });

  it('says that the document is deleted, not that it is not saved, and hands over a failed read', () => {
    const store = newStore();
    const input = documentFormInput(INVOICE);
    store.remove(DOCUMENT_ID);
    expect(recheckDocument(store.access.repositories, DOCUMENT_ID, input)).toEqual({
      kind: 'failed',
      error: expect.any(EntryDeletedError),
    });

    store.failReads(COMMIT_FAILED);
    expect(recheckDocument(store.access.repositories, DOCUMENT_ID, input)).toEqual({
      kind: 'failed',
      error: COMMIT_FAILED,
    });
  });
});

describe('typedValueIssue', () => {
  const issue = (field: Parameters<typeof typedValueIssue>[0], input: Partial<DocumentFormInput>) =>
    typedValueIssue(field, { ...documentFormInput(INVOICE), ...input })?.code ?? null;

  it('checks a day or amount alone', () => {
    expect(issue('date', {})).toBeNull();
    expect(issue('date', { date: '30.2.2026' })).toBe('invalidDay');
    expect(issue('amountCents', { amountCents: '12.50' })).toBe('ambiguous');
    expect(issue('amountCents', { amountCents: '9999999999' })).toBe('outOfRange');
    expect(issue('amountCents', { amountCents: '' })).toBeNull();
  });

  it('compares the end of the warranty with the date, on the warranty', () => {
    expect(issue('warrantyUntil', { warrantyUntil: '30.4.2026' })).toBe('beforeDay');
    expect(issue('date', { warrantyUntil: '30.4.2026' })).toBeNull();
    // The same day is fine, and an unreadable date is that field's issue.
    expect(issue('warrantyUntil', { warrantyUntil: '1.5.2026' })).toBeNull();
    expect(issue('warrantyUntil', { date: 'gestern' })).toBeNull();
  });
});
