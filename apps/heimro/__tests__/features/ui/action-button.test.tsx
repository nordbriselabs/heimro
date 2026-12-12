import { describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';

import { ActionButton } from '../../../features/ui/action-button';

/** WCAG relative luminance of a `#RRGGBB` colour. */
function luminance(hex: string): number {
  const channels = [1, 3, 5].map((start) => {
    const value = Number.parseInt(hex.slice(start, start + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  const [red = 0, green = 0, blue = 0] = channels;
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

/** WCAG contrast ratio of two `#RRGGBB` colours. */
function contrast(first: string, second: string): number {
  const [lighter, darker] = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return ((lighter ?? 0) + 0.05) / ((darker ?? 0) + 0.05);
}

const WCAG_AA_NORMAL_TEXT = 4.5;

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

async function renderButton(onPress = jest.fn()) {
  await render(<ActionButton label="Zu Home" onPress={onPress} />);
  return screen.getByRole('button', { name: 'Zu Home' });
}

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

  it('has a touch target of at least 48 and AA contrast at rest and while pressed', async () => {
    await renderButton();
    const labelColor = String(StyleSheet.flatten(screen.getByText('Zu Home').props.style).color);
    const buttonStyle = () => StyleSheet.flatten(screen.getByRole('button').props.style);

    const atRest = buttonStyle();
    // The finger touches down: Pressable shows its pressed style until it is released.
    await fireEvent(screen.getByRole('button'), 'responderGrant', TOUCH_DOWN);
    const whilePressed = buttonStyle();

    expect(whilePressed.backgroundColor).not.toBe(atRest.backgroundColor);
    for (const { minHeight, minWidth, backgroundColor } of [atRest, whilePressed]) {
      expect(minHeight).toBeGreaterThanOrEqual(48);
      expect(minWidth).toBeGreaterThanOrEqual(48);
      expect(contrast(labelColor, String(backgroundColor))).toBeGreaterThanOrEqual(
        WCAG_AA_NORMAL_TEXT,
      );
    }
  });

  it('stays in place when disabled, says so to a screen reader, ignores a press and keeps AA contrast', async () => {
    const onPress = jest.fn();
    await render(<ActionButton label="Nach oben" onPress={onPress} disabled />);
    const button = screen.getByRole('button', { name: 'Nach oben' });

    await fireEvent.press(button);

    expect(button).toBeDisabled();
    expect(onPress).not.toHaveBeenCalled();
    const labelColor = String(StyleSheet.flatten(screen.getByText('Nach oben').props.style).color);
    const { backgroundColor } = StyleSheet.flatten(button.props.style);
    expect(contrast(labelColor, String(backgroundColor))).toBeGreaterThanOrEqual(
      WCAG_AA_NORMAL_TEXT,
    );
  });

  it('is enabled unless told otherwise', async () => {
    await renderButton();

    expect(screen.getByRole('button', { name: 'Zu Home' })).toBeEnabled();
  });
});
