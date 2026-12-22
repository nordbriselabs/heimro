/**
 * The calm notice that an alignment may be imprecise (spec F7, ADR-0043 §5, #256): what lies beyond
 * its threshold, one sentence each. home-core decides (`alignmentWarnings`); this only shows it. It
 * blocks nothing, and without a warning nothing shows: no text ever says an alignment is right.
 */
import type { AlignmentWarning } from '@nordbrise/home-core';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View } from 'react-native';

/** Props of `AlignmentNotice`. */
export interface AlignmentNoticeProps {
  /** What to warn about; empty shows nothing. */
  readonly warnings: readonly AlignmentWarning[];
  /** What the user can do about it, already translated. */
  readonly advice?: string;
}

/** The notice for `warnings`, or nothing. */
export function AlignmentNotice({ warnings, advice }: AlignmentNoticeProps) {
  const { t } = useTranslation();
  if (warnings.length === 0) return null;
  return (
    <View accessibilityLiveRegion="polite" style={styles.notice}>
      <Text style={styles.title}>{t('overlay.warning.title')}</Text>
      {warnings.map((warning) => (
        <Text key={warning} style={styles.text}>
          {t(`overlay.warning.reason.${warning}`)}
        </Text>
      ))}
      {advice === undefined ? null : <Text style={styles.text}>{advice}</Text>}
    </View>
  );
}

/** The notice as one text for VoiceOver (`useAnnouncement`), or null without a warning. */
export function alignmentNoticeText(
  warnings: readonly AlignmentWarning[],
  t: TFunction,
): string | null {
  if (warnings.length === 0) return null;
  const reasons = warnings.map((warning) => t(`overlay.warning.reason.${warning}`));
  return `${t('overlay.warning.title')}. ${reasons.join(' ')}`;
}

const styles = StyleSheet.create({
  // Sand, not the red of a failure: nothing went wrong. Text on it is far above 4.5:1.
  notice: {
    gap: 4,
    padding: 12,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#8A6D1F',
    backgroundColor: '#FFF8E1',
  },
  title: { fontWeight: '600', color: '#1A1A1A' },
  text: { color: '#1A1A1A' },
});
