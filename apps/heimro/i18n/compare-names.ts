import { uiLanguage } from './index';

/**
 * German dictionary order, whatever the device's language: "Ä" next to "A", upper and lower case
 * alike, numbers by value ("Bad 2" before "Bad 10").
 */
const collator = new Intl.Collator(uiLanguage, { sensitivity: 'base', numeric: true });

/**
 * Orders two names for a list the user reads. The database compares names byte by byte ("Zimmerei"
 * before "Ärmel"), so a list by name is sorted here. Names that count as equal give 0, so `sort`
 * keeps their stored order.
 */
export function compareNames(first: string, second: string): number {
  return collator.compare(first, second);
}
