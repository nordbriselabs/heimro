/**
 * Whether a phone number, e-mail address or website looks as if the app can open it later (#472).
 * Only for the hint next to the field: such a value is saved all the same, and `home-core` never
 * judges it (`checkPhone`, `checkEmail`, `checkWebsite`). These functions open nothing and make no
 * address: what opens a contact builds its own from checked parts (#473), never from the text.
 */

/** What stands between the digits of a phone number as people write it. */
const PHONE_SEPARATORS = /[\s()./\-\u2010-\u2015]/g;

/**
 * Three digits (112) up to 17: the 15 of the longest number (E.164) after "00". Two numbers in one
 * field are longer. No `*` or `#`: those are control codes, not numbers.
 */
const PHONE_NUMBER = /^\+?[0-9]{3,17}$/;

/**
 * One part of a host name: ASCII letters, digits, hyphens and letters such as "ü". Written out, as
 * not every JavaScript engine of the app reads Unicode classes. White space is refused before.
 */
const HOST_PART = '[a-z0-9\\u00a1-\\uffff-]+';

/** At least two parts, so a scheme such as `javascript:` is never taken for a host. */
const HOST = `${HOST_PART}(?:\\.${HOST_PART})+`;

/** One address: no second `@` and none of the characters that separate or wrap addresses. */
const EMAIL_ADDRESS = new RegExp(`^[^@<>(),;:"\\\\[\\]]+@${HOST}$`, 'i');

/** `http`, `https` or no scheme, then a host without user name or password. */
const WEB_ADDRESS = new RegExp(`^(?:https?://)?${HOST}(?::[0-9]{1,5})?(?:[/?#].*)?$`, 'i');

const WHITE_SPACE = /\s/;

/** Digits with the usual separators, with or without a `+` in front. */
export function looksLikePhoneNumber(text: string): boolean {
  return PHONE_NUMBER.test(text.replace(PHONE_SEPARATORS, ''));
}

/** Exactly one address, without a name or remark next to it. */
export function looksLikeEmailAddress(text: string): boolean {
  const trimmed = text.trim();
  return !WHITE_SPACE.test(trimmed) && EMAIL_ADDRESS.test(trimmed);
}

/** A web address with `http`, `https` or no scheme. */
export function looksLikeWebAddress(text: string): boolean {
  const trimmed = text.trim();
  return !WHITE_SPACE.test(trimmed) && WEB_ADDRESS.test(trimmed);
}
