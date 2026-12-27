// The message about a failed repair (#305) and the screens that show it instead of their data. The
// whole way from the start is in __tests__/app/repair-start.test.tsx.
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen, within } from '@testing-library/react-native';
import { router } from 'expo-router';
import type { ReactNode } from 'react';
import { AccessibilityInfo } from 'react-native';

import { REPAIR_FAILED_SCROLL_TEST_ID } from '../../../features/backup/repair-failed-notice';
import {
  RepairProblemProvider,
  type RepairProblemState,
} from '../../../features/backup/repair-problem-context';
import { PropertyOverviewScreen } from '../../../features/property-overview/property-overview-screen';
import { TrashScreen } from '../../../features/trash/trash-screen';
import type { DataAccess } from '../../../services/data-access/data-access';
import { DataAccessProvider } from '../../../services/data-access/data-access-context';
import { fakeReadAccess } from '../../../test-support/fake-read-access';

jest.mock('expo-router', () => ({
  router: { push: jest.fn() },
  useFocusEffect: jest.requireActual<typeof import('../../../test-support/fake-focus')>(
    '../../../test-support/fake-focus',
  ).fakeUseFocusEffect,
}));

const FAILED: DataAccess = { kind: 'unavailable', reason: 'restore-recovery-failed' };
const TITLE = 'Wiederherstellung nicht abgeschlossen';
const RESTART_TITLE = 'Bitte Heimro neu starten';

const retry = jest.fn();
const contactSupport = jest.fn<RepairProblemState['contactSupport']>();

function renderWith(
  problem: RepairProblemState['problem'],
  children: ReactNode,
  access: DataAccess = FAILED,
) {
  return render(
    <RepairProblemProvider value={{ problem, retry, contactSupport }}>
      <DataAccessProvider value={access}>{children}</DataAccessProvider>
    </RepairProblemProvider>,
  );
}

const buttons = () =>
  screen.getAllByRole('button').map((button) => button.props.accessibilityState.disabled);
const press = (name: string) => fireEvent.press(screen.getByRole('button', { name }));

beforeEach(() => {
  jest.clearAllMocks();
});

describe('RepairFailedNotice', () => {
  it('offers the retry, the support and what is left, and is read out', async () => {
    await renderWith({ kind: 'failed', failure: 'crash-guard' }, <PropertyOverviewScreen />);

    expect(screen.getByRole('header', { name: TITLE })).toBeOnTheScreen();
    expect(AccessibilityInfo.announceForAccessibility).toHaveBeenCalledWith(
      expect.stringContaining(TITLE),
    );
    expect(buttons()).toEqual([false, false, false]);
    await press('Erneut versuchen');
    expect(retry).toHaveBeenCalledTimes(1);
    await press('Support kontaktieren');
    expect(contactSupport).toHaveBeenCalledWith({
      code: 'restore-recovery-failed',
      details: ['crash-guard'],
    });
    await press('Backups und Daten teilen');
    expect(router.push).toHaveBeenCalledWith('/more/backup', { withAnchor: true });
  });

  it('shows the whole text and scrolls the buttons with it, for a small display or large font', async () => {
    await renderWith({ kind: 'failed', failure: 'crash-guard' }, <PropertyOverviewScreen />);

    const message = screen.getByText(/das Telefon neu starten.*Speicher freigeben.*Support/);
    expect(message.props.numberOfLines).toBeUndefined();
    expect(message.props.allowFontScaling).not.toBe(false);
    const scroll = within(screen.getByTestId(REPAIR_FAILED_SCROLL_TEST_ID));
    expect(scroll.getByText(message.props.children)).toBeOnTheScreen();
    expect(scroll.getAllByRole('button')).toHaveLength(3);
  });

  it('has no retry once only a restart helps, also over data that did load', async () => {
    await renderWith(
      { kind: 'restart-required', failure: null },
      <PropertyOverviewScreen />,
      fakeReadAccess({}),
    );

    expect(screen.getByRole('header', { name: RESTART_TITLE })).toBeOnTheScreen();
    expect(screen.queryByText('Zuhause anlegen')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Erneut versuchen' })).toBeNull();
    expect(buttons()).toHaveLength(2);
    await press('Support kontaktieren');
    expect(contactSupport).toHaveBeenCalledWith({ code: 'restore-recovery-failed' });
  });

  it('stands in the trash too, instead of the general message', async () => {
    await renderWith({ kind: 'failed', failure: 'delete-marker' }, <TrashScreen />);

    expect(screen.getByRole('header', { name: TITLE })).toBeOnTheScreen();
    expect(screen.queryByText('Daten nicht geladen')).toBeNull();
  });
});
