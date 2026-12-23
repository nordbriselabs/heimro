/**
 * The trash screen's side of `confirmAndPurge` (#178): runs one "Endgültig löschen" flow at a
 * time and tells the screen how it ended. A second tap while a dialog is open starts nothing, so
 * one group never gets two confirmations or two purges. All confirming, purging and explaining is
 * `confirmAndPurge`'s; the screen only reacts to the outcome.
 */
import { useCallback, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import { askWithAlert, type AskDialog } from '../../services/dialog';
import { confirmAndPurge, type BlockingItem, type PurgeGroupRequest } from './purge-group';

/** What the screen does after the flow. */
export interface PurgeGroupHandlers {
  /** The group is deleted for good, or a failure asked to read the trash again. */
  readonly onReload: () => void;
  /**
   * The group is deleted for good and `keptFiles` of its files stay on the device for now (0 if
   * none), for the calm note (#167). Called before `onReload`.
   */
  readonly onPurged?: (keptFiles: number) => void;
  /** The user chose to open the item that blocks the purge. */
  readonly onOpen: (item: BlockingItem) => void;
  /** The dialogs; the platform's `Alert` unless a test passes its own. */
  readonly ask?: AskDialog;
}

/**
 * Returns `start`, which runs the flow for a request unless one is still running. A cancel, a
 * block the user closed or a failure without "Neu laden" leaves the screen as it is.
 */
export function usePurgeGroup({
  onReload,
  onPurged,
  onOpen,
  ask = askWithAlert,
}: PurgeGroupHandlers): (request: PurgeGroupRequest) => void {
  const { t } = useTranslation();
  const running = useRef(false);
  // A dialog outlives the screen when the user leaves it or the data are replaced: then nothing
  // navigates, by an ID of the old data, or reloads from wherever the user is now (#355).
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  return useCallback(
    (request: PurgeGroupRequest) => {
      if (running.current) return;
      running.current = true;
      void confirmAndPurge(request, { ask, t })
        .then((outcome) => {
          if (!mountedRef.current) return;
          switch (outcome.kind) {
            case 'purged':
              onPurged?.(outcome.keptFiles);
              onReload();
              break;
            case 'failed':
              if (outcome.reload) onReload();
              break;
            case 'blocked':
              if (outcome.open !== null) onOpen(outcome.open);
              break;
            case 'cancelled':
              break;
          }
        })
        .finally(() => {
          running.current = false;
        });
    },
    [ask, t, onReload, onPurged, onOpen],
  );
}
