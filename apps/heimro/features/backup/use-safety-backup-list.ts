/**
 * The list of the safety backups on the backup screen (#514). When it is read is in `use-device-list.ts`;
 * the cleanup before a backup can set a safety backup aside under another name.
 */
import { useCallback } from 'react';

import type { SafetyBackupList } from '../../services/backup/safety-backup-list';
import { useDeviceList, type DeviceList } from './use-device-list';

/** What the list needs from the device; must be stable. */
export interface SafetyBackupListService {
  /** Every safety backup on the device but that of a restore that has not ended (`readSafetyBackups`). */
  safetyBackups(): Promise<SafetyBackupList>;
}

const UNREADABLE: SafetyBackupList = Object.freeze({ status: 'unreadable' });

function isIncomplete({ status }: SafetyBackupList): boolean {
  return status === 'unreadable';
}

export function useSafetyBackupList(
  service: SafetyBackupListService,
  isBackupRunning: boolean,
): DeviceList<SafetyBackupList> {
  const read = useCallback(() => service.safetyBackups().catch(() => UNREADABLE), [service]);
  return useDeviceList({ read, isIncomplete, isBackupRunning });
}
