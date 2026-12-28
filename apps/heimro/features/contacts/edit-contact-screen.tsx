/**
 * "Kontakt bearbeiten" for the Contact the route names (spec F9, #472). After saving, the screen
 * goes back; if the Contact is gone, it says so and leads to the list.
 */
import type { Contact } from '@nordbrise/home-core';
import { router } from 'expo-router';

import type { FindEntity, RouteParam } from '../objects/route-entity';
import { RouteEntityScreen } from '../objects/route-entity-screen';
import { ContactForm } from './contact-form';
import { readStoredInput, recheckContact, saveContact, type ContactTarget } from './save-contact';

/** The route of the Documents tab, which holds the list of contacts. */
const DOCUMENTS_ROUTE = '/documents';

/** Module level, so the screen's lookup runs once per ID, not on every render. */
const findContact: FindEntity<Contact> = (repositories, id) => repositories.contact.findById(id);

/** Props of `EditContactScreen`. */
export interface EditContactScreenProps {
  /** The route's `contactId`, as `useLocalSearchParams` hands it over. */
  readonly contactId: RouteParam;
}

/** The form with the stored values, or why it cannot be shown. */
export function EditContactScreen({ contactId }: EditContactScreenProps) {
  return (
    <RouteEntityScreen
      param={contactId}
      find={findContact}
      notFound={{
        title: 'routeEntity.contact.notFoundTitle',
        message: 'routeEntity.contact.notFound',
      }}
      wayOut={{ label: 'routeEntity.toDocuments', route: DOCUMENTS_ROUTE }}
      // A form keeps its input and its outcome: no read on return may replace it.
      reloadOnReturn={false}
    >
      {(contact, { repositories }) => {
        const target: ContactTarget = { kind: 'stored', id: contact.id };
        return (
          <ContactForm
            contact={contact}
            save={(input) => saveContact(repositories, target, input)}
            recheck={(input) => recheckContact(repositories, target, input)}
            readStored={() => readStoredInput(repositories, target)}
            onSaved={() => router.back()}
            onGone={() => router.dismissTo(DOCUMENTS_ROUTE)}
          />
        );
      }}
    </RouteEntityScreen>
  );
}
