import { Stack } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { recordScreens } from '../../../features/navigation/record-screens';

/** Keeps the lists below every screen pushed from them, also after a direct link (as in `more/`). */
export const unstable_settings = { anchor: 'documents/index' };

/**
 * The stack of the Documents tab (#471): its lists, and the pages and forms it shares with the Home
 * tab. Inside the tab, so the tab bar stays visible. The tabs draw no header, so the stack's keeps
 * the title clear of the status bar and the notch.
 */
export default function DocumentsStackLayout() {
  const { t } = useTranslation();
  return (
    <Stack>
      <Stack.Screen name="documents/index" options={{ title: t('tabs.documents.title') }} />
      <Stack.Screen name="documents/warranties" options={{ title: t('warranties.title') }} />
      {recordScreens(t)}
    </Stack>
  );
}
