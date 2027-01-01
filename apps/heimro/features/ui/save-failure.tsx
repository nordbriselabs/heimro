/**
 * What the forms show after a save (#401): why it failed and what now, that "Neu laden" found it
 * not saved, and the announcement of both for VoiceOver. The rules of what may follow live in
 * `save-lock.ts`.
 */
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { AccessibilityInfo, Platform, StyleSheet, Text, View } from 'react-native';

import type {
  RepositoryErrorAction,
  RepositoryErrorKeys,
} from '../../services/data-access/repository-error-message';
import { ActionButton } from './action-button';
import { colors, fontSize, radius, spacing } from './theme';

/** The title and message of a failure, already translated. */
export interface SaveFailureTexts {
  readonly title: string;
  readonly message: string;
}

/** Props of `SaveFailure`. */
export interface SaveFailureProps {
  readonly keys: RepositoryErrorKeys;
  /** Shown instead of the texts of `keys`, where those do not fit what failed (#257). */
  readonly texts?: SaveFailureTexts;
  /** "Erneut versuchen": saves again with the same input – or, after a failed read, reads again. */
  readonly onRetry: () => void;
  /** "Neu laden": checks the stored state. */
  readonly onReload: () => void;
}

/**
 * Why saving failed and what now, with the button of the message. For a full storage the message
 * names the fix and the form's save button stays: there is no screen of the device's storage
 * settings to open yet.
 */
export function SaveFailure({ keys, texts, onRetry, onReload }: SaveFailureProps) {
  const { t } = useTranslation();
  const { title, message, action } = keys;
  const handlers: Readonly<Record<RepositoryErrorAction, (() => void) | null>> = {
    retry: onRetry,
    reload: onReload,
    'manage-storage': null,
  };
  const onPress = action === null ? null : handlers[action.kind];
  return (
    <View accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.failure}>
      <Text accessibilityRole="header" style={styles.failureTitle}>
        {texts?.title ?? t(title)}
      </Text>
      <Text style={styles.failureMessage}>{texts?.message ?? t(message)}</Text>
      {action === null || onPress === null ? null : (
        <ActionButton label={t(action.label)} onPress={onPress} />
      )}
    </View>
  );
}

/** That "Neu laden" found the input not stored, already translated; null shows nothing. */
export function NotSavedNotice({ text }: { readonly text: string | null }) {
  if (text === null) return null;
  return (
    <Text accessibilityLiveRegion="polite" style={styles.notice}>
      {text}
    </Text>
  );
}

/** The title and message of a failure as one text, for the announcement. */
export function failureAnnouncement(
  failure: RepositoryErrorKeys | null,
  t: (key: RepositoryErrorKeys['title']) => string,
): string | null {
  return failure === null ? null : `${t(failure.title)}. ${t(failure.message)}`;
}

/**
 * Lets VoiceOver read `announcement` each time `outcome` changes. Android reads the texts by
 * themselves, as live regions (`accessibilityLiveRegion`); announcing there too would read them
 * twice.
 */
export function useAnnouncement(outcome: unknown, announcement: string | null) {
  useEffect(() => {
    if (announcement === null || Platform.OS !== 'ios') return;
    AccessibilityInfo.announceForAccessibility(announcement);
  }, [outcome, announcement]);
}

const styles = StyleSheet.create({
  notice: { fontSize: fontSize.detail, fontWeight: '600', color: colors.text },
  failure: {
    gap: spacing.related,
    padding: spacing.inset,
    borderRadius: radius.box,
    borderWidth: 1,
    borderColor: colors.controlBorderInvalid,
    backgroundColor: colors.surfaceDanger,
  },
  failureTitle: { fontSize: fontSize.entry, fontWeight: 'bold', color: colors.text },
  failureMessage: { fontSize: fontSize.detail, color: colors.text },
});
