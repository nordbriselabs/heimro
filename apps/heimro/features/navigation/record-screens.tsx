/**
 * The pages and forms of documents (#475, #476), contacts (#472, #473) and devices (#474), which are
 * in two stacks: that of the Documents tab, and that of the Home tab, so a document opened from its
 * room leads back to the room (#479). Their files lie once in `app/(tabs)/(home,documents)/`, a
 * shared route of Expo Router: the same path exists in both tabs, and a push of it stays in the tab
 * the user is in.
 */
import { Stack } from 'expo-router';
import type { TFunction } from 'i18next';

/** The screens with their titles, for the children of a tab's `Stack`. */
export function recordScreens(t: TFunction) {
  const titles = {
    'documents/document/[documentId]': t('documentDetail.title'),
    'documents/document/new': t('newDocument.title'),
    'documents/document/edit': t('documentForm.editTitle'),
    'documents/contact/[contactId]': t('contactDetail.title'),
    'documents/contact/new': t('contactForm.createTitle'),
    'documents/contact/edit': t('contactForm.editTitle'),
    'documents/device/[deviceId]': t('deviceDetail.title'),
    'documents/device/new': t('deviceForm.createTitle'),
    'documents/device/edit': t('deviceForm.editTitle'),
  };
  return [
    ...Object.entries(titles).map(([name, title]) => (
      <Stack.Screen key={name} name={name} options={{ title }} />
    )),
    // Full screen with its own close button, as the full view of a wall photo.
    <Stack.Screen
      key="documents/document/photo"
      name="documents/document/photo"
      options={{
        title: t('documentPhoto.title'),
        headerShown: false,
        presentation: 'fullScreenModal',
      }}
    />,
  ];
}
