/** Choosing a contact's trade (spec F9, `contact.trade`, #472). */
import type { ContactTrade } from '@nordbrise/home-core';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, Text, View } from 'react-native';

/** Android's minimum touch target, as in `ActionButton`. */
const MIN_TOUCH_TARGET = 48;

/**
 * Every trade in the order of its German label, "Sonstiges" last. The stored order of
 * `CONTACT_TRADES` says nothing to a user; a test keeps the two lists alike.
 */
export const TRADE_CHOICES: readonly ContactTrade[] = Object.freeze([
  'flooring',
  'roofing',
  'electrical',
  'windows',
  'tiling',
  'heating',
  'painting',
  'plumbing',
  'chimney_sweep',
  'carpentry',
  'drywall_masonry',
  'other',
] as const);

/** Props of `TradeChoice`. */
export interface TradeChoiceProps {
  /** The name of the whole group for a screen reader. */
  readonly label: string;
  /** What is wrong with the choice, read with every option; null while nothing is. */
  readonly issue: string | null;
  /** `null` until one is chosen: a new contact starts without, so none is stored by mistake. */
  readonly trade: ContactTrade | null;
  readonly onChoose: (trade: ContactTrade) => void;
}

/** One radio button per trade. */
export function TradeChoice({ label, issue, trade, onChoose }: TradeChoiceProps) {
  const { t } = useTranslation();
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={styles.trades}>
      {TRADE_CHOICES.map((option) => {
        const selected = option === trade;
        return (
          <Pressable
            key={option}
            accessibilityRole="radio"
            accessibilityState={{ checked: selected }}
            accessibilityHint={issue ?? undefined}
            onPress={() => onChoose(option)}
            style={[
              styles.trade,
              issue === null ? null : styles.tradeInvalid,
              selected ? styles.tradeSelected : null,
            ]}
          >
            <Text style={[styles.tradeText, selected ? styles.tradeTextSelected : null]}>
              {t(`contactTrade.${option}`)}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  trades: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  trade: {
    minHeight: MIN_TOUCH_TARGET,
    minWidth: MIN_TOUCH_TARGET,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 16,
    borderRadius: 24,
    borderWidth: 1,
    borderColor: '#6B7280',
  },
  tradeInvalid: { borderColor: '#B3261E' },
  tradeSelected: { borderColor: '#0B5CAD', borderWidth: 2, backgroundColor: '#EAF1FA' },
  tradeText: { fontSize: 16, color: '#1A1A1A' },
  // Bold as well, so the colour is never the only difference.
  tradeTextSelected: { fontWeight: '600' },
});
