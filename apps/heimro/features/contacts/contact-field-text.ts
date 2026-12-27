/**
 * The texts next to a field of the contact form (`apps/heimro/CLAUDE.md` → "Error messages"): why
 * `home-core` refused the value, or that the app will not be able to open it later (#472). Never
 * the raw issue, never the value itself.
 */
import type { ValidationIssue } from '@nordbrise/home-core';
import type { ParseKeys, TFunction } from 'i18next';

import {
  looksLikeEmailAddress,
  looksLikePhoneNumber,
  looksLikeWebAddress,
} from './contact-openable';
import type { ContactField } from './save-contact';

/** What the text is built with: `t` of `useTranslation()` and `format.number`. */
export interface ContactIssueTextDeps {
  readonly t: TFunction;
  readonly formatNumber: (value: number) => string;
}

/**
 * The text for the `issue` of `field`. A Contact has no number or day, so their codes get the
 * general text; every code is listed, so one `home-core` adds fails the type check here.
 */
export function contactIssueText(
  field: ContactField,
  issue: ValidationIssue,
  { t, formatNumber }: ContactIssueTextDeps,
): string {
  switch (issue.code) {
    case 'required':
      // Only name and trade are required.
      return t(field === 'trade' ? 'contactForm.issue.noTrade' : 'contactForm.issue.noName');
    case 'tooLong':
      return t('contactForm.issue.tooLong', {
        actual: formatNumber(issue.actual),
        max: formatNumber(issue.max),
      });
    case 'invalidCharacters':
      return t('contactForm.issue.invalidCharacters');
    case 'notInteger':
    case 'outOfRange':
    case 'invalidDay':
    case 'dayOutOfRange':
    case 'beforeDay':
    case 'unknownValue':
      return t('contactForm.issue.invalid');
  }
}

/** The fields the app can open later. */
type OpenableField = 'phone' | 'email' | 'website';

interface OpenCheck {
  readonly looksRight: (text: string) => boolean;
  readonly hint: Extract<ParseKeys, `contactForm.hint.${string}`>;
}

const OPEN_CHECKS: Readonly<Record<OpenableField, OpenCheck>> = Object.freeze({
  phone: { looksRight: looksLikePhoneNumber, hint: 'contactForm.hint.phone' },
  email: { looksRight: looksLikeEmailAddress, hint: 'contactForm.hint.email' },
  website: { looksRight: looksLikeWebAddress, hint: 'contactForm.hint.website' },
});

/** The hint that `text` cannot be opened later, or null; a blank field needs none. */
export function openHintText(field: OpenableField, text: string, t: TFunction): string | null {
  const { looksRight, hint } = OPEN_CHECKS[field];
  return text.trim() === '' || looksRight(text) ? null : t(hint);
}
