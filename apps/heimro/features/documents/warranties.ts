/**
 * Reading the warranties of the home (#480): every active document with an end of its warranty, of
 * whatever kind, with the device and room it belongs to. Pure over the data access, as
 * `documents-tab.ts`; `warranty-groups.ts` sorts them into groups.
 */
import type { EntityId } from '@nordbrise/home-core';

import type { DataAccess } from '../../services/data-access/data-access';
import { readHome, readRooms, type HomeProblem, type RoomName } from './documents-tab';
import type { WarrantyEnd } from './warranty-groups';

/** The warranty a document proves. */
export interface Warranty extends WarrantyEnd {
  /** The document's. */
  readonly id: EntityId;
  /** The name of the linked device; null for none, and for one in the trash. */
  readonly device: string | null;
  /** Null for none, and for one in the trash. */
  readonly room: RoomName | null;
}

/** The outcome of reading them, discriminated by `kind`. */
export type WarrantiesLoad =
  { readonly kind: 'warranties'; readonly warranties: readonly Warranty[] } | HomeProblem;

/** Reads the warranties of the property the app shows. */
export function loadWarranties(access: DataAccess): WarrantiesLoad {
  return readHome(access, (repositories, { id: propertyId }) => {
    const devices = repositories.device.listByProperty(propertyId);
    const rooms = readRooms(repositories, propertyId);
    const warranties = repositories.document
      .listByProperty(propertyId)
      .flatMap(({ id, title, warrantyUntil, deviceId, roomId }): readonly Warranty[] => {
        if (warrantyUntil === null) return [];
        const device = devices.find((found) => found.id === deviceId)?.name ?? null;
        const room = rooms.find((found) => found.id === roomId) ?? null;
        return [{ id, title, until: warrantyUntil, device, room }];
      });
    return { kind: 'warranties' as const, warranties };
  });
}
