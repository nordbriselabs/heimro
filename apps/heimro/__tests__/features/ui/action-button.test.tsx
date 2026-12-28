import { describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';

import { ActionButton } from '../../../features/ui/action-button';
import { colors } from '../../../features/ui/theme';
import { AA_TEXT, contrast } from '../../../test-support/contrast';

/** The responder event of a finger touching down, as React Native's Pressability reads it. */
const TOUCH_DOWN = {
  nativeEvent: {
    touches: [],
    changedTouches: [],
    pageX: 0,
    pageY: 0,
    locationX: 0,
    locationY: 0,
    timestamp: 0,
  },
  persist: () => undefined,
  currentTarget: { measure: () => undefined },
};

const KINDS = ['primary', 'secondary', 'destructive'] as const;

async function renderButton(onPress = jest.fn()) {
  await render(<ActionButton label="Zu Home" onPress={onPress} />);
  return screen.getByRole('button', { name: 'Zu Home' });
}

const buttonStyle = () => StyleSheet.flatten(screen.getByRole('button').props.style);
const labelStyle = (label: string) => StyleSheet.flatten(screen.getByText(label).props.style);

describe('ActionButton', () => {
  it('is a button named by its label and calls onPress', async () => {
    const onPress = jest.fn();
    const button = await renderButton(onPress);

    await fireEvent.press(button);

    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('lets a screen reader say its own label instead of the visible one', async () => {
    await render(
      <ActionButton
        label="+ Raum"
        accessibilityLabel="Raum anlegen in Keller"
        onPress={jest.fn()}
      />,
    );

    expect(screen.getByText('+ Raum')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Raum anlegen in Keller' })).toBeOnTheScreen();
  });

  it('is the primary action unless told otherwise', async () => {
    await renderButton();

    expect(buttonStyle().backgroundColor).toBe(colors.primary);
    expect(labelStyle('Zu Home').color).toBe(colors.textOnPrimary);
  });

  it.each([
    ['secondary', colors.text],
    ['destructive', colors.textDanger],
  ] as const)('draws the %s kind grey with its own label colour', async (kind, color) => {
    await render(<ActionButton label="Los" kind={kind} onPress={jest.fn()} />);

    expect(buttonStyle().backgroundColor).toBe(colors.surface);
    expect(labelStyle('Los').color).toBe(color);
  });

  it.each(KINDS)(
    'has a touch target of at least 48 and AA contrast at rest and while pressed (%s)',
    async (kind) => {
      await render(<ActionButton label="Los" kind={kind} onPress={jest.fn()} />);

      const atRest = buttonStyle();
      // The finger touches down: Pressable shows its pressed style until it is released.
      await fireEvent(screen.getByRole('button'), 'responderGrant', TOUCH_DOWN);
      const whilePressed = buttonStyle();

      expect(whilePressed.backgroundColor).not.toBe(atRest.backgroundColor);
      for (const style of [atRest, whilePressed]) {
        expect(style.minHeight).toBeGreaterThanOrEqual(48);
        expect(style.minWidth).toBeGreaterThanOrEqual(48);
        // Grows with a large system font instead of cutting the label off.
        expect(style).not.toHaveProperty('height');
        expect(style).not.toHaveProperty('maxHeight');
        expect(contrast(labelStyle('Los').color, style.backgroundColor)).toBeGreaterThanOrEqual(
          AA_TEXT,
        );
      }
    },
  );

  it.each(KINDS)(
    'stays in place when disabled, says so to a screen reader, ignores a press and keeps AA contrast (%s)',
    async (kind) => {
      const onPress = jest.fn();
      await render(<ActionButton label="Los" kind={kind} onPress={jest.fn()} />);
      const enabled = { ...buttonStyle(), label: labelStyle('Los').color };
      await screen.rerender(<ActionButton label="Los" kind={kind} onPress={onPress} disabled />);
      const button = screen.getByRole('button', { name: 'Los' });

      await fireEvent.press(button);

      expect(button).toBeDisabled();
      expect(onPress).not.toHaveBeenCalled();
      const { backgroundColor } = buttonStyle();
      const { color } = labelStyle('Los');
      expect([backgroundColor, color]).not.toEqual([enabled.backgroundColor, enabled.label]);
      expect(contrast(color, backgroundColor)).toBeGreaterThanOrEqual(AA_TEXT);
    },
  );

  it('is enabled unless told otherwise', async () => {
    await renderButton();

    expect(screen.getByRole('button', { name: 'Zu Home' })).toBeEnabled();
  });
});
