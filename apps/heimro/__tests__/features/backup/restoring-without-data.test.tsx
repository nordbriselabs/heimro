// "Backup wiederherstellen" where the app found no data (#518, ADR-0057): the real screen below the real view
// of a restore, with the real question and slot. The file dialog, the copies and the restore are fakes; the
// whole way over real files is in `__tests__/app/restore-without-data.test.tsx`. What must never happen: a
// restore of the other kind than the one confirmed, or a proposal to delete a last copy. Synthetic data only.
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { ScrollView } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { BackupScreen } from '../../../features/backup/backup-screen';
import { RestoreCovered } from '../../../features/backup/restore-cover';
import { takeRestoreFollowUp } from '../../../features/backup/restore-follow-up';
import type { BackupService } from '../../../features/backup/use-backup';
import type { LiveRestoreResult } from '../../../services/backup/expo-restore';
import { runShownRestore } from '../../../services/backup/shown-restore';
import { spyOnAlert, type AlertSpy } from '../../../test-support/alert-spy';
import { dataFoldersOf } from '../../../test-support/data-folders';
import { failedStart } from '../../../test-support/failed-start';
import { blur } from '../../../test-support/fake-focus';
import { keptBackupsOf } from '../../../test-support/kept-backups';
import { NO_RESTORE } from '../../../test-support/no-restore-service';
import { safetyBackupsOf } from '../../../test-support/safety-backups';

jest.mock('expo-router', () => ({
  router: { push: jest.fn(), navigate: jest.fn() },
  useFocusEffect: jest.requireActual<typeof import('../../../test-support/fake-focus')>(
    '../../../test-support/fake-focus',
  ).fakeUseFocusEffect,
}));

const RESTORE = 'Backup wiederherstellen';
const QUESTION = 'Backup wiederherstellen?';
const YES = 'Wiederherstellen';
const SHARE_FIRST = 'Zuerst teilen';
const CANCEL = 'Abbrechen';
const RETRY = 'Erneut versuchen';
const SUPPORT_DATA = 'Daten für den Support teilen';
const TAKEN_AT = new Date(2026, 11, 1, 9, 5).getTime();
const DATE = 'Dienstag, 1. Dezember 2026, 09:05 Uhr';

const UNCHANGED = failedStart('data-folder-unexpected');
const PROTECTION = { missingFiles: null, protectedFolders: [], warnings: [] };
const UNDONE: LiveRestoreResult = {
  outcome: { status: 'undone', check: 'files', started: UNCHANGED, protection: PROTECTION },
  database: UNCHANGED,
};
const NO_SPACE: LiveRestoreResult = {
  outcome: {
    status: 'failed',
    step: 'R1-R7',
    failure: { code: 'insufficient-storage', bytesNeeded: 5_000_000, bytesAvailable: 1 },
  },
  database: UNCHANGED,
};

let alert: AlertSpy;
/** Whether the copy of the chosen file is there. */
let hasFile: boolean;
let isOffered: boolean;
let scrollTo: ReturnType<typeof jest.spyOn>;
let result: LiveRestoreResult;
const startRestoreWithoutData = jest.fn<BackupService['startRestoreWithoutData']>();
const startRestore = jest.fn<BackupService['startRestore']>();
const choose = jest.fn<ReturnType<BackupService['createFileChoice']>['choose']>();

