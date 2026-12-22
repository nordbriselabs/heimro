/**
 * The More tab (spec "Screens and navigation"): a short list of the areas built so far – backup
 * (#284) and trash (#189) – and below it the note that settings and export come later (founder
 * decision Q1 (b), #204).
 */
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { KeptFilesNote, usePendingKeptFiles } from '../trash/kept-files-note';

/** The route of the trash screen, in the More tab's stack. */
export const TRASH_ROUTE = '/more/trash';

/** The route of the backup screen, in the More tab's stack. */
export const BACKUP_ROUTE = '/more/backup';

/** Android's minimum touch target, as in `ActionButton`. */
const MIN_TOUCH_TARGET = 48;

/** Props of `MoreScreen`. */
export interface MoreScreenProps {
  /**
   * Takes the automatic purge's pending count of files left on the device and resets it
   * (`sessionKeptPurgedFiles.takePending` on the device), for the calm note shown once (#167).
   * Must be stable. Left out, no note is shown.
   */
  readonly takePendingKeptFiles?: () => number;
}

/**
 * The tab's entries and the note on the areas still to come; above them, once after an automatic
 * purge left files on the device, the calm note of ADR-0026 §4. The title is in the stack's header
 * (`app/(tabs)/more/_layout.tsx`), which keeps it clear of the status bar.
 */
export function MoreScreen({ takePendingKeptFiles }: MoreScreenProps) {
  const { t } = useTranslation();
  const [keptFiles] = usePendingKeptFiles(takePendingKeptFiles);
  return (
    <ScrollView contentContainerStyle={styles.screen}>
      <KeptFilesNote count={keptFiles} />
      <View style={styles.entries}>
        <Entry
          label={t('tabs.more.backup')}
          hint={t('tabs.more.backupHint')}
          onPress={() => router.push(BACKUP_ROUTE)}
        />
        <Entry
          label={t('tabs.more.trash')}
          hint={t('tabs.more.trashHint')}
          onPress={() => router.push(TRASH_ROUTE)}
        />
      </View>
      <Text style={styles.comingLater}>{t('tabs.more.comingLater')}</Text>
    </ScrollView>
  );
}

/** One entry of the list; its texts are already translated. */
interface EntryProps {
  readonly label: string;
  /** What opening it shows, for screen readers. */
  readonly hint: string;
  readonly onPress: () => void;
}

function Entry({ label, hint, onPress }: EntryProps) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      onPress={onPress}
      style={({ pressed }) => [styles.entry, pressed ? styles.entryPressed : null]}
    >
      <Text style={styles.entryLabel}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { padding: 16, gap: 16 },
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
