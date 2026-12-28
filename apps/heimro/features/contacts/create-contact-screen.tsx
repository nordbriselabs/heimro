/**
 * "Kontakt anlegen" for the Property the route names (spec F9, #472), reached with "+ Kontakt" in
 * the Documents tab or "Neuer Kontakt" in the form of a device (#474). After saving, the screen
 * goes back to the list, which reads again, or to that form, which gets the new contact.
 */
import type { Contact, EntityId, Property } from '@nordbrise/home-core';
import { router } from 'expo-router';
import { useState } from 'react';

import type { ReadyDataAccess } from '../../services/data-access/data-access';
import type { FindEntity, RouteParam } from '../objects/route-entity';
import { RouteEntityScreen } from '../objects/route-entity-screen';
import { ContactForm } from './contact-form';
import { deliverNewContact } from './new-contact-request';
import { readStoredInput, recheckContact, saveContact, type ContactTarget } from './save-contact';

/** Module level, so the screen's lookup runs once per ID, not on every render. */
const findProperty: FindEntity<Property> = (repositories, id) => repositories.property.findById(id);

/** Props of `CreateContactScreen`. */
export interface CreateContactScreenProps {
  /** The route's `propertyId`, as `useLocalSearchParams` hands it over. */
  readonly propertyId: RouteParam;
  /** The route's `requestId`: the form below that waits for the new Contact, if any (#474). */
  readonly requestId?: RouteParam;
}

/** The form for a new Contact, or why it cannot be shown. */
export function CreateContactScreen({ propertyId, requestId }: CreateContactScreenProps) {
  return (
    <RouteEntityScreen
      param={propertyId}
      find={findProperty}
      notFound={{
        title: 'routeEntity.property.notFoundTitle',
        message: 'routeEntity.property.notFound',
      }}
      // A form keeps its input, its Contact ID and its outcome: no read on return may replace it.
      reloadOnReturn={false}
    >
      {(property, access) => (
        <NewContactForm
          propertyId={property.id}
          access={access}
          onSaved={(contact) => {
            deliverNewContact(requestId, contact);
            router.back();
          }}
          onGone={() => router.back()}
        />
      )}
    </RouteEntityScreen>
  );
}

/** Props of `NewContactForm`. */
export interface NewContactFormProps {
  /** The home the new Contact belongs to. */
  readonly propertyId: EntityId;
  readonly access: ReadyDataAccess;
  /** Gets the new Contact, for a form that links it. */
  readonly onSaved: (contact: Contact) => void;
  /** The home is gone, so no Contact can be created for it. */
  readonly onGone: () => void;
}

/** The form for a new Contact, also for "Neuer Kontakt" of a device or document. */
export function NewContactForm({ propertyId, access, onSaved, onGone }: NewContactFormProps) {
  // The ID is created once per form and kept for every retry (`ContactTarget`).
  const [target] = useState<ContactTarget>(() => ({ kind: 'new', id: access.newId(), propertyId }));
  return (
    <ContactForm
      contact={null}
      save={(input) => saveContact(access.repositories, target, input)}
      recheck={(input) => recheckContact(access.repositories, target, input)}
      readStored={() => readStoredInput(access.repositories, target)}
      onSaved={onSaved}
      onGone={onGone}
    />
  );
}
