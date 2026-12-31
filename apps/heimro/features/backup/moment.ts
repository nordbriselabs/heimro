import type { TFunction } from 'i18next';

import { format } from '../../i18n/format';

/**
 * Whether `ms` is a time a date can show. The folder name of a backup can be any number, and
 * `Intl.DateTimeFormat` throws for one a `Date` cannot hold.
 */
export function isKnownMoment(ms: number): boolean {
  return !Number.isNaN(new Date(ms).getTime());
}

/**
 * The date and time of a backup on the device, `ms` in ms UTC, as the backup screen shows them; a text
 * that fits in the same place if `ms` is no known moment.
 */
export function momentOf(ms: number, t: TFunction): string {
  if (!isKnownMoment(ms)) return t('backup.momentUnknown');
  return t('backup.moment', { date: format.dateLong(ms), time: format.time(ms) });
}
