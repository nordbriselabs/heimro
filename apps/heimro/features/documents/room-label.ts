import type { TFunction } from 'i18next';

import type { RoomName } from './documents-tab';

/** The room's name, with its floor where another room has the same name. */
export function roomLabel({ name, floor }: RoomName, t: TFunction): string {
  return floor === null ? name : t('documentsTab.roomOnFloor', { room: name, floor });
}
