/**
 * The app's own button, used where React Native's default `Button` falls short: that one is about
 * 38 pt high on iOS and 36 dp on Android, and its white on light blue on Android misses the
 * WCAG AA contrast of 4.5:1. This one is at least 48 pt/dp high (Android's minimum touch target,
 * above Apple's 44 pt), and its label keeps 4.5:1 in every kind and state (`theme.ts`).
 */
import { Pressable, StyleSheet, Text } from 'react-native';

import { colors, fontSize, MIN_TOUCH_TARGET, radius, spacing } from './theme';

/**
 * What the button does: the main action (dark), another one (grey), or one that deletes (grey with
 * a red label). On a black screen use `secondary`: the dark one would lose its shape there.
 */
export type ActionButtonKind = 'primary' | 'secondary' | 'destructive';

/** Props of `ActionButton`. */
export interface ActionButtonProps {
  /** The label, already translated: `t('…')` of a key in `i18n/de.ts`, never literal text. */
  readonly label: string;
  /** `primary` when left out. */
  readonly kind?: ActionButtonKind;
  /**
   * What a screen reader says instead of `label`, translated as well: for a label that is the
   * same on several buttons of a screen, such as "+ Raum" per floor. Left out, it reads `label`.
   */
  readonly accessibilityLabel?: string;
  readonly onPress: () => void;
  /**
   * Shown but not pressable, and a screen reader says so – for a button that stays in place so
   * the layout and the reader's focus do not jump, such as "Nach oben" on the first floor.
   */
  readonly disabled?: boolean;
}

/** A button with a translated label, a large enough touch target and AA contrast. */
export function ActionButton({
  label,
  kind = 'primary',
  accessibilityLabel,
  onPress,
  disabled = false,
}: ActionButtonProps) {
  const look = LOOKS[kind];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: look.surface },
        pressed ? { backgroundColor: look.surfacePressed } : null,
        disabled ? { backgroundColor: look.surfaceDisabled } : null,
      ]}
    >
      <Text style={[styles.label, { color: disabled ? look.labelDisabled : look.label }]}>
        {label}
      </Text>
    </Pressable>
  );
}

interface Look {
  readonly surface: string;
  readonly surfacePressed: string;
  readonly surfaceDisabled: string;
  readonly label: string;
  readonly labelDisabled: string;
}

const GREY = {
  surface: colors.surface,
  surfacePressed: colors.surfacePressed,
  surfaceDisabled: colors.surface,
  labelDisabled: colors.textSecondary,
};

const LOOKS: Readonly<Record<ActionButtonKind, Look>> = {
  primary: {
    surface: colors.primary,
    surfacePressed: colors.primaryPressed,
    surfaceDisabled: colors.primaryDisabled,
    label: colors.textOnPrimary,
    labelDisabled: colors.textOnPrimary,
  },
  secondary: { ...GREY, label: colors.text },
  destructive: { ...GREY, label: colors.textDanger },
};

const styles = StyleSheet.create({
  button: {
    minHeight: MIN_TOUCH_TARGET,
    minWidth: MIN_TOUCH_TARGET,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: spacing.inset,
    paddingVertical: spacing.related,
    borderRadius: radius.control,
  },
  label: { fontSize: fontSize.entry, fontWeight: '600', textAlign: 'center' },
});
