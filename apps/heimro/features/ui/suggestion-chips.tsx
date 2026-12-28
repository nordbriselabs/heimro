/** Suggested names, each saved with one tap (spec F1): of a floor, a room or a wall. */
import { Pressable, StyleSheet, Text, View } from 'react-native';

/** Android's minimum touch target, as in `ActionButton`. */
const MIN_TOUCH_TARGET = 48;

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
  suggestions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  suggestion: {
    minHeight: MIN_TOUCH_TARGET,
    justifyContent: 'center',
    paddingHorizontal: 16,
    borderRadius: 24,
    borderWidth: 1,
    // 4.8:1 on white, as the text input: a control's border needs 3:1 (WCAG 1.4.11).
    borderColor: '#6B7280',
    backgroundColor: '#F4F6FA',
  },
  pressed: { backgroundColor: '#DDE3EE' },
  suggestionText: { fontSize: 16, color: '#1A1A1A' },
});
