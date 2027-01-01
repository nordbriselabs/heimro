/**
 * The list of the copies from before a restore on the backup screen (#735, ADR-0061 §2). When it is read is
 * in `use-device-list.ts`. The screen also reads it again after the delete of a data folder: a copy can be
 * held back until that folder is gone (ADR-0061 §1, step 4).
 */
import { useCallback } from 'react';

import type { CopiesBeforeRestore } from '../../services/backup/copies-before-restore';
import { useDeviceList, type DeviceList } from './use-device-list';

/** What the list needs from the device; must be stable. */
export interface CopiesBeforeRestoreListService {
  /** Every copy from before a restore of the data that is open (`listLiveCopiesBeforeRestore`). */
  copiesBeforeRestore(): Promise<CopiesBeforeRestore>;
}

const UNREADABLE: CopiesBeforeRestore = Object.freeze({ status: 'unreadable' });

function isIncomplete({ status }: CopiesBeforeRestore): boolean {
  return status === 'unreadable';
}

export function useCopiesBeforeRestoreList(
  service: CopiesBeforeRestoreListService,
  isBackupRunning: boolean,
): DeviceList<CopiesBeforeRestore> {
  const read = useCallback(() => service.copiesBeforeRestore().catch(() => UNREADABLE), [service]);
  return useDeviceList({ read, isIncomplete, isBackupRunning });
}