const service = (): BackupService => ({
  ...NO_RESTORE,
  noBackupReason: () => 'data-folder-unexpected',
  isRestoreOffered: () => false,
  isRestoreWithoutDataOffered: () => isOffered,
  createFileChoice: () => ({
    choose,
    giveUp: () => {
      hasFile = false;
    },
    leave: () => {
      hasFile = false;
    },
  }),
  startRestore,
  startRestoreWithoutData,
  repairProblem: () => null,
  create: () => Promise.reject(new Error('test: no backup expected')),
  share: () => Promise.resolve(),
  keptBackups: () =>
    Promise.resolve(keptBackupsOf([{ takenAt: TAKEN_AT, shareablePath: '/manual/1.zip' }])),
  isDataOpen: () => false,
  deleteBackup: () => Promise.reject(new Error('test: no delete expected')),
  // That of an unfinished restore is in no list.
  finishedSafetyBackups: () => ['pending'],
  safetyBackups: () =>
    Promise.resolve(
      safetyBackupsOf([{ backup: 'safety', date: { kind: 'data-from', at: TAKEN_AT } }]),
    ),
  deleteSafetyBackup: () => Promise.reject(new Error('test: no delete expected')),
  dataFoldersAside: () =>
    Promise.resolve(dataFoldersOf([{ deletableName: `data.damaged-${TAKEN_AT}` }])),
  deleteDataFolderAside: () => Promise.reject(new Error('test: no delete expected')),
  copySafetyBackup: () => Promise.reject(new Error('test: no copy expected')),
  shareSafetyBackupCopy: () => Promise.reject(new Error('test: no copy expected')),
  discardSafetyBackupCopy: () => Promise.resolve(),
  writeSupportData: () => Promise.reject(new Error('test: no support data expected')),
  shareSupportData: () => Promise.reject(new Error('test: no support data expected')),
  discardSupportData: () => Promise.resolve(true),
  contactSupport: () => Promise.resolve(),
  openStorageSettings: null,
});

async function settle(): Promise<void> {
  await act(async () => {
    for (let round = 0; round < 5; round += 1) {
      await new Promise<void>((resolve) => setTimeout(() => resolve(), 0));
    }
  });
}

async function open(overrides: Partial<BackupService> = {}): Promise<void> {
  await render(
    <SafeAreaProvider
      initialMetrics={{
        frame: { x: 0, y: 0, width: 320, height: 640 },
        insets: { top: 0, bottom: 0, left: 0, right: 0 },
      }}
    >
      <RestoreCovered service={{ contactSupport: () => undefined, openStorageSettings: null }}>
        <BackupScreen service={{ ...service(), ...overrides }} />
      </RestoreCovered>
    </SafeAreaProvider>,
  );
  await settle();
}

const button = (name: string) => screen.getByRole('button', { name });
const noButton = (name: string) => screen.queryByRole('button', { name });
async function press(name: string): Promise<void> {
  await fireEvent.press(button(name));
  await settle();
}

beforeEach(() => {
  alert = spyOnAlert();
  scrollTo = jest.spyOn(ScrollView.prototype, 'scrollTo').mockImplementation(() => undefined);
  // The preset's own mock is shared by all tests.
  scrollTo.mockClear();
  hasFile = false;
  isOffered = true;
  result = UNDONE;
  startRestore.mockReset();
  choose.mockReset().mockImplementation(() => {
    hasFile = true;
    return Promise.resolve({
      kind: 'chosen',
      file: {
        restore: (run) => {
          if (!hasFile) return null;
          return run({
            open: () => {
              throw new Error('test: nothing reads the file');
            },
          });
        },
      },
    });
  });
  startRestoreWithoutData.mockReset().mockImplementation((_request, actions) =>
    runShownRestore(() => Promise.resolve(result), {
      onError: () => undefined,
      withoutData: true,
      actions,
    }),
  );
});

afterEach(() => {
  jest.restoreAllMocks();
  globalThis.__nordbriseHeimroShownRestore = undefined;
  takeRestoreFollowUp();
});

