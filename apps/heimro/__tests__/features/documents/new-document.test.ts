// What the form of a new document checks before anything is written (#476). Synthetic data only.
import { describe, expect, it } from '@jest/globals';
import { DatabaseError } from '@nordbrise/home-core';

import type { DocumentLinkChoices } from '../../../features/documents/link-choices';
import {
  EMPTY_DOCUMENT_INPUT,
  linkIssues,
  readNewDocument,
} from '../../../features/documents/new-document';
import type { DocumentFormInput } from '../../../features/documents/save-document';
import {
  syntheticContact,
  syntheticDevice,
  syntheticRoom,
} from '../../../test-support/fake-read-access';

const input = (over: Partial<DocumentFormInput>): DocumentFormInput => ({
  ...EMPTY_DOCUMENT_INPUT,
  title: 'Rechnung Therme',
  ...over,
});

describe('readNewDocument', () => {
  it('needs the title alone', () => {
    expect(readNewDocument(input({}))).toEqual({
      ok: true,
      details: {
        title: 'Rechnung Therme',
        kind: 'other',
        vendor: '',
        date: null,
        amountCents: null,
        warrantyUntil: null,
        contactId: null,
        roomId: null,
        deviceId: null,
      },
    });
  });

  it('reads the typed days and the amount', () => {
    const read = readNewDocument(
      input({
        kind: 'invoice',
        date: '2.3.2026',
        amountCents: '1.234,56',
        warrantyUntil: '2.3.2028',
      }),
    );

    expect(read).toMatchObject({
      ok: true,
      details: {
        kind: 'invoice',
        date: '2026-03-02',
        amountCents: 123_456,
        warrantyUntil: '2028-03-02',
      },
    });
  });

  it('gives no vendor next to a contact, which brings its own name', () => {
    const read = readNewDocument(input({ contactId: 'k1', vendor: 'Muster GmbH' }));

    expect(read).toMatchObject({ ok: true, details: { contactId: 'k1' } });
    expect(read.ok ? read.details : null).not.toHaveProperty('vendor');
  });

  it('names every refused field at once, unreadable or against a rule', () => {
    expect(readNewDocument(input({ title: ' ', amountCents: 'viel' }))).toMatchObject({
      ok: false,
      issues: { title: { code: 'required' }, amountCents: { code: 'unreadable' } },
    });
    expect(readNewDocument(input({ date: '2.3.2026', warrantyUntil: '1.3.2026' }))).toMatchObject({
      ok: false,
      issues: { warrantyUntil: { code: 'beforeDay' } },
    });
  });
});

describe('linkIssues', () => {
  const links: Pick<DocumentLinkChoices, 'choices' | 'devices'> = {
    choices: {
      contacts: { kind: 'read', entries: [syntheticContact('k1', 'Erika Beispiel')] },
      rooms: {
        kind: 'read',
        entries: [
          { floor: 'Keller', rooms: [syntheticRoom('r1', 'Heizraum', 'f1')] },
          { floor: 'Oben', rooms: [syntheticRoom('r2', 'Bad', 'f2')] },
        ],
      },
    },
    devices: {
      kind: 'read',
      entries: [{ device: syntheticDevice('g1', 'h1', 'Therme', 'r1'), room: null }],
    },
  };
  const GONE = { code: 'gone' };

  it.each([
    ['nothing chosen', {}, {}],
    ['what is there', { contactId: 'k1', roomId: 'r1', deviceId: 'g1' }, {}],
    ['a room of the second floor', { roomId: 'r2' }, {}],
    ['a contact that is gone', { contactId: 'k9' }, { contactId: GONE }],
    ['a room that is gone', { roomId: 'r9' }, { roomId: GONE }],
    ['a device that is gone', { deviceId: 'g9', roomId: 'r1' }, { deviceId: GONE }],
    ['another room', { deviceId: 'g1', roomId: 'r2' }, { roomId: { code: 'otherRoom' } }],
    ['no room next to a device in one', { deviceId: 'g1' }, { roomId: { code: 'otherRoom' } }],
    ['a gone room next to a device', { deviceId: 'g1', roomId: 'r9' }, { roomId: GONE }],
  ])('for %s', (_name, chosen, issues) => {
    expect(linkIssues(input(chosen), links)).toEqual(issues);
  });

  it('says nothing about lists that could not be read', () => {
    const failed = {
      kind: 'failed',
      error: new DatabaseError({ code: 'read-failed', entity: 'room' }),
    } as const;
    const chosen = input({ contactId: 'k9', roomId: 'r9', deviceId: 'g9' });

    expect(
      linkIssues(chosen, { choices: { contacts: failed, rooms: failed }, devices: failed }),
    ).toEqual({});
  });
});
