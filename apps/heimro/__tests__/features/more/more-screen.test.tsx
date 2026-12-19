// The More tab's content (#189) without a navigator: its entry "Papierkorb" with its screen-reader
// texts, where it leads, and the note on the areas still to come below it.
import { describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';
import { StyleSheet } from 'react-native';

import { MoreScreen } from '../../../features/more/more-screen';

jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));

const COMING_LATER =
  'Weitere Funktionen wie Einstellungen, Backup und Export sind noch in Arbeit und kommen mit einem der nächsten Updates.';

describe('MoreScreen', () => {
  it('shows the entry "Papierkorb" above the note that more areas come later', async () => {
    await render(<MoreScreen />);

    // The title is in the stack's header: the screen draws none of its own under the status bar.
    expect(screen.queryByRole('header')).toBeNull();
    const entry = screen.getByRole('button', { name: 'Papierkorb' });
    expect(entry.props.accessibilityHint).toBe('Zeigt, was gelöscht wurde.');
    expect(screen.getByText(COMING_LATER)).toBeOnTheScreen();
    // In the order of the screen: the entry first, the note below it.
    const texts = screen
      .getAllByText(/^(Papierkorb|Weitere Funktionen)/)
      .map((node) => String(node.props.children));
    expect(texts).toEqual(['Papierkorb', COMING_LATER]);
  });

  it('gives the entry a touch target of at least 48 and shows the press', async () => {
    await render(<MoreScreen />);
    const entryStyle = () =>
      StyleSheet.flatten(screen.getByRole('button', { name: 'Papierkorb' }).props.style);

    const atRest = entryStyle();
    // The finger touches down: Pressable shows its pressed style until it is released.
    await fireEvent(screen.getByRole('button', { name: 'Papierkorb' }), 'responderGrant', {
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
    });

    expect(atRest.minHeight).toBeGreaterThanOrEqual(48);
    expect(entryStyle().backgroundColor).not.toBe(atRest.backgroundColor);
  });

  it('opens the trash screen', async () => {
    await render(<MoreScreen />);

    await fireEvent.press(screen.getByRole('button', { name: 'Papierkorb' }));

    expect(router.push).toHaveBeenCalledWith('/more/trash');
  });
});
