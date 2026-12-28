/**
 * Choosing one of a few fixed values, all in view, for the forms of the Documents tab: a contact's
 * trade (#472), a document's kind (#475). For a list that can be long, see `choice-field.tsx`.
 */
import { Pressable, StyleSheet, Text, View } from 'react-native';

/** Android's minimum touch target, as in `ActionButton`. */
const MIN_TOUCH_TARGET = 48;

/** Props of `OptionChoice`; every text is translated. */
export interface OptionChoiceProps<Value extends string> {
  /** The name of the whole group for a screen reader. */
  readonly label: string;
  readonly options: readonly { readonly value: Value; readonly name: string }[];
  /** `null` until one is chosen. */
  readonly chosen: Value | null;
  readonly onChoose: (value: Value) => void;
  /** What is wrong with the choice, read with every option; null while nothing is. */
  readonly issue?: string | null;
}

/** One radio button per option, in the given order. */
export function OptionChoice<Value extends string>({
  label,
  options,
  chosen,
  onChoose,
  issue = null,
}: OptionChoiceProps<Value>) {
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={styles.options}>
      {options.map(({ value, name }) => {
        const selected = value === chosen;
        return (
          <Pressable
            key={value}
            accessibilityRole="radio"
            accessibilityState={{ checked: selected }}
            accessibilityHint={issue ?? undefined}
            onPress={() => onChoose(value)}
            style={[
              styles.option,
              issue === null ? null : styles.optionInvalid,
              selected ? styles.optionSelected : null,
            ]}
          >
            <Text style={[styles.optionText, selected ? styles.optionTextSelected : null]}>
              {name}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  options: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  option: {
    minHeight: MIN_TOUCH_TARGET,
    minWidth: MIN_TOUCH_TARGET,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 16,
    borderRadius: 24,
    borderWidth: 1,
    borderColor: '#6B7280',
  },
  optionInvalid: { borderColor: '#B3261E' },
  optionSelected: { borderColor: '#0B5CAD', borderWidth: 2, backgroundColor: '#EAF1FA' },
  optionText: { fontSize: 16, color: '#1A1A1A' },
  // Bold as well, so the colour is never the only difference.
  optionTextSelected: { fontWeight: '600' },
});
