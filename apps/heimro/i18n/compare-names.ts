import { uiLanguage } from './index';

let collator: Intl.Collator | undefined;

/**
 * German dictionary order, whatever the device's language: "Ä" next to "A", upper and lower case
 * alike, numbers by value ("Bad 2" before "Bad 10"). Built on first use and kept, so an engine
 * that cannot build it fails the list that needs it, not the app start.
 */
function germanCollator(): Intl.Collator {
  collator ??= new Intl.Collator(uiLanguage, { sensitivity: 'base', numeric: true });
  return collator;
}

/**
 * Orders two names for a list the user reads. The database compares names byte by byte ("Zimmerei"
 * before "Ärmel"), so a list by name is sorted here. Names that count as equal give 0, so `sort`
 * keeps their stored order.
 */
export function compareNames(first: string, second: string): number {
  return germanCollator().compare(first, second);
}
