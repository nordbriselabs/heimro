import { useLocalSearchParams } from 'expo-router';

import { EditContactScreen } from '../../../../../features/contacts/edit-contact-screen';

/** "Kontakt bearbeiten" (`/documents/contact/edit?contactId=…`, #472), from the contact's page. */
export default function EditContactRoute() {
  const { contactId } = useLocalSearchParams<{ contactId: string }>();
  return <EditContactScreen contactId={contactId} />;
}
