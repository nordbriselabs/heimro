/** Suggested names, each saved with one tap (spec F1): of a floor, a room or a wall. */
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { colors, fontSize, MIN_TOUCH_TARGET, radius, spacing } from './theme';

/** Props of `SuggestionChips`; every text is translated. */
export interface SuggestionChipsProps {
  readonly names: readonly string[];
  /** What a tap on one does, for screen readers. */
  readonly hint: string;
  readonly onPick: (name: string) => void;
}

/** One button per name, in the given order. */
export function SuggestionChips({ names, hint, onPick }: SuggestionChipsProps) {
  return (
    <View style={styles.suggestions}>
      {names.map((name) => (
        <Pressable
          key={name}
          accessibilityRole="button"
          accessibilityHint={hint}
          onPress={() => onPick(name)}
          style={({ pressed }) => [styles.suggestion, pressed ? styles.pressed : null]}
        >
          <Text style={styles.suggestionText}>{name}</Text>
        </Pressable>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  suggestions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.related },
  suggestion: {
    minHeight: MIN_TOUCH_TARGET,
    justifyContent: 'center',
    paddingHorizontal: spacing.inset,
    paddingVertical: spacing.related,
    borderRadius: radius.control,
    borderWidth: 1,
    borderColor: colors.controlBorder,
    backgroundColor: colors.surface,
  },
  pressed: { backgroundColor: colors.surfacePressed },
  suggestionText: { fontSize: fontSize.entry, color: colors.text },
});
