import { useLocalSearchParams } from 'expo-router';

import { CreateContactScreen } from '../../../../../features/contacts/create-contact-screen';

/**
 * "Kontakt anlegen" (`/documents/contact/new?propertyId=…`, #472), from the list of contacts, or
 * with `requestId` from a form that links the new contact (`new-contact-request.ts`, #474).
 */
export default function CreateContactRoute() {
  const { propertyId, requestId } = useLocalSearchParams<{
    propertyId: string;
    requestId?: string;
  }>();
  return <CreateContactScreen propertyId={propertyId} requestId={requestId} />;
}
