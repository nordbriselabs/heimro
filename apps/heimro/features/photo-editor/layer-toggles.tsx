/**
 * The layer switches of the photo editor (#225): one per utility, in the fixed order of
 * `UTILITY_COLORS`, each with its colour, its label from `utilityType.*` and the word "sichtbar" or
 * "ausgeblendet", so neither the colour nor the border alone tells the state. A switch for screen
 * readers. The state lives in the editor (`layer-visibility.ts`); this only shows it.
 */
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import type { HiddenLayers } from './layer-visibility';
import { UTILITY_COLORS, UTILITY_ORDER, type UtilityType } from './utility-colors';

/** Props of `LayerToggles`. */
export interface LayerTogglesProps {
  readonly hidden: HiddenLayers;
  /** Whether no layer may switch now (a move or a distance waits for its save). */
  readonly disabled: boolean;
  /** Shows (`visible`) or hides the layer `utility`. */
  readonly onChange: (utility: UtilityType, visible: boolean) => void;
}

/** One switch per utility. */
export function LayerToggles({ hidden, disabled, onChange }: LayerTogglesProps) {
  const { t } = useTranslation();
  return (
    <View style={styles.layers}>
      <Text accessibilityRole="header" style={styles.heading}>
        {t('photoEditor.layers.title')}
      </Text>
      <View style={styles.options}>
        {UTILITY_ORDER.map((utility) => {
          const visible = !hidden.has(utility);
          const label = t(`utilityType.${utility}`);
          return (
            <Pressable
              key={utility}
              accessibilityRole="switch"
              accessibilityLabel={label}
              accessibilityState={{ checked: visible, disabled }}
              disabled={disabled}
              onPress={() => onChange(utility, !visible)}
              style={[
                styles.option,
                visible ? styles.optionOn : styles.optionOff,
                disabled ? styles.optionDisabled : null,
              ]}
            >
              <View
                style={[styles.swatch, { backgroundColor: UTILITY_COLORS[utility] }]}
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
              />
              <Text style={styles.text}>
                {t(visible ? 'photoEditor.layers.shown' : 'photoEditor.layers.hidden', {
                  utility: label,
                })}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const LIGHT = '#ffffff';

const styles = StyleSheet.create({
  layers: { gap: 8 },
  heading: { color: LIGHT, fontWeight: 'bold' },
  text: { color: LIGHT },
  options: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  option: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#9CA3AF',
  },
  optionOn: { borderWidth: 3, borderColor: LIGHT },
  optionOff: { opacity: 0.7 },
  optionDisabled: { opacity: 0.4 },
  swatch: { width: 16, height: 16, borderRadius: 8, borderWidth: 1, borderColor: LIGHT },
});
