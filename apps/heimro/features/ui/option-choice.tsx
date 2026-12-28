/**
 * Choosing one of a few fixed values, all in view, for the forms of the Documents tab: a contact's
 * trade (#472), a document's kind (#475). For a list that can be long, see `choice-field.tsx`.
 */
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { formStyles } from './form-text-field';
import { colors, fontSize, MIN_TOUCH_TARGET, radius, spacing } from './theme';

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
  /** Shown but not to be changed now, and a screen reader says so. */
  readonly disabled?: boolean;
}

/** One radio button per option, in the given order. */
export function OptionChoice<Value extends string>({
  label,
  options,
  chosen,
  onChoose,
  issue = null,
  disabled = false,
}: OptionChoiceProps<Value>) {
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={styles.options}>
      {options.map(({ value, name }) => {
        const selected = value === chosen;
        return (
          <Pressable
            key={value}
            accessibilityRole="radio"
            accessibilityState={{ checked: selected, disabled }}
            accessibilityHint={issue ?? undefined}
            disabled={disabled}
            onPress={() => onChoose(value)}
            style={[
              styles.option,
              issue === null ? null : styles.optionInvalid,
              selected ? styles.optionSelected : null,
              disabled ? formStyles.disabled : null,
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
  options: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.related },
  option: {
    minHeight: MIN_TOUCH_TARGET,
    minWidth: MIN_TOUCH_TARGET,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: spacing.inset,
    paddingVertical: spacing.related,
    borderRadius: radius.control,
    borderWidth: 1,
    borderColor: colors.controlBorder,
    backgroundColor: colors.background,
  },
  optionInvalid: { borderColor: colors.controlBorderInvalid },
  optionSelected: {
    borderColor: colors.controlBorderSelected,
    borderWidth: 2,
    backgroundColor: colors.surface,
  },
  optionText: { fontSize: fontSize.entry, color: colors.text },
  // Bold as well, so the colour is never the only difference.
  optionTextSelected: { fontWeight: '600' },
});
