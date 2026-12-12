/**
 * The stored values of `contact.trade` (spec → "Data model", F9; D3 on #40): the trade of a
 * contractor. Permanent once written: values are only ever added, never renamed or removed, and a
 * new one comes with a migration (ADR-0011, point 10). Labels come via i18n. Frozen, so no caller
 * can change the list the enum checks rely on.
 */
export const CONTACT_TRADES = Object.freeze([
  'electrical',
  'plumbing',
  'heating',
  'painting',
  'tiling',
  'flooring',
  'carpentry',
  'roofing',
  'other',
] as const);

/** One of `CONTACT_TRADES`. */
export type ContactTrade = (typeof CONTACT_TRADES)[number];
