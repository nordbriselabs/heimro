/**
 * Reading the page of a document (F5, #475): the Document with the Room, the Device and the Contact
 * it is linked to. Pure over the repositories, so the screen only renders the result.
 */
import type { Contact, Device, Document } from '@nordbrise/home-core';

import { readPart, type PartRead } from '../objects/part-read';
import type { FindEntity } from '../objects/route-entity';
import { readRoom, type RoomName } from './documents-tab';

/** A Document with everything its page shows. */
export interface DocumentDetail {
  readonly document: Document;
  /** Each null for none, and for one in the trash: the link stays, but no page can open. */
  readonly room: PartRead<RoomName | null>;
  readonly device: PartRead<Device | null>;
  readonly contact: PartRead<Contact | null>;
}

/**
 * Reads the active Document `id` with what it is linked to. Null if there is no active one. A part
 * that cannot be read comes back as `failed`, so the rest of the page stays within reach.
 */
export const findDocumentDetail: FindEntity<DocumentDetail> = (repositories, id) => {
  const document = repositories.document.findById(id);
  if (document === null) return null;
  const { propertyId, roomId, deviceId, contactId } = document;
  return {
    document,
    room: readPart(() => (roomId === null ? null : readRoom(repositories, propertyId, roomId))),
    device: readPart(() => (deviceId === null ? null : repositories.device.findById(deviceId))),
    contact: readPart(() => (contactId === null ? null : repositories.contact.findById(contactId))),
  };
};
