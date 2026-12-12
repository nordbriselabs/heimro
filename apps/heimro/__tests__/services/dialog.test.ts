import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { Alert, type AlertButton, type AlertOptions } from 'react-native';

import { askWithAlert, type Dialog } from '../../services/dialog';

const DIALOG: Dialog<'share' | 'cancel' | 'create'> = {
  title: 'Titel',
  message: 'Nachricht',
  buttons: [
    { choice: 'share', label: 'Teilen', style: 'default' },
    { choice: 'cancel', label: 'Abbrechen', style: 'cancel' },
    { choice: 'create', label: 'Erstellen', style: 'destructive' },
  ],
  dismissChoice: 'cancel',
};

/** Spies on `Alert.alert` and returns what the last call showed. */
function spyOnAlert() {
  const spy = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  const lastCall = () => {
    const call = spy.mock.calls.at(-1);
    if (call === undefined) throw new Error('test: Alert.alert was not called');
    const [title, message, buttons, options] = call;
    return {
      title,
      message,
      buttons: (buttons ?? []) as AlertButton[],
      options: options as AlertOptions,
    };
  };
  return { spy, lastCall };
}

describe('askWithAlert', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('shows title, message and the buttons in order, with their iOS styles', () => {
    const { lastCall } = spyOnAlert();

    void askWithAlert(DIALOG);

    const shown = lastCall();
    expect(shown.title).toBe('Titel');
    expect(shown.message).toBe('Nachricht');
    expect(shown.buttons.map(({ text, style }) => [text, style])).toEqual([
      ['Teilen', 'default'],
      ['Abbrechen', 'cancel'],
      ['Erstellen', 'destructive'],
    ]);
    expect(shown.options.cancelable).toBe(true);
  });

  it.each([
    [0, 'share'],
    [1, 'cancel'],
    [2, 'create'],
  ])('resolves with the choice of the button pressed (%i)', async (index, choice) => {
    const { lastCall } = spyOnAlert();

    const answer = askWithAlert(DIALOG);
    lastCall().buttons[index]?.onPress?.();

    await expect(answer).resolves.toBe(choice);
  });

  it('resolves with the dismiss choice when the dialog is closed without a button', async () => {
    const { lastCall } = spyOnAlert();

    const answer = askWithAlert({ ...DIALOG, dismissChoice: 'share' });
    lastCall().options.onDismiss?.();

    await expect(answer).resolves.toBe('share');
  });
});
