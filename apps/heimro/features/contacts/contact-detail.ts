/**
 * Reading the contact detail (F9, #473): the Contact with the active Documents and Devices linked
 * to it and what its invoices come to. Pure over the repositories, so the screen only renders the
 * result and the tests need no navigator.
 */
import type { Contact, Document, InvoiceSum } from '@nordbrise/home-core';

import type { Repositories } from '../../services/data-access/guarded-repositories';
import { readDeviceEntries, type DeviceEntry } from '../documents/documents-tab';
import type { FindEntity } from '../objects/route-entity';

/** One part of the page: what was read, or the error, which the screen explains in its place. */
export type PartRead<Value> =
  | { readonly kind: 'read'; readonly value: Value }
  | { readonly kind: 'failed'; readonly error: unknown };

/** The linked Documents with the sum over the invoices among them. */
export interface LinkedDocuments {
  /** Newest first by date, those without a date last, as the repository orders them. */
  readonly documents: readonly Document[];
  /** Null without any invoice. */
  readonly invoices: LinkedInvoices | null;
}

/** What the invoices come to. */
export interface LinkedInvoices extends InvoiceSum {
  /** How many invoices are in `totalCents`. */
  readonly withAmount: number;
}

/** A Contact with everything its page shows. */
export interface ContactDetail {
  readonly contact: Contact;
  readonly documents: PartRead<LinkedDocuments>;
  /** By name. */
  readonly devices: PartRead<readonly DeviceEntry[]>;
}

/**
 * Reads the active Contact `id` with what is linked to it in every Property. Null if there is no
 * active one. Documents or Devices that cannot be read, such as one of a kind this version does
 * not know, come back as `failed`, so the phone number stays within reach.
 */
export const findContactDetail: FindEntity<ContactDetail> = (repositories, id) => {
  const contact = repositories.contact.findById(id);
  if (contact === null) return null;
  return {
    contact,
    documents: readPart(() => readLinkedDocuments(repositories, contact)),
    devices: readPart(() =>
      readDeviceEntries(repositories, repositories.device.listByContact(contact.id)),
    ),
  };
};

function readPart<Value>(read: () => Value): PartRead<Value> {
  try {
    return { kind: 'read', value: read() };
  } catch (error: unknown) {
    return { kind: 'failed', error };
  }
}

function readLinkedDocuments(repositories: Repositories, contact: Contact): LinkedDocuments {
  const documents = repositories.document.listByContact(contact.id);
  const count = documents.filter(({ kind }) => kind === 'invoice').length;
  if (count === 0) return { documents, invoices: null };
  const sum = repositories.document.sumInvoicesByContact(contact.id);
  return { documents, invoices: { ...sum, withAmount: count - sum.withoutAmount } };
}
