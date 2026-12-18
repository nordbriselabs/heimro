/**
 * Spies on React Native's `Alert.alert`, which `askWithAlert` shows dialogs with, and presses its
 * buttons by label inside `act`, so a screen test can answer a dialog as the user would. Outside
 * `__tests__/`, because Jest runs every file there as a test file. Import it from tests only.
 */
import { jest } from '@jest/globals';
import { act } from '@testing-library/react-native';
import { Alert, type AlertButton, type AlertOptions } from 'react-native';

/** One dialog as `Alert.alert` got it. */
export interface ShownAlert {
  readonly title: string | null | undefined;
  readonly message: string | null | undefined;
  readonly buttons: readonly AlertButton[];
  readonly options: AlertOptions | undefined;
}

/** The spy with what the test reads and does. */
export interface AlertSpy {
  /** Every dialog shown, in order. */
  shown(): readonly ShownAlert[];
  /** The last dialog shown; throws if there is none. */
  last(): ShownAlert;
  /** Presses the button `label` of the last dialog and lets the flow run on. */
  press(label: string): Promise<void>;
  /** Closes the last dialog without a button (Android's back button). */
  dismiss(): Promise<void>;
}

/** Replaces `Alert.alert` until `jest.restoreAllMocks()`. */
export function spyOnAlert(): AlertSpy {
  const spy = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  const shown = (): ShownAlert[] =>
    spy.mock.calls.map(([title, message, buttons, options]) => ({
      title,
      message,
      buttons: buttons ?? [],
      options,
    }));
  const last = (): ShownAlert => {
    const dialog = shown().at(-1);
    if (dialog === undefined) throw new Error('test: Alert.alert was not called');
    return dialog;
  };
  return {
    shown,
    last,
    press: async (label) => {
      const button = last().buttons.find(({ text }) => text === label);
      if (button === undefined) throw new Error(`test: the dialog has no button ${label}`);
      await act(async () => {
        button.onPress?.();
        await Promise.resolve();
      });
    },
    dismiss: async () => {
      await act(async () => {
        last().options?.onDismiss?.();
        await Promise.resolve();
      });
    },
  };
}
