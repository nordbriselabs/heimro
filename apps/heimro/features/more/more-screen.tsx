/**
 * The More tab (spec "Screens and navigation"): a short list of the areas built so far – the
 * trash (#189) – and below it the note that settings, backup and export come later (founder
 * decision Q1 (b), #204).
 */
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

/** The route of the trash screen, in the More tab's stack. */
export const TRASH_ROUTE = '/more/trash';

/** Android's minimum touch target, as in `ActionButton`. */
const MIN_TOUCH_TARGET = 48;

/** The tab's title as heading, its entries, and the note on the areas still to come. */
export function MoreScreen() {
  const { t } = useTranslation();
  return (
    <ScrollView contentContainerStyle={styles.screen}>
      <Text accessibilityRole="header" style={styles.title}>
        {t('tabs.more.title')}
      </Text>
      <View style={styles.entries}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('tabs.more.trash')}
          accessibilityHint={t('tabs.more.trashHint')}
          onPress={() => router.push(TRASH_ROUTE)}
          style={({ pressed }) => [styles.entry, pressed ? styles.entryPressed : null]}
        >
          <Text style={styles.entryLabel}>{t('tabs.more.trash')}</Text>
        </Pressable>
      </View>
      <Text style={styles.comingLater}>{t('tabs.more.comingLater')}</Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { padding: 16, gap: 16 },
  title: { fontSize: 24, fontWeight: 'bold' },
  entries: { gap: 8 },
  entry: {
    minHeight: MIN_TOUCH_TARGET,
    justifyContent: 'center',
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#B0B7C3',
    backgroundColor: '#F4F6FA',
  },
  entryPressed: { backgroundColor: '#DDE3EE' },
  entryLabel: { fontSize: 16, fontWeight: '500', color: '#1A1A1A' },
  // 7.4:1 on white, as the other secondary texts.
  comingLater: { color: '#555555' },
});
