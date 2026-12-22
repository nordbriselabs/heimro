/** The boxes of the backup screen that say how something went, with their buttons. */
import type { ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { ActionButton } from '../ui/action-button';

/** A button below a message. */
export interface MessageButton {
  readonly key: string;
  readonly label: string;
  readonly onPress: () => void;
  readonly disabled?: boolean;
}

/** A notice, an error or a result, with texts ready to show. */
export interface Message {
  readonly tone: 'error' | 'plain';
  readonly title: string | null;
  readonly lines: readonly string[];
  readonly buttons: readonly MessageButton[];
}

/** The title and lines as one text, for `useAnnouncement`. */
export function announcementOf(message: Message | null): string | null {
  return message === null ? null : [message.title, ...message.lines].filter(Boolean).join('. ');
}

export function MessageBox({ message }: { readonly message: Message }): ReactNode {
  const { tone, title, lines, buttons } = message;
  const isError = tone === 'error';
  return (
    <View
      accessibilityRole={isError ? 'alert' : undefined}
      accessibilityLiveRegion="polite"
      style={[styles.message, isError ? styles.error : styles.plain]}
    >
      {title === null ? null : (
        <Text accessibilityRole="header" style={styles.messageTitle}>
          {title}
        </Text>
      )}
      {lines.map((line) => (
        <Text key={line}>{line}</Text>
      ))}
      {buttons.map(({ key, label, onPress, disabled }) => (
        <ActionButton key={key} label={label} onPress={onPress} disabled={disabled} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  message: { gap: 8, padding: 12, borderRadius: 8, borderWidth: 1 },
  plain: { borderColor: '#B0B7C3', backgroundColor: '#F4F6FA' },
  error: { borderColor: '#B3261E', backgroundColor: '#FDECEA' },
  messageTitle: { fontSize: 18, fontWeight: 'bold' },
});
