/**
 * All the app shows while it repairs an interrupted restore (#304, ADR-0046 §2). There is nothing to
 * tap, and Android's back button does nothing: ending the app in the middle costs one of the few
 * attempts of the repair.
 */
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, BackHandler, ScrollView, StyleSheet, Text, View } from 'react-native';

import { useAnnouncement } from '../ui/save-failure';

/** Props of `RestoreRepairNotice`. */
export interface RestoreRepairNoticeProps {
  /** Called once the notice is laid out on the screen; the repair starts then. */
  readonly onDrawn: () => void;
}

export function RestoreRepairNotice({ onDrawn }: RestoreRepairNoticeProps) {
  const { t } = useTranslation();
  const title = t('restoreRepair.title');
  const message = t('restoreRepair.message');
  useAnnouncement(null, `${title}. ${message}`);
  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => true);
    return () => subscription.remove();
  }, []);
  return (
    <View
      accessibilityRole="alert"
      accessibilityLiveRegion="assertive"
      onLayout={onDrawn}
      style={styles.screen}
    >
      {/* Scrolls, so a large font size never cuts the text off. */}
      <ScrollView contentContainerStyle={styles.notice}>
        <ActivityIndicator accessible={false} />
        <Text accessibilityRole="header" style={styles.title}>
          {title}
        </Text>
        <Text style={styles.message}>{message}</Text>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  notice: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24 },
  title: { fontSize: 20, fontWeight: 'bold', textAlign: 'center' },
  message: { textAlign: 'center' },
});
