/** The message of a failed photo save (#293): `storedFileSaveMessage` with the texts `photoSave`. */
import {
  storedFileSaveMessage,
  type StoredFileSaveAction,
  type StoredFileSaveMessage,
  type StoredFileSaveProblem,
  type StoredFileSaveTextDeps,
} from '../files/stored-file-save-message';

/** A button of the message. */
export type PhotoSaveAction = StoredFileSaveAction;

/** What the message is about: a failed outcome of `save()`, or a refused start. */
export type PhotoSaveProblem = StoredFileSaveProblem;

/** Maps a failure to its message. */
export function photoSaveFailureMessage(
  problem: PhotoSaveProblem,
  deps: StoredFileSaveTextDeps,
): StoredFileSaveMessage {
  return storedFileSaveMessage('photoSave', problem, deps);
}
