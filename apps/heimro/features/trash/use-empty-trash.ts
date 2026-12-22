/**
 * The trash screen's side of `confirmAndEmptyTrash` (#166): runs one "Papierkorb leeren" flow at a
 * time, keeps its progress for the screen and tells the screen how it ended. A second tap while a
 * flow runs starts nothing. Between two groups the run waits for the next macrotask, so React can
 * draw the progress; the screen stays usable meanwhile.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { askWithAlert, type AskDialog } from '../../services/dialog';
import {
  confirmAndEmptyTrash,
  type EmptyTrashProgressView,
  type EmptyTrashRequest,
} from './empty-trash';
import type { BlockingItem } from './purge-group';

/** What the screen does after the flow. */
export interface EmptyTrashHandlers {
  /** The run went through, or a failure asked to read the trash again. */
  readonly onReload: () => void;
  /**
   * A run ended: `keptFiles` of its files stay on the device for now (0 if none, or if the run
   * broke off and the number is not known), for the calm note (#285). `open`: the item `onOpen`
   * gets next, or null. Called before `onReload`, and also when the user has left the screen, so
   * the note can wait for the next visit.
   */
  readonly onEmptied: (keptFiles: number, open: BlockingItem | null) => void;
  /** The user chose to open the item that blocks a group. */
  readonly onOpen: (item: BlockingItem) => void;
  /** The dialogs; the platform's `Alert` unless a test passes its own. */
  readonly ask?: AskDialog;
}

/** The flow's state for the screen. */
export interface EmptyTrashState {
  /** Starts the flow unless one is running. */
  readonly start: (request: EmptyTrashRequest) => void;
  /** Whether a flow is running: the button is disabled then. */
  readonly running: boolean;
  /** The progress of the running run, or null before its first group. */
  readonly progress: EmptyTrashProgressView | null;
}

/** Resolves on the next macrotask, after React had the chance to draw. */
function nextFrame(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export function useEmptyTrash({
  onReload,
  onEmptied,
  onOpen,
  ask = askWithAlert,
}: EmptyTrashHandlers): EmptyTrashState {
  const { t } = useTranslation();
  const runningRef = useRef(false);
  // A flow outlives the screen when the user leaves it during the run: then nothing navigates or
  // reloads from wherever the user is now.
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<EmptyTrashProgressView | null>(null);
  const start = useCallback(
    (request: EmptyTrashRequest) => {
      if (runningRef.current) return;
      runningRef.current = true;
      setRunning(true);
      const onProgress = (next: EmptyTrashProgressView): Promise<void> => {
        setProgress(next);
        return nextFrame();
      };
      void confirmAndEmptyTrash(request, { ask, t, onProgress })
        .then((outcome) => {
          if (outcome.kind === 'done') onEmptied(outcome.keptFiles, outcome.open);
          else if (outcome.kind === 'failed' && outcome.reload) onEmptied(0, null);
          if (!mountedRef.current) return;
          switch (outcome.kind) {
            case 'done':
              onReload();
              if (outcome.open !== null) onOpen(outcome.open);
              break;
            case 'failed':
              if (outcome.reload) onReload();
              break;
            case 'cancelled':
              break;
          }
        })
        .finally(() => {
          runningRef.current = false;
          setRunning(false);
          setProgress(null);
        });
    },
    [ask, t, onReload, onEmptied, onOpen],
  );
  return { start, running, progress };
}
