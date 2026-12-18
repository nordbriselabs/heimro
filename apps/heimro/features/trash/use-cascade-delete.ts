/**
 * The screens' side of `confirmAndDelete` (#37): runs one delete flow at a time and tells the
 * screen how it ended. A second tap while a dialog is open starts nothing, so one delete action
 * never shows two dialogs or moves the same item twice.
 */
import { useCallback, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import { askWithAlert, type AskDialog } from '../../services/dialog';
import { confirmAndDelete, type CascadeDeleteRequest } from './cascade-delete';

/** What the screen does after the flow. */
export interface CascadeDeleteHandlers {
  /**
   * The item of `request` is in the trash: leave its screen, or read the list again. A screen
   * with more than one kind of delete tells them apart by `request.kind`.
   */
  readonly onDeleted: (request: CascadeDeleteRequest) => void;
  /** What is stored is open after a failure: read it again. */
  readonly onReload: () => void;
  /** The dialogs; the platform's `Alert` unless a test passes its own. */
  readonly ask?: AskDialog;
}

/**
 * Returns `start`, which runs the flow for a request unless one is still running. A cancel or a
 * failure the user closed leaves the screen as it is.
 */
export function useCascadeDelete({
  onDeleted,
  onReload,
  ask = askWithAlert,
}: CascadeDeleteHandlers): (request: CascadeDeleteRequest) => void {
  const { t } = useTranslation();
  const running = useRef(false);
  return useCallback(
    (request: CascadeDeleteRequest) => {
      if (running.current) return;
      running.current = true;
      void confirmAndDelete(request, { ask, t })
        .then((outcome) => {
          if (outcome.kind === 'deleted') onDeleted(request);
          else if (outcome.kind === 'failed' && outcome.reload) onReload();
        })
        .finally(() => {
          running.current = false;
        });
    },
    [ask, t, onDeleted, onReload],
  );
}
