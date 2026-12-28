/**
 * "Neuer Kontakt" from another form (#474): that form opens "Kontakt anlegen" on top of itself and
 * gets the stored contact back. Expo Router hands no result back to the screen below, so the two
 * meet here, by an ID in the route. Kept in memory only: after a restart the form that asked is
 * gone as well, and an unknown ID, such as from a link, delivers to nobody.
 */
import type { Contact, EntityId } from '@nordbrise/home-core';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useRef } from 'react';

import type { RouteParam } from '../objects/route-entity';

/** Only one form can be waiting: "Kontakt anlegen" lies on top of it. */
let waiting: { readonly id: string; readonly onCreated: (contact: Contact) => void } | null = null;
let issued = 0;

/**
 * For the form that asks: the returned function opens "Kontakt anlegen" for the Property
 * `propertyId`. `onCreated` gets the contact once it is stored, right before its screen goes back;
 * it is not called if the user leaves without saving. Until the form has the focus again, further
 * calls do nothing, so a double tap opens one form.
 */
export function useNewContactRequest(
  propertyId: EntityId,
  onCreated: (contact: Contact) => void,
): () => void {
  // A ref, not state: the second tap can come before the next render.
  const opened = useRef(false);
  useFocusEffect(
    useCallback(() => {
      opened.current = false;
    }, []),
  );
  return () => {
    if (opened.current) return;
    issued += 1;
    waiting = { id: String(issued), onCreated };
    router.push({
      pathname: '/documents/contact/new',
      params: { propertyId, requestId: waiting.id },
    });
    opened.current = true;
  };
}

/** Hands `contact` to the form that made the request `requestId`, at most once. */
export function deliverNewContact(requestId: RouteParam, contact: Contact): void {
  if (waiting === null || waiting.id !== requestId) return;
  const { onCreated } = waiting;
  waiting = null;
  onCreated(contact);
}
