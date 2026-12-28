import { Stack } from 'expo-router';
import { useTranslation } from 'react-i18next';

/** Keeps the lists below every screen pushed from them, also after a direct link (as in `more/`). */
export const unstable_settings = { anchor: 'index' };

/**
 * The stack of the Documents tab (#471): its lists, the page and the form of a document (#475), a new
 * document (#476), a contact (#473, #472) and a device (#474). Inside the tab, so the tab bar stays
 * visible. The tabs draw no header, so the stack's keeps the title clear of the status bar and the
 * notch.
 */
export default function DocumentsStackLayout() {
  const { t } = useTranslation();
  return (
    <Stack>
      <Stack.Screen name="index" options={{ title: t('tabs.documents.title') }} />
      <Stack.Screen name="document/[documentId]" options={{ title: t('documentDetail.title') }} />
      <Stack.Screen name="document/new" options={{ title: t('newDocument.title') }} />
      <Stack.Screen name="document/edit" options={{ title: t('documentForm.editTitle') }} />
      <Stack.Screen name="contact/[contactId]" options={{ title: t('contactDetail.title') }} />
      <Stack.Screen name="contact/new" options={{ title: t('contactForm.createTitle') }} />
      <Stack.Screen name="contact/edit" options={{ title: t('contactForm.editTitle') }} />
      <Stack.Screen name="device/[deviceId]" options={{ title: t('deviceDetail.title') }} />
      <Stack.Screen name="device/new" options={{ title: t('deviceForm.createTitle') }} />
      <Stack.Screen name="device/edit" options={{ title: t('deviceForm.editTitle') }} />
    </Stack>
  );
}
