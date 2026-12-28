/**
 * What the form of a new document (#476) starts with, and what is checked before anything is
 * written: every value by `home-core`'s own rules, and the links against what the form offers, so a
 * contact deleted meanwhile costs no file. Pure; the save itself is `save-new-document.ts`, whose
 * `create` checks the links again in its transaction.
 */
import { checkDocumentPatch } from '@nordbrise/home-core';

import type { NewDocumentDetails } from '../../services/documents/save-new-document';
import type { DocumentLinkChoices } from './link-choices';
import {
  DOCUMENT_FIELDS,
  issuesByField,
  readFields,
  type DocumentFormInput,
  type DocumentIssue,
  type DocumentIssues,
  type DocumentLinkField,
} from './save-document';

/** Nothing filled in; the kind is the one `home-core` stores without a choice. */
export const EMPTY_DOCUMENT_INPUT: DocumentFormInput = Object.freeze({
  title: '',
  kind: 'other',
  vendor: '',
  date: '',
  amountCents: '',
  warrantyUntil: '',
  contactId: null,
  roomId: null,
  deviceId: null,
});

/** `input` as the save takes it, or every field that has to be put right first. */
export type NewDocumentRead =
  | { readonly ok: true; readonly details: NewDocumentDetails }
  | { readonly ok: false; readonly issues: DocumentIssues };

/** Reads every field of `input`. A linked contact brings its own name, so none is given with it. */
export function readNewDocument(input: DocumentFormInput): NewDocumentRead {
  const fields = DOCUMENT_FIELDS.filter((field) => field !== 'vendor' || input.contactId === null);
  const { change, issues } = readFields(input, fields);
  const checked = checkDocumentPatch(change);
  const refused = { ...(checked.ok ? {} : issuesByField(checked.error.issues)), ...issues };
  return Object.keys(refused).length > 0
    ? { ok: false, issues: refused }
    : { ok: true, details: { ...change, title: input.title } };
}

/**
 * The chosen links that cannot be stored as `links` has them now: a contact, room or device that is
 * gone, or a room that is not the one of the device. A list that could not be read says nothing.
 */
export function linkIssues(
  input: DocumentFormInput,
  { choices: { contacts, rooms }, devices }: Pick<DocumentLinkChoices, 'choices' | 'devices'>,
): DocumentIssues {
  const issues: Partial<Record<DocumentLinkField, DocumentIssue>> = {};
  const { contactId, roomId, deviceId } = input;
  if (contacts.kind === 'read' && contactId !== null) {
    if (!contacts.entries.some(({ id }) => id === contactId)) issues.contactId = { code: 'gone' };
  }
  if (devices.kind === 'read' && deviceId !== null) {
    const chosen = devices.entries.find(({ device }) => device.id === deviceId);
    if (chosen === undefined) issues.deviceId = { code: 'gone' };
    else if (chosen.device.roomId !== roomId) issues.roomId = { code: 'otherRoom' };
  }
  if (rooms.kind === 'read' && roomId !== null) {
    const isThere = rooms.entries.some((floor) => floor.rooms.some(({ id }) => id === roomId));
    if (!isThere) issues.roomId = { code: 'gone' };
  }
  return issues;
}