describe('the button', () => {
  it('stands below every way to share, and once only', async () => {
    await open();

    const names = screen
      .getAllByRole('button')
      .map(({ props }) => props.accessibilityLabel as string | undefined);
    const texts = JSON.stringify(screen.toJSON());
    const at = texts.indexOf(`"${RESTORE}"`);
    expect(screen.getAllByText(RESTORE)).toHaveLength(1);
    const shares = [
      SUPPORT_DATA,
      `Backup vom ${DATE} teilen`,
      `Sicherheits-Backup vom ${DATE} teilen`,
    ];
    for (const share of shares) {
      expect(button(share)).toBeOnTheScreen();
      expect(texts.indexOf(share)).toBeGreaterThan(-1);
      expect(texts.lastIndexOf(share)).toBeLessThan(at);
    }
    expect(names.filter((name) => name?.endsWith(' teilen')).length).toBeGreaterThan(1);
    expect(screen.getByText(/^Heimro findet auf diesem Gerät gerade keine Daten/)).toBeVisible();
    // It would say that data is replaced.
    expect(screen.queryByText(/Bevor Heimro Daten ersetzt/)).toBeNull();
  });

  it.each(['restore-recovery-failed', null, 'not-opened', 'check-stuck'] as const)(
    'is missing if the screen is in another state, whatever the device says: %s',
    async (reason) => {
      await open({ noBackupReason: () => reason });

      expect(noButton(RESTORE)).toBeNull();
    },
  );

  it('opens no file dialog once the state is another one', async () => {
    await open();
    isOffered = false;

    await press(RESTORE);

    expect(choose).not.toHaveBeenCalled();
  });
});

describe('the question', () => {
  it('says what stays, what to share first and why, and that no safety backup is made', async () => {
    await open();

    await press(RESTORE);

    const { title, message, buttons } = alert.last();
    expect(title).toBe(QUESTION);
    expect(message).toMatch(/können noch ältere Daten liegen[.] Sie bleiben dort/);
    expect(message).toContain('kein Sicherheits-Backup');
    expect(message).toMatch(/als Daten für den Support teilen.*späteres Update kann sie löschen/);
    expect(message).not.toMatch(/nur jetzt|nicht mehr/);
    expect(message).toMatch(/zuerst vorhandene Backups und die Daten für den Support teilen/);
    expect(buttons.map(({ text }) => text)).toEqual([SHARE_FIRST, CANCEL, YES]);
    expect(startRestoreWithoutData).not.toHaveBeenCalled();
  });

  it('starts only this kind of restore after a yes', async () => {
    await open();
    await press(RESTORE);

    await alert.press(YES);
    await settle();

    expect(startRestoreWithoutData).toHaveBeenCalledTimes(1);
    expect(startRestore).not.toHaveBeenCalled();
  });

  // What the user confirmed counts: the service then refuses what does not fit the state any more.
  it('stays of that kind if the other one is offered by the time of the yes', async () => {
    let isReplacing = false;
    await open({ isRestoreOffered: () => isReplacing });
    await press(RESTORE);
    isReplacing = true;

    await alert.press(YES);
    await settle();

    expect(startRestoreWithoutData).toHaveBeenCalledTimes(1);
    expect(startRestore).not.toHaveBeenCalled();
  });

  it('leads to the ways to share, starts nothing and gives the file up', async () => {
    await open();
    await press(RESTORE);

    await alert.press(SHARE_FIRST);
    await settle();

    expect(scrollTo).toHaveBeenCalledWith({ y: 0 });
    expect(hasFile).toBe(false);
    expect(startRestoreWithoutData).not.toHaveBeenCalled();
    expect(button(SUPPORT_DATA)).toBeEnabled();
    expect(button(RESTORE)).toBeEnabled();
  });

  it.each(['no', 'dismissed', 'left'])('starts nothing and gives the file up: %s', async (how) => {
    await open();
    await press(RESTORE);

    if (how === 'dismissed') await alert.dismiss();
    if (how === 'no') await alert.press(CANCEL);
    if (how === 'left') {
      await blur();
      await alert.press(YES);
    }
    await settle();

    expect(hasFile).toBe(false);
    expect(startRestoreWithoutData).not.toHaveBeenCalled();
    expect(scrollTo).not.toHaveBeenCalled();
  });
});

