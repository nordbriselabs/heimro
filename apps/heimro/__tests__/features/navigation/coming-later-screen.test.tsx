import { describe, expect, it } from '@jest/globals';
import { render, screen } from '@testing-library/react-native';

import { ComingLaterScreen } from '../../../features/navigation/coming-later-screen';

describe('ComingLaterScreen', () => {
  it('shows the tab title as heading and says in German that the area comes later', async () => {
    await render(<ComingLaterScreen title="tabs.search.title" message="tabs.search.comingLater" />);

    expect(screen.getByRole('header', { name: 'Suche' })).toBeOnTheScreen();
    expect(
      screen.getByText('Die Suche ist noch in Arbeit und kommt mit einem der nächsten Updates.'),
    ).toBeOnTheScreen();
  });
});
