// Lives outside `app/` on purpose: Expo Router treats every file in `app/` as a route.
import { describe, expect, it, jest } from '@jest/globals';
import { act, fireEvent, render } from '@testing-library/react-native';
import { Slot } from 'expo-router';
import { Alert } from 'react-native';

import RootLayout from '../../app/_layout';
import { backupExclusionCheckItem } from '../../modules/backup-exclusion/check-menu';
import { documentPickerCheckItem } from '../../modules/document-picker/check-menu';
import { documentViewerCheckItems } from '../../modules/document-viewer/check-menu';
import { restoreLatchItems } from '../../modules/stored-file-stat/restore-latch-menu';
import { runtimeCountItem } from '../../modules/stored-file-stat/runtime-count-menu';
import { registerStoredFileStatSelfTest } from '../../modules/stored-file-stat/self-test-menu';
import { storedFileWriteSelfTestItem } from '../../modules/stored-file-stat/write-self-test-menu';
import { repairBehindNotice } from '../../services/app-start/app-start';
import { startLiveApp } from '../../services/app-start/live-app-start';
import {
  markFirstScreenShown,
  onInterruptedRestoreNotice,
} from '../../services/backup/expo-start-cleanup';
import type { InterruptedRestoreNotice } from '../../services/backup/restore-notice';
import type { RestoreRecoveryRunResult } from '../../services/backup/run-restore-recovery';
import type { DataAccess } from '../../services/data-access/data-access';
import { useDataAccess } from '../../services/data-access/data-access-context';
import { liveDataAccess } from '../../services/data-access/live-data-access';
import type { StartedDatabase } from '../../services/database/start-database';

// The real start opens native modules; its order is tested in app-start.test.ts, the whole in
// real-start.test.tsx and repair-start.test.tsx.
jest.mock('../../services/app-start/live-app-start', () => ({
  startLiveApp: jest.fn(),
  liveRepairProblem: jest.fn(() => null),
  showLiveRepairResult: jest.fn(),
}));
// The factory runs before the imports above, so it holds its own value.
jest.mock('../../services/data-access/live-data-access', () => ({
  liveDataAccess: jest.fn(() => ({ kind: 'unavailable', reason: 'unexpected' })),
}));
// The real run takes the data lock and touches the file system; its wiring is tested in
// expo-start-cleanup.test.ts.
jest.mock('../../services/backup/expo-start-cleanup', () => ({
  markFirstScreenShown: jest.fn(),
  onInterruptedRestoreNotice: jest.fn(() => () => undefined),
}));
// The real registration talks to expo-dev-client; its wiring is tested in
// stored-file-stat-self-test-menu.test.ts.
jest.mock('../../modules/stored-file-stat/self-test-menu', () => ({
  registerStoredFileStatSelfTest: jest.fn(),
}));
// No navigation container in this test; the slot itself is Expo Router's.
jest.mock('expo-router', () => ({ Slot: jest.fn(() => null) }));

describe('RootLayout', () => {
  it('starts the app once when it loads, before it asks for any data, not again on render', async () => {
    expect(startLiveApp).toHaveBeenCalledTimes(1);
    expect(liveDataAccess).not.toHaveBeenCalled();

    await render(<RootLayout />);

    expect(Slot).toHaveBeenCalled();
    expect(startLiveApp).toHaveBeenCalledTimes(1);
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

  it('gives the start cleanup the signal "first screen shown" when the screens are mounted', async () => {
    jest.mocked(markFirstScreenShown).mockClear();

    await render(<RootLayout />);

    expect(markFirstScreenShown).toHaveBeenCalledTimes(1);
  });

  it('draws no screen, reads no data and gives no such signal while a repair runs (#304)', async () => {
    let endRepair: (result: RestoreRecoveryRunResult) => void = () => undefined;
    let drawn = false;
    const started: StartedDatabase = {
      status: {
        kind: 'failed',
        reason: 'restore-recovery-failed',
        restartRequired: false,
        storageFull: false,
        bytesNeeded: null,
      },
      connection: null,
      dataFolder: 'unexpected',
    };
    const repair = repairBehindNotice({
      recoveryNeed: () => 'needed',
      holdUnopenedStart: () => undefined,
      runRepair: (noticeDrawn) => {
        void noticeDrawn.then(() => (drawn = true));
        return new Promise((resolve) => (endRepair = resolve));
      },
      retryRepair: () => Promise.reject(new Error('test: no retry expected')),
      resetCountersOfReplacedData: () => undefined,
      renewDataAccess: () => undefined,
      requestStartCleanup: () => undefined,
      requestStartHousekeeping: () => undefined,
    });
    const onlyWithScreens = [
      jest.mocked(Slot),
      jest.mocked(liveDataAccess),
      jest.mocked(markFirstScreenShown),
      jest.mocked(onInterruptedRestoreNotice),
    ];
    for (const mock of onlyWithScreens) mock.mockClear();

    const screen = await render(<RootLayout />);

    expect(screen.getByText('Wiederherstellung wird abgeschlossen')).toBeOnTheScreen();
    for (const mock of onlyWithScreens) expect(mock).not.toHaveBeenCalled();
    expect(drawn).toBe(false);
    if (screen.root === null) throw new Error('test: nothing drawn');
    await fireEvent(screen.root, 'layout');
    expect(drawn).toBe(true);

    await act(async () => {
      endRepair({ status: 'not-needed', started });
      await repair;
    });

    expect(screen.queryByText('Wiederherstellung wird abgeschlossen')).toBeNull();
    expect(Slot).toHaveBeenCalled();
    expect(markFirstScreenShown).toHaveBeenCalledTimes(1);
  });

  it.each<[InterruptedRestoreNotice, RegExp]>([
    ['unchanged', /Die Daten sind unverändert/],
    // It must not say that nothing changed (ADR-0055, remaining risks 1 and 2).
    ['entries-aside', /^(?!.*unverändert).*können fehlen.*Backup-Bildschirm.*nicht öffnen/],
    // It must not say either which data is shown, or that a folder was set aside already (#527). Its only
    // word on deleting is not to.
    [
      'unclear',
      /^(?!.*(unverändert|rückgängig|beiseite|(?<!nicht )löschen)).*nicht sicher sagen.*die Wiederherstellung erneut starten.*Support kontaktieren/,
    ],
  ])('shows the notice about an interrupted restore in German: %s', async (notice, text) => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    const unsubscribe = jest.fn();
    let show: (notice: InterruptedRestoreNotice) => void = () => undefined;
    jest.mocked(onInterruptedRestoreNotice).mockImplementationOnce((listener) => {
      show = listener;
      return unsubscribe;
    });

    const screen = await render(<RootLayout />);
    expect(alert).not.toHaveBeenCalled();
    show(notice);

    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert).toHaveBeenCalledWith(
      'Wiederherstellung wurde unterbrochen',
      expect.stringMatching(text),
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

  it('registers the write self-test, the backup-exclusion check, the restart latch, the earlier runtime, the document viewer and the document picker in the same call (ADR-0040 §5, ADR-0039 §4, ADR-0046 §5, #351, ADR-0060 §10, ADR-0044)', () => {
    expect(registerStoredFileStatSelfTest).toHaveBeenCalledWith([
      storedFileWriteSelfTestItem,
      backupExclusionCheckItem,
      ...restoreLatchItems,
      runtimeCountItem,
      ...documentViewerCheckItems,
      documentPickerCheckItem,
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
