/**
 * The addresses the app opens for a contact (#473). A stored phone number, e-mail address or
 * website is a text as someone typed it, or as a backup from elsewhere holds it, so it is never
 * opened itself: each function takes it apart, checks every part against what is allowed and builds
 * a new address from the parts, in ASCII only. Null means that this does not work safely; the text
 * then stays a text. Pure: opening is `open-contact-address.ts`.
 */

/** An address built here from checked parts; nothing else in the app makes one. */
export type ContactUrl = string & { readonly __brand: 'ContactUrl' };

/** Control characters and line breaks, refused also at the ends, where `trim` would drop them. */
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

/** What stands between the digits of a phone number as people write it. */
const PHONE_SEPARATORS = /[\s()./\-\u2010-\u2015]/g;

/**
 * Three digits (112) up to 17: the 15 of the longest number (E.164) after "00". Two numbers in one
 * field are longer. No `*` or `#`: those are control codes, not numbers.
 */
const PHONE_NUMBER = /^\+?[0-9]{3,17}$/;

/**
 * "(0)" after a country code, as in "+49 (0)30" or "+31-(0)20": dialled only without that code.
 * Between the two may stand the separators of a number, except a slash.
 */
const OPTIONAL_ZERO = /^([\s(]*(?:\+|00)\s*[1-9][0-9]{0,2}[\s).\-\u2010-\u2015]*)\(\s*0\s*\)/;

/** Germany, Austria and Switzerland never have a zero after the country code; Italy does. */
const ZERO_AFTER_COUNTRY_CODE = /^(\+|00)(49|43|41)0/;

/** After a slash a zero or `+` starts a second number: "030 231250 / 0171 392000". */
const SECOND_NUMBER = /\/[\s(]*[0+]/;

/**
 * The part of an e-mail address before the `@`: words joined by single dots. Fewer characters than
 * an address may have: `?`, `%` and `#` could start further mail fields in a careless app, and
 * quotes, commas and brackets separate or wrap addresses.
 */
const MAILBOX = /^[a-z0-9_+&'=~-]+(?:\.[a-z0-9_+&'=~-]+)*$/i;

