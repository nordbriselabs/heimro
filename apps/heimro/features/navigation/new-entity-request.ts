/**
 * "Neuer Kontakt" and "Neues Gerät" from another form (#474, #475): that form opens the form for a
 * new entity on top of itself and gets the stored one back. Expo Router hands no result back to the
 * screen below, so the two meet here, by an ID in the route. Kept in memory only: after a restart
 * the form that asked is gone as well, and an unknown ID, such as from a link, delivers to nobody.
 */
import type { EntityId } from '@nordbrise/home-core';

import type { RouteParam } from '../objects/route-entity';
import { useOpenOnce } from './use-open-once';

/** Opens the form for a new entity of the Property with `requestId` in its route. */
type OpenForm = (params: { readonly propertyId: EntityId; readonly requestId: string }) => void;

/** One kind of request; see `newEntityRequest`. */
export interface NewEntityRequest<Entity> {
  /**
   * For the form that asks: the returned function opens the form for a new entity of the Property
   * `propertyId`. `onCreated` gets the entity once it is stored, right before its screen goes back;
   * it is not called if the user leaves without saving. Until the form has the focus again, further
   * calls do nothing, so a double tap opens one form.
   */
  readonly useRequest: (propertyId: EntityId, onCreated: (entity: Entity) => void) => () => void;
  /** Hands `entity` to the form that made the request `requestId`, at most once. */
  readonly deliver: (requestId: RouteParam, entity: Entity) => void;
}

/**
 * The requests for one kind of entity. Each kind has its own, so a device made for a document can
 * ask for a contact in between.
 */
export function newEntityRequest<Entity>(openForm: OpenForm): NewEntityRequest<Entity> {
  /** Only one form can be waiting: the form for the new entity lies on top of it. */
  let waiting: { readonly id: string; readonly onCreated: (entity: Entity) => void } | null = null;
  let issued = 0;
  return {
    useRequest: (propertyId, onCreated) =>
      useOpenOnce(() => {
        issued += 1;
        waiting = { id: String(issued), onCreated };
        openForm({ propertyId, requestId: waiting.id });
      }),
    deliver: (requestId, entity) => {
      if (waiting === null || waiting.id !== requestId) return;
      const { onCreated } = waiting;
      waiting = null;
      onCreated(entity);
    },
  };
}
