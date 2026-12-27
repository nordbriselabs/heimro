/** The rows of documents and devices, the same in the Documents tab and on a contact's page. */
import type { Document } from '@nordbrise/home-core';
import type { TFunction } from 'i18next';

import { format } from '../../i18n/format';
import type { DeviceEntry } from './documents-tab';
import type { RecordRow } from './record-list';
import { roomLabel } from './room-label';

/** Kind and date; below, the amount and the vendor as far as they are known. */
export function documentRow(document: Document, t: TFunction): RecordRow {
  const { id, title, kind, date, amountCents, vendor } = document;
  const more = [amountCents === null ? null : format.money(amountCents), vendor].filter(
    (part) => part !== null,
  );
  return {
    id,
    title,
    lines: [
      [
        t(`documentKind.${kind}`),
        date === null ? t('documentsTab.undated') : format.calendarDay(date),
      ],
      ...(more.length === 0 ? [] : [more]),
    ],
  };
}

/** The device with its room. */
export function deviceRow({ device, room }: DeviceEntry, t: TFunction): RecordRow {
  return {
    id: device.id,
    title: device.name,
    lines: [[room === null ? t('documentsTab.deviceWithoutRoom') : roomLabel(room, t)]],
  };
}
