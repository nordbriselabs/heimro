import { Stack } from 'expo-router';
import { useTranslation } from 'react-i18next';

/** Keeps the lists below every screen pushed from them, also after a direct link (as in `more/`). */
export const unstable_settings = { anchor: 'index' };

/**
 * The stack of the Documents tab (#471): its lists; the screens of a document, device or contact
 * join it later. Inside the tab, so the tab bar stays visible. The tabs draw no header, so the
 * stack's keeps the title clear of the status bar and the notch.
 */
export default function DocumentsStackLayout() {
  const { t } = useTranslation();
  return (
    <Stack>
      <Stack.Screen name="index" options={{ title: t('tabs.documents.title') }} />
    </Stack>
  );
}
