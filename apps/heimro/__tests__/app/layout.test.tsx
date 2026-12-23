// Lives outside `app/` on purpose: Expo Router treats every file in `app/` as a route.
import { describe, expect, it, jest } from '@jest/globals';
import { render } from '@testing-library/react-native';
import { Slot } from 'expo-router';
import { Alert } from 'react-native';

import RootLayout from '../../app/_layout';
import { backupExclusionCheckItem } from '../../modules/backup-exclusion/check-menu';
import { restoreLatchItems } from '../../modules/stored-file-stat/restore-latch-menu';
import { registerStoredFileStatSelfTest } from '../../modules/stored-file-stat/self-test-menu';
import { storedFileWriteSelfTestItem } from '../../modules/stored-file-stat/write-self-test-menu';
import {
  markFirstScreenShown,
  onInterruptedRestoreNotice,
  requestStartCleanup,
} from '../../services/backup/expo-start-cleanup';
import type { DataAccess } from '../../services/data-access/data-access';
import { useDataAccess } from '../../services/data-access/data-access-context';
import { liveDataAccess } from '../../services/data-access/live-data-access';
import { requestStartHousekeeping } from '../../services/housekeeping/expo-start-housekeeping';

// The real start opens native modules; its wiring is tested in live-data-access.test.ts and
// live-database.test.ts. The factory runs before the imports above, so it holds its own value.
jest.mock('../../services/data-access/live-data-access', () => ({
  liveDataAccess: jest.fn(() => ({ kind: 'unavailable', reason: 'unexpected' })),
}));
// The real run takes the data lock and touches the file system; its wiring is tested in
// expo-start-cleanup.test.ts.
jest.mock('../../services/backup/expo-start-cleanup', () => ({
  requestStartCleanup: jest.fn(() => Promise.resolve('done')),
  markFirstScreenShown: jest.fn(),
  onInterruptedRestoreNotice: jest.fn(() => () => undefined),
}));
// The real round takes the data lock and the live database; its wiring is tested in
// expo-start-housekeeping.test.ts.
jest.mock('../../services/housekeeping/expo-start-housekeeping', () => ({
  requestStartHousekeeping: jest.fn(() => new Promise(() => undefined)),
}));
// The real registration talks to expo-dev-client; its wiring is tested in
// stored-file-stat-self-test-menu.test.ts.
jest.mock('../../modules/stored-file-stat/self-test-menu', () => ({
  registerStoredFileStatSelfTest: jest.fn(),
}));
// No navigation container in this test; the slot itself is Expo Router's.
jest.mock('expo-router', () => ({ Slot: jest.fn(() => null) }));

describe('RootLayout', () => {
  it('starts the database once when the app loads, not again on render', async () => {
    expect(liveDataAccess).toHaveBeenCalledTimes(1);

    await render(<RootLayout />);

    expect(Slot).toHaveBeenCalled();
    expect(liveDataAccess).toHaveBeenCalledTimes(1);
  });

  it('hands every screen the data access of the start through the context', async () => {
    let seen: DataAccess | undefined;
    jest.mocked(Slot).mockImplementationOnce(() => {
      seen = useDataAccess();
      return <></>;
    });

    await render(<RootLayout />);

    expect(seen).toEqual({ kind: 'unavailable', reason: 'unexpected' });
  });

  it('requests the start cleanup once when the app loads, after the database start (ADR-0025)', async () => {
    expect(requestStartCleanup).toHaveBeenCalledTimes(1);
    expect(jest.mocked(liveDataAccess).mock.invocationCallOrder[0]).toBeLessThan(
      jest.mocked(requestStartCleanup).mock.invocationCallOrder[0] ?? 0,
    );

    await render(<RootLayout />);

    expect(requestStartCleanup).toHaveBeenCalledTimes(1);
  });

  it('requests the housekeeping round once, after the database start and the start cleanup, without waiting for it (#192)', async () => {
    expect(requestStartHousekeeping).toHaveBeenCalledTimes(1);
    expect(jest.mocked(requestStartCleanup).mock.invocationCallOrder[0] ?? 0).toBeLessThan(
      jest.mocked(requestStartHousekeeping).mock.invocationCallOrder[0] ?? 0,
    );

    // The mocked round never settles, and the first screen renders all the same.
    await render(<RootLayout />);

    expect(Slot).toHaveBeenCalled();
    expect(requestStartHousekeeping).toHaveBeenCalledTimes(1);
  });

  it('gives the start cleanup the signal "first screen shown" when it mounts', async () => {
    jest.mocked(markFirstScreenShown).mockClear();

    await render(<RootLayout />);

    expect(markFirstScreenShown).toHaveBeenCalledTimes(1);
  });

  it('shows the notice about an interrupted restore in German when the start cleanup raises it', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    const unsubscribe = jest.fn();
    let show: () => void = () => undefined;
    jest.mocked(onInterruptedRestoreNotice).mockImplementationOnce((listener) => {
      show = listener;
      return unsubscribe;
    });

    const screen = await render(<RootLayout />);
    expect(alert).not.toHaveBeenCalled();
    show();

    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert).toHaveBeenCalledWith(
      'Wiederherstellung wurde unterbrochen',
      expect.stringContaining('Die Daten sind unverändert'),
      [{ text: 'OK' }],
    );
    await screen.unmount();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    alert.mockRestore();
  });

  it('registers the self-test dev-menu item once in development (#205)', async () => {
    // Jest runs with `__DEV__` true, as a development build does.
    expect(registerStoredFileStatSelfTest).toHaveBeenCalledTimes(1);

    await render(<RootLayout />);

    expect(registerStoredFileStatSelfTest).toHaveBeenCalledTimes(1);
  });

  it('registers the write self-test, the backup-exclusion check and the restart latch in the same call (ADR-0040 §5, ADR-0039 §4, ADR-0046 §5)', () => {
    expect(registerStoredFileStatSelfTest).toHaveBeenCalledWith([
      storedFileWriteSelfTestItem,
      backupExclusionCheckItem,
      ...restoreLatchItems,
    ]);
  });

  it('registers no self-test item in a release build', () => {
    const scope = globalThis as unknown as { __DEV__: boolean };
    const wasDevelopment = scope.__DEV__;
    scope.__DEV__ = false;
    try {
      jest.isolateModules(() => {
        const isolatedMenu = jest.requireMock<{ registerStoredFileStatSelfTest: jest.Mock }>(
          '../../modules/stored-file-stat/self-test-menu',
        );
        isolatedMenu.registerStoredFileStatSelfTest.mockClear();

        jest.requireActual('../../app/_layout');

        expect(isolatedMenu.registerStoredFileStatSelfTest).not.toHaveBeenCalled();
      });
    } finally {
      scope.__DEV__ = wasDevelopment;
    }
  });
});
