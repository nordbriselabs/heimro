import { useLocalSearchParams } from 'expo-router';

import { CreateContactScreen } from '../../../../features/contacts/create-contact-screen';

/** "Kontakt anlegen" (`/documents/contact/new?propertyId=…`, #472), from the list of contacts. */
export default function CreateContactRoute() {
  const { propertyId } = useLocalSearchParams<{ propertyId: string }>();
  return <CreateContactScreen propertyId={propertyId} />;
}