/** Scheme, host, port and the rest; whatever the host holds, `hostOf` checks it. */
const WEBSITE = /^(?:(https?):\/\/)?([^/?#:@]+)(?::([0-9]{1,5}))?([/?#].*)?$/i;

const MAX_PORT = 65_535;

/**
 * One part of a host name, lower case: letters, digits and hyphens, no hyphen at the ends. Of the
 * other letters only Latin ones such as "ü" and "ß", so no letter of another script passes for one
 * of them, and without those that browsers map to others (U+0133, U+0140, U+0149, U+017F). Written
 * out, as not every JavaScript engine of the app reads Unicode classes.
 */
const HOST_LETTER =
  'a-z0-9\\u00df-\\u00f6\\u00f8-\\u0132\\u0134-\\u013f\\u0141-\\u0148\\u014a-\\u017e';
const HOST_PART = new RegExp(`^[${HOST_LETTER}](?:[${HOST_LETTER}-]*[${HOST_LETTER}])?$`);

/** The limits of DNS (RFC 1035 §2.3.4), for the ASCII form. */
const MAX_HOST_LENGTH = 253;
const MAX_HOST_PART_LENGTH = 63;

/**
 * All but the characters of a path, query or fragment that stay as they are (RFC 3986); `%` is seen
 * before. Both cases written out: with the flags `iu`, U+017F counts as "s" and U+212A as "k".
 */
const ENCODED_IN_REST = /[^A-Za-z0-9\-._~:/?@!$&'()*+,;=%]/gu;

/** A `%` that starts no escape such as `%20`. */
const BARE_PERCENT = /%(?![0-9a-f]{2})/gi;

/** Half of a character outside the BMP: there is no way to encode it. */
const LONE_SURROGATE = /[\ud800-\udfff]/u;

/**
 * The `tel:` address of the one phone number in `text`: digits, with or without a `+` in front.
 * The usual separators are left out, and so is the zero of the area code after a country code
 * ("+49 (0)30"), with which the number would be wrong.
 */
export function phoneUrl(text: string): ContactUrl | null {
  if (CONTROL_CHARACTER.test(text)) return null;
  const written = text.replace(OPTIONAL_ZERO, '$1');
  if (SECOND_NUMBER.test(written)) return null;
  const number = written.replace(PHONE_SEPARATORS, '').replace(ZERO_AFTER_COUNTRY_CODE, '$1$2');
  return PHONE_NUMBER.test(number) ? contactUrl(`tel:${number}`) : null;
}

/** The `mailto:` address of the one e-mail address in `text`; never a subject, copy or text. */
export function mailUrl(text: string): ContactUrl | null {
  if (CONTROL_CHARACTER.test(text)) return null;
  const parts = text.trim().split('@');
  const [mailbox, domain] = parts;
  if (parts.length !== 2 || mailbox === undefined || domain === undefined) return null;
  const host = hostOf(domain);
  if (host === null || !MAILBOX.test(mailbox)) return null;
  return contactUrl(`mailto:${encodeURIComponent(mailbox)}@${host}`);
}

/**
 * The `https:` or, where `text` asks for it, `http:` address of the website in `text`. A user name
 * or password makes it null, and so does a number in place of a name (`127.0.0.1`): no company has
 * its website there, and apps read such numbers differently.
 */
export function websiteUrl(text: string): ContactUrl | null {
  const trimmed = text.trim();
  if (CONTROL_CHARACTER.test(text) || /\s/.test(trimmed) || LONE_SURROGATE.test(trimmed)) {
    return null;
  }
  const match = WEBSITE.exec(trimmed);
  if (match === null) return null;
  const [, scheme = 'https', name = '', port, rest = ''] = match;
  const host = hostOf(name);
  if (host === null) return null;
  if (port !== undefined && (Number(port) === 0 || Number(port) > MAX_PORT)) return null;
  const authority = port === undefined ? host : `${host}:${Number(port)}`;
  return contactUrl(`${scheme.toLowerCase()}://${authority}${encodedRest(rest)}`);
}

/** The one place that makes a `ContactUrl`; the callers above pass only checked parts. */
function contactUrl(url: string): ContactUrl {
  return url as ContactUrl;
}

/** Path, query and fragment with a path in front and every other character as an escape. */
function encodedRest(rest: string): string {
  if (rest === '') return '';
  const hash = rest.indexOf('#');
  const beforeHash = encoded(hash === -1 ? rest : rest.slice(0, hash));
  const fragment = hash === -1 ? '' : `#${encoded(rest.slice(hash + 1))}`;
  return `${beforeHash.startsWith('/') ? '' : '/'}${beforeHash}${fragment}`;
}

/** Escapes already in `text` stay, so an address copied from a browser keeps its meaning. */
function encoded(text: string): string {
  return text.replace(BARE_PERCENT, '%25').replace(ENCODED_IN_REST, encodeURIComponent);
}

/** `name` as an ASCII host name of at least two parts, or null if it is none. */
function hostOf(name: string): string | null {
  const parts = name.normalize('NFC').toLowerCase().split('.');
  if (parts.length < 2 || parts.length > MAX_HOST_LENGTH / 2) return null;
  // A number at the end makes the whole an IP address for a browser, also as "127.1".
  if (/^[0-9]/.test(parts.at(-1) ?? '')) return null;
  const ascii: string[] = [];
  for (const part of parts) {
    const asciiPart = hostPartOf(part);
    if (asciiPart === null) return null;
    ascii.push(asciiPart);
  }
  const host = ascii.join('.');
  return host.length > MAX_HOST_LENGTH ? null : host;
}

/** One part in ASCII: as it is, or with `xn--` in front of its Punycode form. */
function hostPartOf(part: string): string | null {
  // Its length first: Punycode only ever makes a part longer.
  if (part.length > MAX_HOST_PART_LENGTH || !HOST_PART.test(part)) return null;
  if (/^[a-z0-9-]+$/.test(part)) return part;
  // Hyphens there mark a part that is encoded already.
  if (part.slice(2, 4) === '--') return null;
  const ascii = `xn--${punycode(part)}`;
  return ascii.length > MAX_HOST_PART_LENGTH ? null : ascii;
}

/**
 * `text` in Punycode (RFC 3492 §6.3), which the platforms' own URL handling does not cover on every
 * supported version. The names follow the RFC. `text` holds only characters of `HOST_PART`, so
 * every one is a single UTF-16 unit and no number overflows.
 */
function punycode(text: string): string {
  const points = Array.from(text, (character) => character.charCodeAt(0));
  const basic = text.replace(/[^a-z0-9-]/g, '');
  let output = basic === '' ? '' : `${basic}-`;
  let handled = basic.length;
  let n = 0x80;
  let delta = 0;
  let bias = 72;
  while (handled < points.length) {
    const next = Math.min(...points.filter((point) => point >= n));
    delta += (next - n) * (handled + 1);
    n = next;
    for (const point of points) {
      if (point < n) delta += 1;
      if (point !== n) continue;
      output += variableLength(delta, bias);
      bias = adaptedBias(delta, handled + 1, handled === basic.length);
      delta = 0;
      handled += 1;
    }
    delta += 1;
    n += 1;
  }
  return output;
}

/** `delta` as digits of base 36, `a` to `z` and `0` to `9` (RFC 3492 §3.3). */
function variableLength(delta: number, bias: number): string {
  let digits = '';
  let rest = delta;
  for (let k = 36; ; k += 36) {
    const threshold = Math.min(Math.max(k - bias, 1), 26);
    if (rest < threshold) return digits + punycodeDigit(rest);
    digits += punycodeDigit(threshold + ((rest - threshold) % (36 - threshold)));
    rest = Math.floor((rest - threshold) / (36 - threshold));
  }
}

function punycodeDigit(value: number): string {
  return 'abcdefghijklmnopqrstuvwxyz0123456789'.charAt(value);
}

/** The bias for the next delta (RFC 3492 §6.1). */
function adaptedBias(delta: number, count: number, first: boolean): number {
  let rest = Math.floor(delta / (first ? 700 : 2));
  rest += Math.floor(rest / count);
  let k = 0;
  for (; rest > 455; k += 36) rest = Math.floor(rest / 35);
  return k + Math.floor((36 * rest) / (rest + 38));
}
