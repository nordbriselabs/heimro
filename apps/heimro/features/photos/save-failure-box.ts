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

/** `text` as a box; a button whose handler is null is left out. */
export function saveFailureBox(
  { title, message, actions }: StoredFileSaveMessage,
  handlers: Readonly<Record<StoredFileSaveAction, (() => void) | null>>,
): Message {
  return {
    tone: 'error',
    title,
    lines: [message],
    buttons: actions.flatMap(({ action, label }) => {
      const onPress = handlers[action];
      return onPress === null ? [] : [{ key: action, label, onPress }];
    }),
  };
}
