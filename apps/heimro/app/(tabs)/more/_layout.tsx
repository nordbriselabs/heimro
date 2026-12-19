import { Stack } from 'expo-router';
import { useTranslation } from 'react-i18next';

/**
 * Keeps the More list below the trash, so a direct link to `/more/trash` still has the way back
 * (as in the Home stack, `(home)/_layout.tsx`).
 */
export const unstable_settings = { anchor: 'index' };

/**
 * The stack of the More tab: its list, and the trash screen pushed from it (#189). Inside the tab,
 * so the tab bar stays visible. The list draws its own heading, as the other tabs do; the trash
 * has a header with its title and the back button. Every title goes through i18n.
 */
export default function MoreStackLayout() {
  const { t } = useTranslation();
  return (
    <Stack>
      <Stack.Screen name="index" options={{ title: t('tabs.more.title'), headerShown: false }} />
      <Stack.Screen name="trash" options={{ title: t('trash.title') }} />
    </Stack>
  );
}
