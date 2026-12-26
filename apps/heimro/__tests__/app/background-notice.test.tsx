// The messages about an interrupted restore while the app is not in the foreground (#488): the real root
// layout and slots, with an `AppState` that the test moves. The whole start is tested in
// repair-start.test.tsx. Synthetic data.
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, render } from '@testing-library/react-native';
import { Alert, AppState, type AppStateStatus } from 'react-native';

import RootLayout from '../../app/_layout';
import {
  raiseInterruptedRestoreNotice,
  type InterruptedRestoreNotice,
} from '../../services/backup/restore-notice';

/** The result of the start repair that nobody was told yet, and what was recorded as shown. */
const mockRepair: { result: 'undone' | null } = { result: null };
const mockRecordShown = jest.fn();

jest.mock('../../services/app-start/live-app-start', () => ({
  startLiveApp: jest.fn(),
  liveRepairProblem: jest.fn(() => null),
  // As the real one does over an open database.
  showLiveRepairResult: (show: (result: 'undone') => void) => {
    const { result } = mockRepair;
    if (result === null) return;
    mockRepair.result = null;
    show(result);
    mockRecordShown('result');
  },
}));
jest.mock('../../services/data-access/live-data-access', () => ({
  liveDataAccess: jest.fn(() => ({ kind: 'unavailable', reason: 'unexpected' })),
}));
jest.mock('../../services/backup/expo-start-cleanup', () => ({
  markFirstScreenShown: jest.fn(),
  // The real slot; only the file that records it is replaced.
  onInterruptedRestoreNotice: (show: (notice: InterruptedRestoreNotice) => void) =>
    jest
      .requireActual<typeof import('../../services/backup/restore-notice')>(
        '../../services/backup/restore-notice',
      )
      .showInterruptedRestoreNotice({ show, recordShown: () => mockRecordShown('notice') }),
}));
jest.mock('../../modules/stored-file-stat/self-test-menu', () => ({
  registerStoredFileStatSelfTest: jest.fn(),
}));
jest.mock('expo-router', () => ({ Slot: () => null }));

const UNDONE = 'Wiederherstellung rückgängig gemacht';
const INTERRUPTED = 'Wiederherstellung wurde unterbrochen';

const listeners = new Set<(state: AppStateStatus) => void>();
const titles = () => jest.mocked(Alert.alert).mock.calls.map(([title]) => title);

/** The system moves the app; React Native updates `currentState` before it tells any listener. */
const appGoes = (state: AppStateStatus) =>
  act(() => {
    AppState.currentState = state;
    for (const listener of [...listeners]) listener(state);
  });

beforeEach(() => {
  jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
    const changed = listener as (state: AppStateStatus) => void;
    listeners.add(changed);
    return { remove: () => void listeners.delete(changed) };
  });
});

afterEach(() => {
  jest.restoreAllMocks();
  mockRecordShown.mockClear();
  mockRepair.result = null;
  listeners.clear();
  AppState.currentState = 'active';
  globalThis.__nordbriseHeimroRestoreNotice = undefined;
});

// `inactive` is iOS only; `unknown` is what React Native says before it knows.
describe.each(['background', 'inactive', 'unknown'] as const)('while the app is %s', (state) => {
  it('neither shows nor records the result of the repair, and does both once it is active', async () => {
    AppState.currentState = state;
    mockRepair.result = 'undone';

    await render(<RootLayout />);
    expect(titles()).toEqual([]);
    expect(mockRecordShown).not.toHaveBeenCalled();

    await appGoes('active');
    expect(titles()).toEqual([UNDONE]);
    expect(mockRecordShown.mock.calls).toEqual([['result']]);
  });

  it('neither shows nor records the notice, and does both once it is active', async () => {
    await render(<RootLayout />);
    await appGoes(state);

    await act(() => raiseInterruptedRestoreNotice('unchanged'));
    expect(titles()).toEqual([]);
    expect(mockRecordShown).not.toHaveBeenCalled();

    await appGoes('active');
    expect(titles()).toEqual([INTERRUPTED]);
    expect(mockRecordShown.mock.calls).toEqual([['notice']]);
  });
});

it('shows each once, however often the app comes back', async () => {
  AppState.currentState = 'background';
  mockRepair.result = 'undone';
  await render(<RootLayout />);
  await act(() => raiseInterruptedRestoreNotice('entries-aside'));

  await appGoes('active');
  await appGoes('background');
  await appGoes('active');
  // The notice still waits for the dialog, which stays open over all that.
  expect(titles()).toEqual([UNDONE]);

  const [, , buttons] = jest.mocked(Alert.alert).mock.calls[0] ?? [];
  await act(() => buttons?.[0]?.onPress?.());
  await appGoes('background');
  await appGoes('active');
  expect(titles()).toEqual([UNDONE, INTERRUPTED]);
});

it('stops listening once the layout is gone', async () => {
  const app = await render(<RootLayout />);
  expect(listeners.size).toBe(1);

  await app.unmount();

  expect(listeners.size).toBe(0);
});
