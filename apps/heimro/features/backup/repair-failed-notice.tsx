/**
 * What a screen shows instead of its data if an interrupted restore could not be repaired, or once
 * only a full restart helps (#305, ADR-0046 §4 and §5): what happened, the retry where it is safe,
 * the support, and the way to the backup screen, which shares what is left on the device (ADR-0051).
 */
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { failedRepairDiagnosis } from '../../services/support/backup-diagnosis';
import { BACKUP_ROUTE } from '../more/more-screen';
import { ActionButton } from '../ui/action-button';
import { useAnnouncement } from '../ui/save-failure';
import type { RepairProblemState } from './repair-problem-context';

/** Finds the scrolling part in tests: the text and all buttons are in it. */
export const REPAIR_FAILED_SCROLL_TEST_ID = 'repair-failed-scroll';

/** Props of `RepairFailedNotice`. */
export interface RepairFailedNoticeProps {
  readonly state: RepairProblemState;
}

export function RepairFailedNotice({ state }: RepairFailedNoticeProps) {
  const { t } = useTranslation();
  const { problem, retry, contactSupport } = state;
  const isRestart = problem.kind === 'restart-required';
  const title = t(isRestart ? 'safeMode.title.restartRequired' : 'safeMode.title.repairFailed');
  const message = t(
    isRestart ? 'safeMode.message.repairRestartRequired' : 'safeMode.message.repairFailed',
  );
  useAnnouncement(problem, `${title}. ${message}`);
  // The More list stays below the backup screen, so its tab does not get stuck there.
  const openBackups = (): void => router.push(BACKUP_ROUTE, { withAnchor: true });
  return (
    <View accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.screen}>
      {/* Scrolls, so a large font size never pushes a button off the screen. */}
      <ScrollView testID={REPAIR_FAILED_SCROLL_TEST_ID} contentContainerStyle={styles.notice}>
        <Text accessibilityRole="header" style={styles.title}>
          {title}
        </Text>
        <Text style={styles.message}>{message}</Text>
        {isRestart ? null : <ActionButton label={t('safeMode.action.retry')} onPress={retry} />}
        <ActionButton
          label={t('safeMode.action.contactSupport')}
          onPress={() => contactSupport(failedRepairDiagnosis(problem.failure))}
        />
        <ActionButton label={t('safeMode.action.shareWhatIsLeft')} onPress={openBackups} />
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
