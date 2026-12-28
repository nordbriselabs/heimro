/**
 * The text field of the forms in the Documents tab (contact #472, device #474): a label, its field,
 * and below it why the value was refused, or a hint. A screen reader reads the text below with the
 * field.
 */
import { StyleSheet, Text, TextInput, View, type TextInputProps } from 'react-native';

import { colors, fontSize, MIN_TOUCH_TARGET, radius, spacing } from './theme';

/** Room for about four lines of note before the field scrolls. */
const NOTE_MIN_HEIGHT = 4 * 24;

/** Typed letter by letter: the keyboard changes nothing in an address, a number or a day. */
export const VERBATIM = {
  autoCapitalize: 'none',
  autoCorrect: false,
  spellCheck: false,
} as const;

/** Props of `FormTextField`. */
export interface FormTextFieldProps extends Pick<
  TextInputProps,
  'autoCapitalize' | 'autoCorrect' | 'spellCheck' | 'keyboardType' | 'multiline' | 'onBlur'
> {
  readonly label: string;
  readonly value: string;
  readonly onChange: (typed: string) => void;
  /** Why the value was refused, or null. */
  readonly issue: string | null;
  /** What to know about the value, which is fine to save, or null; an issue comes first. */
  readonly hint?: string | null;
  /** Shown but not to be changed now, and a screen reader says so. */
  readonly disabled?: boolean;
}

/** A label, its field, and the issue or hint below. */
export function FormTextField({
  label,
  value,
  onChange,
  issue,
  hint = null,
  disabled = false,
  multiline = false,
  ...keyboard
}: FormTextFieldProps) {
  return (
    <View style={formStyles.field}>
      <Text style={formStyles.label}>{label}</Text>
      <TextInput
        {...keyboard}
        accessibilityLabel={label}
        value={value}
        onChangeText={onChange}
        editable={!disabled}
        accessibilityState={{ disabled }}
        multiline={multiline}
        textAlignVertical={multiline ? 'top' : undefined}
        // The user's data, which stays on the device (ADR-0003): Android Autofill services are
        // told not to offer or save it.
        autoComplete="off"
        importantForAutofill="no"
        // A screen reader reads the issue with the field, so the field itself says what is wrong.
        accessibilityHint={issue ?? hint ?? undefined}
        style={[
          styles.input,
          multiline ? styles.noteInput : null,
          issue === null ? null : styles.inputInvalid,
          disabled ? formStyles.disabled : null,
        ]}
      />
      <FieldNote text={issue} kind="issue" />
      <FieldNote text={issue === null ? hint : null} kind="hint" />
    </View>
  );
}

/** A text below a field or above the button, or nothing; only an issue is red. */
export function FieldNote({
  text,
  kind,
}: {
  readonly text: string | null;
  readonly kind: 'issue' | 'hint';
}) {
  if (text === null) return null;
  return (
    <Text accessibilityLiveRegion="polite" style={styles[kind]}>
      {text}
    </Text>
  );
}

/** The frame, the label and the look while locked that every field of a form shares. */
export const formStyles = StyleSheet.create({
  field: { gap: spacing.related },
  label: { fontSize: fontSize.detail, fontWeight: '600', color: colors.text },
  // The text keeps its colour, so it stays readable.
  disabled: { backgroundColor: colors.surface },
});

const styles = StyleSheet.create({
  input: {
    minHeight: MIN_TOUCH_TARGET,
    paddingHorizontal: spacing.inset,
    borderRadius: radius.control,
    borderWidth: 1,
    borderColor: colors.controlBorder,
    backgroundColor: colors.background,
    fontSize: fontSize.entry,
    color: colors.text,
  },
  noteInput: { minHeight: NOTE_MIN_HEIGHT, paddingVertical: spacing.inset },
  inputInvalid: { borderColor: colors.controlBorderInvalid, borderWidth: 2 },
  issue: { fontSize: fontSize.detail, color: colors.textDanger },
  // Not red: the value is fine to save.
  hint: { fontSize: fontSize.detail, color: colors.textSecondary },
});
