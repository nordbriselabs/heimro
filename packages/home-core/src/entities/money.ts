/**
 * The stored values of every `currency` column, next to an amount in cents (spec → "Field types
 * and conventions"; D4 on #40): `document.currency` and `event.currency`. v1.0 knows EUR only,
 * which is also the column default.
 *
 * ISO 4217 codes in upper case: the one documented exception to lower-case enum values, because
 * #40 fixed the stored default as `'EUR'`. An enum rather than free text, so an older app meets a
 * new currency as an unknown value (ADR-0011, point 10) instead of showing a CHF amount as EUR. A
 * new code is only ever added, never renamed or removed, and comes with a migration. Frozen, so no
 * caller can change the list the enum checks rely on.
 */
export const CURRENCIES = Object.freeze(['EUR'] as const);

/** One of `CURRENCIES`. */
export type Currency = (typeof CURRENCIES)[number];