// ADR-0057 §6: that restore only reads the backup, so the lists offer it here as well (#517).
describe('a backup of the lists', () => {
  const RESTORE_MANUAL = `Backup vom ${DATE} wiederherstellen`;
  const RESTORE_SAFETY = `Sicherheits-Backup vom ${DATE} wiederherstellen`;
  const taken: BackupService['takeListedBackup'] = () => ({
    restore: (run) =>
      run({
        open: () => {
          throw new Error('test: nothing reads the file');
        },
      }),
  });

  it.each([RESTORE_MANUAL, RESTORE_SAFETY])(
    'gets the same question and the same start, without a file dialog: %s',
    async (name) => {
      await open({ takeListedBackup: taken });

      await press(name);

      expect(alert.last().title).toBe(QUESTION);
      expect(alert.last().message).not.toMatch(/ersetzt|späteren Datum/);
      const chosen = name.replace(' wiederherstellen', '');
      expect(alert.last().message).toContain(`Ausgewählt ist: ${chosen}.`);
      expect(startRestoreWithoutData).not.toHaveBeenCalled();
      await alert.press(YES);
      await settle();
      expect(startRestoreWithoutData).toHaveBeenCalledTimes(1);
      expect(startRestore).not.toHaveBeenCalled();
      expect(choose).not.toHaveBeenCalled();
    },
  );

  it('says before that a later one is there', async () => {
    await open({
      takeListedBackup: taken,
      keptBackups: () =>
        Promise.resolve(
          keptBackupsOf([
            { takenAt: TAKEN_AT + 86_400_000, shareablePath: '/manual/2.zip' },
            { takenAt: TAKEN_AT, shareablePath: '/manual/1.zip' },
          ]),
        ),
    });

    await press(RESTORE_MANUAL);

    expect(alert.last().message).toMatch(/Backup mit einem späteren Datum.*1[.] Dezember 2026/);
  });

  it('brings the message into view, which stands below the lists here', async () => {
    await open({ takeListedBackup: () => null });
    let section = screen.getByText(/^Heimro findet auf diesem Gerät gerade keine Daten/).parent;
    while (section !== null && section.props.onLayout === undefined) section = section.parent;
    if (section === null) throw new Error('test: no section');
    await fireEvent(section, 'layout', { nativeEvent: { layout: { y: 777 } } });

    await press(RESTORE_MANUAL);

    expect(screen.getByText(/^Dieses Backup liegt nicht mehr so auf dem Gerät/)).toBeVisible();
    expect(scrollTo).toHaveBeenCalledWith({ y: 777 });
    expect(alert.shown()).toEqual([]);
  });

  it('is not offered once the state is another one', async () => {
    isOffered = false;
    await open({ takeListedBackup: taken });

    expect(noButton(RESTORE_MANUAL)).toBeNull();
    expect(noButton(RESTORE_SAFETY)).toBeNull();
    expect(button(`Backup vom ${DATE} teilen`)).toBeOnTheScreen();
  });
});

describe('the result', () => {
  async function restore(): Promise<void> {
    await open();
    await press(RESTORE);
    await alert.press(YES);
    await settle();
  }

  it('offers another try with the same file after an undone one', async () => {
    await restore();
    expect(screen.getByText('Wiederherstellung nicht abgeschlossen')).toBeOnTheScreen();

    await press(RETRY);

    expect(startRestoreWithoutData).toHaveBeenCalledTimes(2);
    expect(choose).toHaveBeenCalledTimes(1);
  });

  it('never proposes to delete a backup: each may be the last copy', async () => {
    result = NO_SPACE;
    await restore();

    expect(screen.getByText(/zu wenig Speicher frei/)).toBeOnTheScreen();
    expect(noButton('Altes Backup zum Löschen auswählen')).toBeNull();
    expect(button(RETRY)).toBeOnTheScreen();
  });
});
