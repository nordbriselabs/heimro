import { useLocalSearchParams } from 'expo-router';

import { EditContactScreen } from '../../../../features/contacts/edit-contact-screen';

/** "Kontakt bearbeiten" (`/documents/contact/edit?contactId=…`, #472), from the list of contacts. */
export default function EditContactRoute() {
  const { contactId } = useLocalSearchParams<{ contactId: string }>();
  return <EditContactScreen contactId={contactId} />;
}
