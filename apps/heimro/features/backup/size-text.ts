import type { TFunction } from 'i18next';

import { format } from '../../i18n/format';
import { megabytesRoundedUp } from '../../services/storage-megabytes';

/** The size of a backup on the device, or that it is unknown if it could not be read. */
export function sizeText(sizeInBytes: number | null, t: TFunction): string {
  if (sizeInBytes === null) return t('backup.kept.sizeUnknown');
  return t('backup.created.size', { megabytes: format.number(megabytesRoundedUp(sizeInBytes)) });
}
