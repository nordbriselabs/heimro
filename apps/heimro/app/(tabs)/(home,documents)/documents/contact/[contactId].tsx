import { useLocalSearchParams } from 'expo-router';

import { ContactDetailScreen } from '../../../../../features/contacts/contact-detail-screen';

/** The page of a contact (`/documents/contact/<contactId>`, #473), from the list of contacts. */
export default function ContactDetailRoute() {
  const { contactId } = useLocalSearchParams<{ contactId: string }>();
  return <ContactDetailScreen contactId={contactId} />;
}
