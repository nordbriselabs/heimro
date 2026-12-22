import { Stack } from 'expo-router';
import { useTranslation } from 'react-i18next';

/**
 * Keeps the More list below the trash, so a direct link to `/more/trash` still has the way back
 * (as in the Home stack, `(home)/_layout.tsx`).
 */
export const unstable_settings = { anchor: 'index' };

/**
 * The stack of the More tab: its list, and the backup (#284) and trash (#189) screens pushed from
 * it. Inside the tab, so the tab bar stays visible. Every screen shows the stack's header, as the
 * Home stack does: the tabs draw no header, and the stack's header keeps the title clear of the
 * status bar and the notch. The pushed screens' headers also have the back button. Every title goes
 * through i18n.
 */
export default function MoreStackLayout() {
  const { t } = useTranslation();
  return (
    <Stack>
      <Stack.Screen name="index" options={{ title: t('tabs.more.title') }} />
      <Stack.Screen name="backup" options={{ title: t('backup.title') }} />
      <Stack.Screen name="trash" options={{ title: t('trash.title') }} />
    </Stack>
  );
}
