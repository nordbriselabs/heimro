/**
 * The list of the manual backups and further copies on the backup screen (#509). When it is read is in
 * `use-device-list.ts`; during a backup the unfinished new one would look like a further copy.
 */
import { useCallback } from 'react';

import type { CancelSignal } from '../../services/backup/backup-service';
import type { KeptManualBackups } from '../../services/backup/kept-manual-backups';
import { useDeviceList, type DeviceList } from './use-device-list';

/** What the list needs from the device; must be stable. */
export interface KeptBackupsService {
  /**
   * Every manual backup and further copy on the device, also without an open database. `signal` calls it
   * off once nobody waits for it.
   */
  keptBackups(signal: CancelSignal): Promise<KeptManualBackups>;
  /** Whether the app has its data open right now; false in safe mode, also with a connection. */
  isDataOpen(): boolean;
}

/** What the list shows. */
export interface KeptBackupsState extends Omit<DeviceList<KeptManualBackups>, 'result'> {
  /** The last result, or null before the first one. It stays while a new read runs. */
  readonly kept: KeptManualBackups | null;
  /** Whether the data was open when the last read ended; false before the first one. */
  readonly isDataOpen: boolean;
}

interface ReadBackups {
  readonly kept: KeptManualBackups;
  readonly isDataOpen: boolean;
}

const UNREADABLE: KeptManualBackups = Object.freeze({ status: 'unreadable' });

function isIncomplete({ kept }: ReadBackups): boolean {
  return kept.status === 'unreadable' || kept.mayHideCopies;
}

export function useKeptBackups(
  service: KeptBackupsService,
  isBackupRunning: boolean,
): KeptBackupsState {
  const read = useCallback(
    async (signal: CancelSignal): Promise<ReadBackups> => {
      const kept = await service.keptBackups(signal).catch(() => UNREADABLE);
      return { kept, isDataOpen: service.isDataOpen() };
    },
    [service],
  );
  const { result, ...list } = useDeviceList({ read, isIncomplete, isBackupRunning });
  return { ...list, kept: result?.kept ?? null, isDataOpen: result?.isDataOpen ?? false };
}
