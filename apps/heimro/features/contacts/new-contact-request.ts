/** "Neuer Kontakt" in the form of a device (#474) or a document (#475); see `newEntityRequest`. */
import type { Contact } from '@nordbrise/home-core';
import { router } from 'expo-router';

import { newEntityRequest } from '../navigation/new-entity-request';

/** For the form that asks, and for "Kontakt anlegen", which answers. */
export const { useRequest: useNewContactRequest, deliver: deliverNewContact } =
  newEntityRequest<Contact>((params) =>
    router.push({ pathname: '/documents/contact/new', params }),
  );
