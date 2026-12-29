/**
 * "Neuer Kontakt" and "Neues Gerät" from another form (#474, #475): that form opens the form for a
 * new entity on top of itself and gets the stored one back. Expo Router hands no result back to the
 * screen below, so the two meet here, by an ID in the route. Kept in memory only: after a restart
 * the form that asked is gone as well, and an unknown ID, such as from a link, delivers to nobody.
 */
import type { EntityId } from '@nordbrise/home-core';
import { useEffect, useRef } from 'react';

import type { RouteParam } from '../objects/route-entity';
import { useOpenOnce } from './use-open-once';

/** Opens the form for a new entity of the Property with `requestId` in its route. */
type OpenForm = (params: {
  readonly propertyId: EntityId;
  readonly requestId: string;
  readonly roomId?: EntityId;
}) => void;

/** One kind of request; see `newEntityRequest`. */
export interface NewEntityRequest<Entity> {
  /**
   * For the form that asks: the returned function opens the form for a new entity of the Property
   * `propertyId`, which starts with the Room `roomId` if there is one. `onCreated` gets the entity
   * once it is stored, right before its screen goes back; it is not called if the user leaves
   * without saving. Until the form has the focus again, further calls do nothing, so a double tap
   * opens one form.
   */
  readonly useRequest: (
    propertyId: EntityId,
    onCreated: (entity: Entity) => void,
    roomId?: EntityId | null,
  ) => () => void;
  /** Hands `entity` to the form that made the request `requestId`, at most once. */
  readonly deliver: (requestId: RouteParam, entity: Entity) => void;
}

/**
 * The requests for one kind of entity. Each kind has its own, so a device made for a document can
 * ask for a contact in between.
 */
export function newEntityRequest<Entity>(openForm: OpenForm): NewEntityRequest<Entity> {
  /** By request; one per form that asks, as the Home and the Documents tab can each have one. */
  const waiting = new Map<string, (entity: Entity) => void>();
  let issued = 0;
  return {
    useRequest: (propertyId, onCreated, roomId = null) => {
      const own = useRef('');
      useEffect(() => () => void waiting.delete(own.current), []);
      return useOpenOnce(() => {
        // An earlier request of this form is over: the user came back without saving.
        waiting.delete(own.current);
        issued += 1;
        own.current = String(issued);
        waiting.set(own.current, onCreated);
        openForm({
          propertyId,
          requestId: own.current,
          ...(roomId === null ? {} : { roomId }),
        });
      });
    },
    deliver: (requestId, entity) => {
      if (typeof requestId !== 'string') return;
      const onCreated = waiting.get(requestId);
      waiting.delete(requestId);
      onCreated?.(entity);
    },
  };
}
