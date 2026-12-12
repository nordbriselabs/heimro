/**
 * The content of a tab or screen whose area is not built yet (founder decision Q1 (b) on #204:
 * all tabs of the spec from the start, the empty ones as placeholders; the same for a screen
 * another screen already leads to, such as "Geschoss anlegen"). It says plainly that the area
 * comes later and shows nothing that looks like data.
 */
import type { ParseKeys } from 'i18next';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View } from 'react-native';

/** Props of `ComingLaterScreen`: the keys of the area's title and its "comes later" text. */
export interface ComingLaterScreenProps {
  readonly title: Extract<ParseKeys, `${string}.title`>;
  readonly message: Extract<ParseKeys, `${string}.comingLater`>;
}

/** A placeholder: the area's title as heading and the note that the area comes later. */
export function ComingLaterScreen({ title, message }: ComingLaterScreenProps) {
  const { t } = useTranslation();
  return (
    <View style={styles.container}>
      <Text accessibilityRole="header" style={styles.title}>
        {t(title)}
      </Text>
      <Text style={styles.message}>{t(message)}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 8, padding: 24 },
  title: { fontSize: 24, fontWeight: 'bold' },
  message: { textAlign: 'center' },
});
