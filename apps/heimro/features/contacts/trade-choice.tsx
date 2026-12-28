/** Choosing a contact's trade (spec F9, `contact.trade`, #472). */
import type { ContactTrade } from '@nordbrise/home-core';
import { useTranslation } from 'react-i18next';

import { OptionChoice } from '../ui/option-choice';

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
    <OptionChoice
      label={label}
      options={TRADE_CHOICES.map((option) => ({
        value: option,
        name: t(`contactTrade.${option}`),
      }))}
      chosen={trade}
      onChoose={onChoose}
      issue={issue}
    />
  );
}
