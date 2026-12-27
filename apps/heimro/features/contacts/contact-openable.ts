/**
 * Whether a phone number, e-mail address or website looks as if the app can open it later (#472).
 * Only for the hint next to the field: such a value is saved all the same, and `home-core` never
 * judges it (`checkPhone`, `checkEmail`, `checkWebsite`). The contact's page builds its addresses
 * with the same functions (#473), so the hint shows exactly where the page will have no button.
 */
import { mailUrl, phoneUrl, websiteUrl } from './contact-address';

/** Digits with the usual separators, with or without a `+` in front. */
export function looksLikePhoneNumber(text: string): boolean {
  return phoneUrl(text) !== null;
}

/** Exactly one address, without a name or remark next to it. */
export function looksLikeEmailAddress(text: string): boolean {
  return mailUrl(text) !== null;
}

/** A web address with `http`, `https` or no scheme. */
export function looksLikeWebAddress(text: string): boolean {
  return websiteUrl(text) !== null;
}
