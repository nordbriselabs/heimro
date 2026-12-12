/**
 * Dialogs that a flow awaits: the flow builds a `Dialog` with texts ready to show and gets the
 * user's choice back through an injected `AskDialog`, so it never knows the platform dialog and
 * its tests answer with a fake. `askWithAlert` is the app's `AskDialog`.
 */
import { Alert } from 'react-native';

/** A button of a dialog: what choosing it means, its label, and how the platform shows it. */
export interface DialogButton<Choice extends string> {
  readonly choice: Choice;
  readonly label: string;
  /** `cancel` and `destructive` map to the iOS button styles; `default` is a plain button. */
  readonly style: 'default' | 'cancel' | 'destructive';
}

/** A dialog with texts ready to show. */
export interface Dialog<Choice extends string> {
  readonly title: string;
  readonly message: string;
  /**
   * The buttons in order, at most three: Android shows no more, as neutral, negative and
   * positive in that order.
   */
  readonly buttons: readonly DialogButton<Choice>[];
  /** What closing the dialog without a button means. */
  readonly dismissChoice: Choice;
}

/** Shows `dialog` and resolves with the choice of the button pressed, or its `dismissChoice`. */
export type AskDialog = <Choice extends string>(dialog: Dialog<Choice>) => Promise<Choice>;

/**
 * Adapter: shows `dialog` with React Native's `Alert.alert` and resolves once, with the button's
 * choice. On Android the dialog may also be closed with the back button or a tap outside it
 * (`cancelable`); that resolves with `dismissChoice`.
 */
export const askWithAlert: AskDialog = (dialog) =>
  new Promise((resolve) => {
    Alert.alert(
      dialog.title,
      dialog.message,
      dialog.buttons.map((button) => ({
        text: button.label,
        style: button.style,
        onPress: () => resolve(button.choice),
      })),
      { cancelable: true, onDismiss: () => resolve(dialog.dismissChoice) },
    );
  });
