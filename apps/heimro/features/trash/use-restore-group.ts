/**
 * The trash screen's side of `confirmAndRestore` (#191): runs one "Wiederherstellen" flow at a
 * time and tells the screen how it ended. A second tap while a flow runs (a dialog is open) starts
 * nothing, so one group never gets two restores. All restoring and explaining is
 * `confirmAndRestore`'s; the screen only reacts to the outcome.
 */
import { useCallback, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import { askWithAlert, type AskDialog } from '../../services/dialog';
import type { BlockingItem } from './purge-group';
import { confirmAndRestore, type RestoreGroupRequest } from './restore-group';

/** What the screen does after the flow. */
export interface RestoreGroupHandlers {
  /** Something came back from the trash, or a failure asked to read the trash again. */
  readonly onReload: () => void;
  /**
   * The group came back, or a blocking group restored first brought a note: `note` is the calm
   * note on cleared assignments, or null for none. Called before `onReload`.
   */
  readonly onRestored: (note: string | null) => void;
  /** The user chose to open the active item that blocks the restore. */
  readonly onOpen: (item: BlockingItem) => void;
  /** The dialogs; the platform's `Alert` unless a test passes its own. */
  readonly ask?: AskDialog;
}

/** Returns `start`, which runs the flow for a request unless one is still running. */
export function useRestoreGroup({
  onReload,
  onRestored,
  onOpen,
  ask = askWithAlert,
}: RestoreGroupHandlers): (request: RestoreGroupRequest) => void {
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
    (request: RestoreGroupRequest) => {
      if (running.current) return;
      running.current = true;
      void confirmAndRestore(request, { ask, t })
        .then((outcome) => {
          if (!mountedRef.current) return;
          // A blocking group restored first may bring a note even if this group stayed.
          if (outcome.restored || outcome.note !== null) onRestored(outcome.note);
          if (outcome.reload) onReload();
          if (outcome.open !== null) onOpen(outcome.open);
        })
        .finally(() => {
          running.current = false;
        });
    },
    [ask, t, onReload, onRestored, onOpen],
  );
}
