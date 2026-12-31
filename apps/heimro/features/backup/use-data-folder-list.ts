/**
 * The list of the data folders set aside on the backup screen (#515). When it is read is in
 * `use-device-list.ts`; the cleanup before a backup can set another folder aside.
 */
import { useCallback } from 'react';

import type { DataFoldersAside } from '../../services/backup/data-folders-aside';
import { nextFrame } from './next-frame';
import { useDeviceList, type DeviceList } from './use-device-list';

/** What the list needs from the device; must be stable. */
export interface DataFolderListService {
  /** Every data folder set aside, in every state of the app (`readDataFoldersAside`). */
  dataFoldersAside(): Promise<DataFoldersAside>;
}

const UNREADABLE: DataFoldersAside = Object.freeze({ status: 'unreadable' });

function isIncomplete({ status }: DataFoldersAside): boolean {
  return status === 'unreadable';
}

export function useDataFolderList(
  service: DataFolderListService,
  isBackupRunning: boolean,
): DeviceList<DataFoldersAside> {
  const read = useCallback(async (): Promise<DataFoldersAside> => {
    // Measuring the folders blocks the JS thread, so the screen is drawn before it.
    await nextFrame();
    return service.dataFoldersAside().catch(() => UNREADABLE);
  }, [service]);
  return useDeviceList({ read, isIncomplete, isBackupRunning });
}
