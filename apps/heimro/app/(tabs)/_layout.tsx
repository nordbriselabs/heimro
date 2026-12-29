import { Tabs } from 'expo-router/js-tabs';
import { useTranslation } from 'react-i18next';

/**
 * No icons yet: they come with the app's design. Without `tabBarIcon` the tab bar would draw a
 * "missing icon" glyph, so each tab shows its label only – larger than the default 10, which is
 * made to sit under an icon and is hard to read on its own.
 */
const LABEL_ONLY = {
  tabBarIcon: () => null,
  tabBarIconStyle: { display: 'none' },
  tabBarLabelStyle: { fontSize: 15 },
} as const;

/**
 * The options of one tab. The translated title is also its whole accessibility label: the tab
 * bar's default appends English ("tab, 1 of 4") for screen readers.
 */
function tabOptions(title: string) {
  return { title, tabBarAccessibilityLabel: title };
}

/**
 * The tab bar with the four tabs of the spec ("Screens and navigation"), in its order: Home,
 * Search, Documents, More. All of them from the start, the ones not built yet as placeholders
 * (founder decision Q1 (b) on #204). Home is the first tab, so the app opens on it. No header:
 * the stacks of Home, Documents and More draw their own, and a placeholder shows its title as
 * heading.
 */
export default function TabLayout() {
  const { t } = useTranslation();
  return (
    <Tabs screenOptions={{ headerShown: false, ...LABEL_ONLY }}>
      <Tabs.Screen name="(home)" options={tabOptions(t('tabs.home.title'))} />
      <Tabs.Screen name="search" options={tabOptions(t('tabs.search.title'))} />
      <Tabs.Screen name="(documents)" options={tabOptions(t('tabs.documents.title'))} />
      <Tabs.Screen name="more" options={tabOptions(t('tabs.more.title'))} />
    </Tabs>
  );
}
