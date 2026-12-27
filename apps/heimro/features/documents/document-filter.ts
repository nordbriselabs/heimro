/**
 * The filter of the document list (#471): by kind and by room, each on its own or both together.
 * It lives only as long as the tab does and is never stored.
 */
import type { Document, DocumentKind, EntityId } from '@nordbrise/home-core';

import type { RoomName } from './documents-tab';

/** The documents that belong to no room. An object, so no stored ID can ever equal it. */
export const WITHOUT_ROOM = Object.freeze({ kind: 'without-room' } as const);

/** What to show; `null` filters nothing. */
export interface DocumentFilter {
  readonly kind: DocumentKind | null;
  readonly room: EntityId | typeof WITHOUT_ROOM | null;
}

/** Shows every document. */
export const NO_FILTER: DocumentFilter = Object.freeze({ kind: null, room: null });

/** Whether `filter` can hide a document. */
export function isFiltering(filter: DocumentFilter): boolean {
  return filter.kind !== null || filter.room !== null;
}

/**
 * `filter` without a room that is gone, such as one deleted on another screen meanwhile: its
 * button is gone too, so the user could not see what hides the documents.
 */
export function filterForRooms(filter: DocumentFilter, rooms: readonly RoomName[]): DocumentFilter {
  const { room } = filter;
  if (room === null || room === WITHOUT_ROOM || isAmong(rooms, room)) return filter;
  return { ...filter, room: null };
}

/**
 * The documents `filter` lets through, in their order. "Without a room" also takes a document
 * whose room is not among `rooms`, so every document is found by one of the buttons.
 */
export function filterDocuments(
  documents: readonly Document[],
  filter: DocumentFilter,
  rooms: readonly RoomName[],
): readonly Document[] {
  return documents.filter((document) => {
    if (filter.kind !== null && document.kind !== filter.kind) return false;
    if (filter.room === null) return true;
    if (filter.room === WITHOUT_ROOM) return !isAmong(rooms, document.roomId);
    return document.roomId === filter.room;
  });
}

function isAmong(rooms: readonly RoomName[], id: unknown): boolean {
  return rooms.some((room) => room.id === id);
}
