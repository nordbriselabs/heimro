/**
 * What Home shows if the data folder looked unexpected at the start (#342, ADR-0051): why there are
 * no data, and the way to the backup screen, which offers to share what is left on the device.
 */
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { BACKUP_ROUTE } from '../more/more-screen';
import { ActionButton } from '../ui/action-button';

export function StartFailedNotice() {
  const { t } = useTranslation();
  // The More list stays below the backup screen, so its tab does not get stuck there.
  const openBackups = (): void => router.push(BACKUP_ROUTE, { withAnchor: true });
  return (
    // Scrolls, so a large font size never pushes the button off the screen.
    <ScrollView contentContainerStyle={styles.notice}>
      <Text accessibilityRole="header" style={styles.title}>
        {t('safeMode.title.cannotOpen')}
      </Text>
      <Text style={styles.message}>{t('safeMode.message.dataFolderUnexpected')}</Text>
      <ActionButton label={t('safeMode.action.waysOut')} onPress={openBackups} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  notice: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24 },
  title: { fontSize: 20, fontWeight: 'bold', textAlign: 'center' },
  message: { textAlign: 'center' },
});
