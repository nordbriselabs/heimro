import type { TFunction } from 'i18next';

import { format } from '../../i18n/format';

/** The date and time of a backup on the device, `ms` in ms UTC, as the backup screen shows them. */
export function momentOf(ms: number, t: TFunction): string {
  return t('backup.moment', { date: format.dateLong(ms), time: format.time(ms) });
}
