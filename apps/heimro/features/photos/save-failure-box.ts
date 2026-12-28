/** The box of a photo or a document that could not be saved, with the buttons of its message. */
import type {
  StoredFileSaveAction,
  StoredFileSaveMessage,
} from '../../services/files/stored-file-save-message';
import type { Message } from '../backup/message-box';

/** Without a retry nothing can be saved any more, and the message has said so. */
export function canRetrySave({ actions }: StoredFileSaveMessage): boolean {
  return actions.some(({ action }) => action === 'retry');
}

/** Whether the save can go on with a file that is picked again. */
export function canPickAgain({ actions }: StoredFileSaveMessage): boolean {
  return actions.some(({ action }) => action === 'pick-again');
}

/** What each button does; one whose handler is null or left out is not shown. */
export type SaveFailureHandlers = Readonly<
  Partial<Record<StoredFileSaveAction, (() => void) | null>>
>;

/** `text` as a box with the buttons that have a handler. */
export function saveFailureBox(
  { title, message, actions }: StoredFileSaveMessage,
  handlers: SaveFailureHandlers,
): Message {
  return {
    tone: 'error',
    title,
    lines: [message],
    buttons: actions.flatMap(({ action, label }) => {
      const onPress = handlers[action] ?? null;
      return onPress === null ? [] : [{ key: action, label, onPress }];
    }),
  };
}
