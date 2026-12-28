/**
 * The message of a failed save of a new document (#476, ADR-0060 §1): `storedFileSaveMessage` with
 * the texts `documentSave`.
 */
import {
  storedFileSaveMessage,
  type StoredFileSaveMessage,
  type StoredFileSaveProblem,
  type StoredFileSaveTextDeps,
} from '../files/stored-file-save-message';

/** Maps a failure to its message. */
export function documentSaveFailureMessage(
  problem: StoredFileSaveProblem,
  deps: StoredFileSaveTextDeps,
): StoredFileSaveMessage {
  return storedFileSaveMessage('documentSave', problem, deps);
}
