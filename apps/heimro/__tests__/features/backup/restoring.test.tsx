// "Backup wiederherstellen" on the backup screen (#516): the real screen below the real view of a restore,
// with the real choice of a file, confirmation and slot of the shown restore. The file dialog, the copies
// and the restore itself are fakes. What must never happen: a restore without "Ersetzen", an unencrypted
// copy that nobody deletes, and anything else of the screen next to it. Synthetic data only.
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { BackupScreen } from '../../../features/backup/backup-screen';
import { RestoreCovered } from '../../../features/backup/restore-cover';
import { takeRestoreFollowUp } from '../../../features/backup/restore-follow-up';
import type { BackupService } from '../../../features/backup/use-backup';
import type { RestoreService } from '../../../features/backup/use-restore';
import { createBackupFileChoice } from '../../../services/backup/backup-file-choice';
import type { LiveRestoreResult } from '../../../services/backup/expo-restore';
import type { CreateBackupOutcome } from '../../../services/backup/manual-backup';
import { SafetyBackupCopyError } from '../../../services/backup/safety-backup-copy';
import { ZipNotShareableError } from '../../../services/backup/shareable-zip';
import {
  forgetRestoreFailures,
  runShownRestore,
  shownRestore,
} from '../../../services/backup/shown-restore';
import { CheckStuckError } from '../../../services/backup/stuck-check';
import type { StartedDatabase } from '../../../services/database/start-database';
import type { FilePick } from '../../../services/files/expo-document-picker';
import { spyOnAlert, type AlertSpy } from '../../../test-support/alert-spy';
import { failedStart } from '../../../test-support/failed-start';
import { blur, refocus } from '../../../test-support/fake-focus';
import { keptBackupsOf } from '../../../test-support/kept-backups';
import { NO_RESTORE_WITHOUT_DATA } from '../../../test-support/no-restore-service';
import { safetyBackupsOf } from '../../../test-support/safety-backups';

jest.mock('expo-router', () => ({
  router: { push: jest.fn(), navigate: jest.fn() },
  useFocusEffect: jest.requireActual<typeof import('../../../test-support/fake-focus')>(
    '../../../test-support/fake-focus',
  ).fakeUseFocusEffect,
}));

const RESTORE = 'Backup wiederherstellen';
const CREATE = 'Backup erstellen';
const RETRY = 'Erneut versuchen';
const REPLACE = 'Ersetzen';
const CANCEL = 'Abbrechen';
const CONTINUE = 'Weiter';
const PICK_AGAIN = 'Datei erneut wählen';
const SHARE_SAFETY = 'Sicherheits-Backup teilen';
const SHARE_AGAIN = 'Erneut teilen';
const SUPPORT_DATA = 'Daten für den Support teilen';
const LOADING = /^Heimro lädt die gewählte Datei/;
const COPYING = /^Eine Kopie des Sicherheits-Backups wird erstellt/;
const QUESTION = 'Daten in Heimro ersetzen?';
const FILE_GONE = 'Datei bitte erneut wählen';
const NOT_STARTED = 'Wiederherstellung nicht gestartet';
const RUNNING = 'Backup wird wiederhergestellt';

/** Holds a path and a name, so a message that leaks one is found. */
const COPY_PATH = '/cache/DocumentPicker/3b241101-e2bb-4255-8caf-4136c566a961-Haus.zip';
const SAFETY_COPY = '/cache/shared-backup/Heimro-Sicherheits-Backup.zip';
const TAKEN_AT = new Date(2026, 11, 1, 9, 5).getTime();
const MANUAL_ZIP = '/documents/backups/manual/1/Heimro-Backup.zip';
const DELETE_MANUAL = 'Backup vom Dienstag, 1. Dezember 2026, 09:05 Uhr löschen';
const SHARE_MANUAL = 'Backup vom Dienstag, 1. Dezember 2026, 09:05 Uhr teilen';

const CLOSED = failedStart('unexpected');
const READY = { status: { kind: 'ready' } } as unknown as StartedDatabase;
const PROTECTION = { missingFiles: 0, protectedFolders: [], warnings: [] };

const end = (outcome: LiveRestoreResult['outcome']): LiveRestoreResult => ({
  outcome,
  database: CLOSED,
});
const FAILED = end({
  status: 'failed',
  step: 'R8',
  unreadable: null,
  restartFirst: false,
  failure: { code: 'archive-failed', step: 'B7', reason: 'error' },
});
const FILE_UNREADABLE = end({
  status: 'failed',
  step: 'R1-R7',
  failure: { code: 'restore-staging-failed', step: 'R2', source: 'picked-file' },
});
const TOO_LARGE: LiveRestoreResult = {
  outcome: {
    status: 'failed',
    step: 'R8',
    unreadable: null,
    restartFirst: false,
    failure: { code: 'backup-too-large', cap: 'entries', actual: 3, limit: 2 },
  },
  database: READY,
};
const UNDONE = end({ status: 'undone', check: 'open', started: READY, protection: PROTECTION });
const RESTORED = end({
  status: 'restored',
  missingFiles: 0,
  started: READY,
  protection: PROTECTION,
});

/** A promise the test settles. */
function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<T>((settle, fail) => {
    resolve = settle;
    reject = fail;
  });
  return { promise, resolve: (value: T) => resolve(value), reject: (e: unknown) => reject(e) };
}

/** Runs timers of 0 ms and promises until the flow waits for something else. */
async function settle(): Promise<void> {
  await act(async () => {
    for (let round = 0; round < 5; round += 1) {
      await new Promise<void>((resolve) => setTimeout(() => resolve(), 0));
    }
  });
}

const button = (name: string) => screen.getByRole('button', { name });
const noButton = (name: string) => screen.queryByRole('button', { name });
async function press(name: string): Promise<void> {
  await fireEvent.press(button(name));
  await settle();
}

let alert: AlertSpy;
/** The copies of picked files that nobody gave up yet, by number. */
let copies: Set<number>;
let picks: number;
/** The restores in order, each ended by the test. */
let restores: { readonly source: string; readonly end: (result: LiveRestoreResult) => void }[];
/** What the next picks give; a file if empty. */
let nextPicks: Promise<FilePick>[];

/** A copy as `picked-copies.ts` holds it: gone once it was given up and nobody reads it. */
function pickedFile(): FilePick {
  picks += 1;
  const number = picks;
  copies.add(number);
  let readers = 0;
  let isReleased = false;
  const deleteIfUnused = (): void => {
    if (isReleased && readers === 0) copies.delete(number);
  };
  return {
    kind: 'picked',
    copy: {
      path: COPY_PATH,
      whileReading: async (read) => {
        readers += 1;
        try {
          return await read();
        } finally {
          readers -= 1;
          deleteIfUnused();
        }
      },
      release: () => {
        isReleased = true;
        deleteIfUnused();
      },
    },
  };
}

const pickFile = jest.fn(async (isWanted: () => boolean): Promise<FilePick> => {
  const pick = await (nextPicks.shift() ?? Promise.resolve(pickedFile()));
  if (pick.kind === 'picked' && !isWanted()) {
    pick.copy.release();
    return { kind: 'cancelled' };
  }
  return pick;
});

const startRestore: RestoreService['startRestore'] = ({ source }, actions) =>
  runShownRestore(
    () =>
      new Promise<LiveRestoreResult>((resolve) => {
        restores.push({ source, end: resolve });
      }),
    { onError: () => undefined, withoutData: false, actions },
  );

function fakeService(overrides: Partial<BackupService> = {}): BackupService {
  return {
    ...NO_RESTORE_WITHOUT_DATA,
    noBackupReason: () => null,
    create: () => new Promise<CreateBackupOutcome>(() => undefined),
    share: () => Promise.resolve(),
    keptBackups: () =>
      Promise.resolve(keptBackupsOf([{ takenAt: TAKEN_AT, shareablePath: MANUAL_ZIP }])),
    isDataOpen: () => true,
    deleteBackup: () => new Promise(() => undefined),
    finishedSafetyBackups: () => [],
    safetyBackups: () => Promise.resolve(safetyBackupsOf([])),
    deleteSafetyBackup: () => Promise.reject(new Error('test: no delete expected')),
    dataFoldersAside: () => Promise.resolve({ status: 'read', folders: [] }),
    deleteDataFolderAside: () => Promise.reject(new Error('test: no delete expected')),
    copySafetyBackup: () => Promise.resolve(SAFETY_COPY),
    shareSafetyBackupCopy: () => Promise.resolve(),
    discardSafetyBackupCopy: () => Promise.resolve(),
    writeSupportData: () => new Promise(() => undefined),
    shareSupportData: () => Promise.resolve(),
    discardSupportData: () => Promise.resolve(),
    isRestoreOffered: () => true,
    createFileChoice: () =>
      createBackupFileChoice({
        pickFile,
        openForReading: () => {
          throw new Error('test: nothing reads the file');
        },
      }),
    startRestore,
    forgetRestoreFailures: () => forgetRestoreFailures(),
    repairProblem: () => null,
    contactSupport: () => Promise.resolve(),
    openStorageSettings: () => Promise.resolve(true),
    ...overrides,
  };
}

/** The app: the backup screen below the view of a restore. Another `build` is a screen built anew. */
function App({ service, build }: { readonly service: BackupService; readonly build: number }) {
  return (
    <SafeAreaProvider
      initialMetrics={{
        frame: { x: 0, y: 0, width: 320, height: 640 },
        insets: { top: 0, bottom: 0, left: 0, right: 0 },
      }}
    >
      <RestoreCovered service={{ contactSupport: () => undefined, openStorageSettings: null }}>
        <BackupScreen key={build} service={service} />
      </RestoreCovered>
    </SafeAreaProvider>
  );
}

async function renderApp(overrides: Partial<BackupService> = {}) {
  const service = fakeService(overrides);
  const view = await render(<App service={service} build={1} />);
  await settle();
  return {
    service,
    unmount: () => view.unmount(),
    /** What the exchange of the data does with every screen. */
    buildAnew: async () => {
      await view.rerender(<App service={service} build={2} />);
      await settle();
    },
  };
}

/** Chooses a file and confirms. */
async function start(): Promise<void> {
  await press(RESTORE);
  expect(alert.last().title).toBe(QUESTION);
  await alert.press(REPLACE);
  await settle();
}

async function endRestore(result: LiveRestoreResult): Promise<void> {
  const restore = restores.at(-1);
  if (restore === undefined) throw new Error('test: no restore runs');
  await act(async () => restore.end(result));
  await settle();
}

beforeEach(() => {
  alert = spyOnAlert();
  copies = new Set();
  picks = 0;
  restores = [];
  nextPicks = [];
  pickFile.mockClear();
  jest.mocked(router.push).mockClear();
  jest.mocked(router.navigate).mockClear();
});

afterEach(() => {
  jest.restoreAllMocks();
  globalThis.__nordbriseHeimroShownRestore = undefined;
  takeRestoreFollowUp();
});

describe('choosing the file', () => {
  it('changes nothing and says nothing if the user closes the file dialog', async () => {
    await renderApp();
    nextPicks.push(Promise.resolve({ kind: 'cancelled' }));

    await press(RESTORE);

    expect(pickFile).toHaveBeenCalledTimes(1);
    expect(alert.shown()).toEqual([]);
    expect(restores).toEqual([]);
    expect(screen.queryAllByRole('alert')).toEqual([]);
    expect(button(RESTORE)).toBeEnabled();
  });

  it('says why a file could not be fetched and leads to the next choice', async () => {
    await renderApp();
    nextPicks.push(Promise.resolve({ kind: 'failed', failure: 'storage-full' }));
    await press(RESTORE);

    expect(screen.getByText('Datei nicht geladen')).toBeOnTheScreen();
    expect(button('Speicher verwalten')).toBeOnTheScreen();

    await press(PICK_AGAIN);
    expect(alert.last().title).toBe(QUESTION);
    expect(screen.queryByText('Datei nicht geladen')).toBeNull();
  });

  it('leaves out the storage settings where there are none to open', async () => {
    await renderApp({ openStorageSettings: null });
    nextPicks.push(Promise.resolve({ kind: 'failed', failure: 'storage-full' }));

    await press(RESTORE);

    expect(noButton('Speicher verwalten')).toBeNull();
    expect(button(PICK_AGAIN)).toBeOnTheScreen();
  });

  it.each(['the cancel', 'another tab', 'the lost screen'])(
    'gives up a file that arrives after %s, and asks nothing',
    async (way) => {
      const app = await renderApp();
      const pick = deferred<FilePick>();
      nextPicks.push(pick.promise);
      await press(RESTORE);
      expect(screen.getByText(LOADING)).toBeOnTheScreen();

      if (way === 'the cancel') await press(CANCEL);
      if (way === 'another tab') await blur();
      if (way === 'the lost screen') await app.unmount();
      pick.resolve(pickedFile());
      await settle();

      expect(copies.size).toBe(0);
      expect(alert.shown()).toEqual([]);
      if (way === 'the lost screen') return;
      await refocus();
      expect(screen.queryByText(LOADING)).toBeNull();
      await start();
      expect(restores).toHaveLength(1);
    },
  );
});

describe('the confirmation', () => {
  it('comes before every restore, which gets the same source, and names no path', async () => {
    await renderApp({
      safetyBackups: () => Promise.resolve(safetyBackupsOf([{ backup: 'safety' }])),
    });

    await press(RESTORE);

    // For a source `safety-zip` it would say that the earlier safety backup stays.
    expect(alert.last().message).toContain('wird das alte ersetzt');
    expect(restores).toEqual([]);
    await alert.press(REPLACE);
    await settle();
    expect(restores.map(({ source }) => source)).toEqual(['other']);
    expect(screen.getByText(RUNNING)).toBeOnTheScreen();
    const texts = JSON.stringify([screen.toJSON(), alert.shown()]);
    expect(texts).not.toMatch(/DocumentPicker|Haus[.]zip|shared-backup/);
  });

  it.each(['no', 'dismissed'])('starts nothing and gives the file up: %s', async (answer) => {
    await renderApp();
    await press(RESTORE);

    if (answer === 'no') await alert.press(CANCEL);
    else await alert.dismiss();
    await settle();

    expect(restores).toEqual([]);
    expect(copies.size).toBe(0);
    expect(button(RESTORE)).toBeEnabled();
  });

  it('is no yes any more once the user left', async () => {
    await renderApp();
    await press(RESTORE);
    await blur();

    await alert.press(REPLACE);
    await settle();

    expect(restores).toEqual([]);
    expect(copies.size).toBe(0);
  });

  it('starts nothing if the question cannot be prepared, and asks again with the same file', async () => {
    const read = jest.fn<BackupService['safetyBackups']>().mockResolvedValue(safetyBackupsOf([]));
    await renderApp({ safetyBackups: read });
    read.mockRejectedValueOnce(new Error(COPY_PATH));

    await press(RESTORE);

    expect(alert.shown()).toEqual([]);
    expect(screen.getByText(NOT_STARTED)).toBeOnTheScreen();
    await press(RETRY);
    expect(alert.last().title).toBe(QUESTION);
    expect(pickFile).toHaveBeenCalledTimes(1);
  });
});

describe('a restore that does not start', () => {
  it('says so, keeps the file and starts with it later', async () => {
    let isBlocked = true;
    await renderApp({
      startRestore: (request, actions) => (isBlocked ? null : startRestore(request, actions)),
    });

    await start();

    expect(screen.getByText(NOT_STARTED)).toBeOnTheScreen();
    expect(screen.getByText(/Dieser Versuch hat .* nichts geändert/)).toBeOnTheScreen();
    expect(copies.size).toBe(1);

    isBlocked = false;
    await press(RETRY);
    expect(alert.shown()).toHaveLength(2);
    await alert.press(REPLACE);
    await settle();
    expect(restores).toHaveLength(1);
    expect(pickFile).toHaveBeenCalledTimes(1);
  });

  it('says the same after an error, without its text', async () => {
    await renderApp({
      startRestore: () => {
        throw new Error(COPY_PATH);
      },
    });

    await start();

    expect(screen.getByText(NOT_STARTED)).toBeOnTheScreen();
    expect(screen.queryByText(/DocumentPicker/)).toBeNull();
    expect(copies.size).toBe(1);
    await blur();
    expect(copies.size).toBe(0);
  });

  it('drops its message for a new backup', async () => {
    await renderApp({ startRestore: () => null });
    await start();

    await press(CREATE);

    expect(screen.queryByText(NOT_STARTED)).toBeNull();
  });
});

describe('the copy of the file and "Erneut versuchen"', () => {
  it('is gone after a restore that worked, also if the screens are built anew meanwhile', async () => {
    const app = await renderApp();
    await start();
    await app.buildAnew();
    // The restore may still read it.
    expect(copies.size).toBe(1);

    await endRestore(RESTORED);

    expect(copies.size).toBe(0);
    await press(CONTINUE);
    expect(button(RESTORE)).toBeEnabled();
  });

  it('starts again from the same copy, without a new choice or question', async () => {
    await renderApp();
    await start();
    await endRestore(FAILED);
    expect(copies.size).toBe(1);

    await press(RETRY);

    expect(restores).toHaveLength(2);
    expect(pickFile).toHaveBeenCalledTimes(1);
    expect(alert.shown()).toHaveLength(1);
    await endRestore(RESTORED);
    expect(copies.size).toBe(0);
  });

  it('leads to a new choice if the copy cannot be read any more', async () => {
    await renderApp();
    await start();
    await endRestore(FILE_UNREADABLE);

    await press(PICK_AGAIN);

    expect(pickFile).toHaveBeenCalledTimes(2);
    expect(alert.last().title).toBe(QUESTION);
    // The copy of the first file is gone, the second is the one to restore.
    expect([...copies]).toEqual([2]);
  });

  it('asks for the file again if the screens were built anew, and never does nothing', async () => {
    const app = await renderApp();
    await start();
    await app.buildAnew();
    await endRestore(UNDONE);
    expect(copies.size).toBe(0);

    await press(RETRY);

    expect(alert.last().title).toBe(FILE_GONE);
    expect(restores).toHaveLength(1);
    await alert.press(PICK_AGAIN);
    await settle();
    expect(router.navigate).toHaveBeenCalledWith('/more/backup');
    expect(pickFile).toHaveBeenCalledTimes(2);
    expect(alert.last().title).toBe(QUESTION);
  });

  it('opens no file dialog if the user does not want one then', async () => {
    const app = await renderApp();
    await start();
    await app.buildAnew();
    await endRestore(UNDONE);
    await press(RETRY);

    await alert.press(CANCEL);
    await settle();

    expect(pickFile).toHaveBeenCalledTimes(1);
    expect(shownRestore()).toBeNull();
  });

  it('opens the file dialog on the screen that comes to the front later', async () => {
    const app = await renderApp();
    await start();
    await endRestore(FILE_UNREADABLE);
    await blur();
    await press(PICK_AGAIN);
    expect(pickFile).toHaveBeenCalledTimes(1);

    await refocus();
    await settle();

    expect(pickFile).toHaveBeenCalledTimes(2);
    await app.unmount();
    expect(copies.size).toBe(0);
  });
});

describe('what else the result leads to', () => {
  it('reads the state of the device again if the screen stayed', async () => {
    let reason: ReturnType<BackupService['noBackupReason']> = null;
    const safetyBackups = jest.fn(() => Promise.resolve(safetyBackupsOf([])));
    await renderApp({ noBackupReason: () => reason, safetyBackups });
    await start();
    const reads = safetyBackups.mock.calls.length;
    reason = 'not-opened';

    await endRestore(FAILED);

    expect(safetyBackups.mock.calls.length).toBeGreaterThan(reads);
    await press(CONTINUE);
    expect(screen.getByText('Backup gerade nicht möglich')).toBeOnTheScreen();
  });

  it('offers support data for the failure, and drops it when the user leaves', async () => {
    const writeSupportData = jest.fn<BackupService['writeSupportData']>(
      () => new Promise(() => undefined),
    );
    await renderApp({ writeSupportData });
    await start();
    await endRestore(FAILED);
    await press(SUPPORT_DATA);
    expect(shownRestore()).toBeNull();

    await press(SUPPORT_DATA);
    // The same note as after a failed backup, before anything is written.
    expect(writeSupportData).not.toHaveBeenCalled();
    await alert.press('Teilen');
    await settle();
    expect(writeSupportData).toHaveBeenCalledWith('archive-failed');

    await blur();
    expect(noButton(SUPPORT_DATA)).toBeNull();
  });

  it('leads to the backups on the screen', async () => {
    await renderApp();
    await start();
    await endRestore(FAILED);

    await press('Backups teilen');

    expect(shownRestore()).toBeNull();
    expect(router.navigate).toHaveBeenCalledWith('/more/backup');
    expect(button(SHARE_MANUAL)).toBeOnTheScreen();
  });

  it('leads to the trash', async () => {
    await renderApp();
    await start();
    await endRestore(TOO_LARGE);

    await press('Papierkorb leeren');

    expect(router.push).toHaveBeenCalledWith('/more/trash');
  });
});

describe('the count of failures in a row', () => {
  const secondTime = 'Es hat wieder nicht geklappt';

  it('goes on over "Erneut versuchen" and ends when the user leaves', async () => {
    await renderApp();
    await start();
    await endRestore(FILE_UNREADABLE);
    await press(RETRY);
    await endRestore(FILE_UNREADABLE);
    expect(screen.getByText(new RegExp(secondTime))).toBeOnTheScreen();

    await press('Andere Kopie wählen');
    await alert.press(CANCEL);
    await settle();
    await blur();
    await refocus();
    await start();
    await endRestore(FILE_UNREADABLE);

    expect(screen.queryByText(new RegExp(secondTime))).toBeNull();
  });
});

describe('sharing the earlier safety backup first', () => {
  const withSafety = (overrides: Partial<BackupService> = {}) =>
    renderApp({
      safetyBackups: () =>
        Promise.resolve(safetyBackupsOf([{ backup: 'safety', fingerprint: 'as shown' }])),
      ...overrides,
    });

  it('copies exactly the one of the question and shows that it works', async () => {
    const copy = deferred<string | null>();
    const copySafetyBackup = jest.fn<BackupService['copySafetyBackup']>(() => copy.promise);
    await withSafety({ copySafetyBackup });
    await press(RESTORE);

    await alert.press(SHARE_SAFETY);
    await settle();

    expect(screen.getByText(COPYING)).toBeOnTheScreen();
    expect(copySafetyBackup).toHaveBeenCalledWith(
      'safety',
      expect.objectContaining({ aborted: false }),
      expect.objectContaining({ fingerprint: 'as shown' }),
    );
    copy.resolve(SAFETY_COPY);
    await settle();
    expect(screen.queryByText(COPYING)).toBeNull();
    expect(alert.last().title).toBe('Sicherheits-Backup sicher abgelegt?');
    // Leaving would delete the copy while the target app still reads it.
    expect(screen.getByText(/Damit warten, bis die Datei am Ziel/)).toBeOnTheScreen();
    expect(restores).toEqual([]);
  });

  it('shares the same copy again, so a transfer that still runs is not cut off', async () => {
    const copySafetyBackup = jest.fn<BackupService['copySafetyBackup']>(() =>
      Promise.resolve(SAFETY_COPY),
    );
    const share = jest.fn<BackupService['shareSafetyBackupCopy']>(() => Promise.resolve());
    await withSafety({ copySafetyBackup, shareSafetyBackupCopy: share });
    await press(RESTORE);
    await alert.press(SHARE_SAFETY);
    await settle();

    await alert.press(SHARE_AGAIN);
    await settle();

    expect(copySafetyBackup).toHaveBeenCalledTimes(1);
    expect(share.mock.calls.map(([path]) => path)).toEqual([SAFETY_COPY, SAFETY_COPY]);
  });

  it('makes a new copy only if the last one cannot be shared any more', async () => {
    const copySafetyBackup = jest.fn<BackupService['copySafetyBackup']>(() =>
      Promise.resolve(SAFETY_COPY),
    );
    const share = jest
      .fn<BackupService['shareSafetyBackupCopy']>()
      .mockResolvedValue(undefined)
      .mockRejectedValueOnce(new Error('no app for it'))
      .mockRejectedValueOnce(new ZipNotShareableError());
    await withSafety({ copySafetyBackup, shareSafetyBackupCopy: share });
    await press(RESTORE);
    await alert.press(SHARE_SAFETY);
    await settle();
    expect(alert.last().title).toBe('Sicherheits-Backup nicht geteilt');

    await alert.press(SHARE_AGAIN);
    await settle();
    expect(copySafetyBackup).toHaveBeenCalledTimes(1);
    await alert.press(SHARE_AGAIN);
    await settle();

    expect(copySafetyBackup).toHaveBeenCalledTimes(2);
    expect(alert.last().title).toBe('Sicherheits-Backup sicher abgelegt?');
  });

  it.each([
    [
      'offers another try after an error',
      new SafetyBackupCopyError({ code: 'copy-failed' }),
      ['Zurück', SHARE_AGAIN],
    ],
    ['only leads back while an operation hangs', new CheckStuckError(), ['Zurück']],
  ])('%s', async (_, error, labels) => {
    await withSafety({ copySafetyBackup: () => Promise.reject(error) });
    await press(RESTORE);

    await alert.press(SHARE_SAFETY);
    await settle();

    expect(alert.last().buttons.map(({ text }) => text)).toEqual(labels);
    await alert.press('Zurück');
    await settle();
    expect(alert.last().title).toBe(QUESTION);
  });

  it.each(['the cancel', 'another tab'])(
    'is called off by %s: nothing is shared, no dialog comes, no copy stays',
    async (way) => {
      const copy = deferred<string | null>();
      const signals: { readonly aborted: boolean }[] = [];
      const share = jest.fn<BackupService['shareSafetyBackupCopy']>(() => Promise.resolve());
      const discard = jest.fn<BackupService['discardSafetyBackupCopy']>(() => Promise.resolve());
      await withSafety({
        copySafetyBackup: (_backup, signal) => {
          signals.push(signal);
          return copy.promise;
        },
        shareSafetyBackupCopy: share,
        discardSafetyBackupCopy: discard,
      });
      await press(RESTORE);
      await alert.press(SHARE_SAFETY);
      await settle();
      const shown = alert.shown().length;

      if (way === 'the cancel') await press(CANCEL);
      else await blur();
      expect(signals.map(({ aborted }) => aborted)).toEqual([true]);
      // It was finished in that very moment.
      copy.resolve(SAFETY_COPY);
      await settle();

      expect(share).not.toHaveBeenCalled();
      expect(alert.shown()).toHaveLength(shown);
      expect(discard).toHaveBeenCalled();
      expect(copies.size).toBe(0);
      expect(restores).toEqual([]);
    },
  );
});

describe('next to the other actions of the screen', () => {
  const never = () => new Promise<never>(() => undefined);

  it.each<[string, Partial<BackupService>, () => Promise<void>]>([
    ['a backup', {}, () => press(CREATE)],
    ['a share', { share: never }, () => press(SHARE_MANUAL)],
    [
      'the copy of a safety backup',
      {
        safetyBackups: () => Promise.resolve(safetyBackupsOf([{ backup: 'safety' }])),
        copySafetyBackup: never,
      },
      () => press('Sicherheits-Backup, Datum unbekannt teilen'),
    ],
    [
      'a delete',
      {},
      async () => {
        await press(DELETE_MANUAL);
        await alert.press('Löschen');
        await settle();
      },
    ],
  ])('cannot begin while %s runs', async (_, overrides, begin) => {
    await renderApp(overrides);

    await begin();

    expect(button(RESTORE)).toBeDisabled();
    await press(RESTORE);
    expect(pickFile).not.toHaveBeenCalled();
  });

  it('lets nothing else begin from the choice of the file until the restore ended', async () => {
    const pick = deferred<FilePick>();
    nextPicks.push(pick.promise);
    await renderApp();
    const others = [CREATE, SHARE_MANUAL, DELETE_MANUAL];
    const expectLocked = (): void => {
      for (const name of [...others, RESTORE]) expect(button(name)).toBeDisabled();
    };

    await press(RESTORE);
    expectLocked();
    pick.resolve(pickedFile());
    await settle();
    expect(alert.last().title).toBe(QUESTION);
    expectLocked();
    await alert.press(REPLACE);
    await settle();
    await endRestore(FAILED);
    await press(CONTINUE);

    for (const name of [...others, RESTORE]) expect(button(name)).toBeEnabled();
  });

  it('opens one file dialog for a double tap', async () => {
    nextPicks.push(never());
    await renderApp();
    const tap = button(RESTORE).props.onClick as (event: object) => void;

    await act(() => {
      tap({});
      tap({});
    });
    await settle();

    expect(pickFile).toHaveBeenCalledTimes(1);
  });

  it('opens no file dialog for a request once every restore would be refused', async () => {
    let isOffered = true;
    await renderApp({ isRestoreOffered: () => isOffered });
    await start();
    isOffered = false;
    await endRestore(FILE_UNREADABLE);

    await press(PICK_AGAIN);

    expect(pickFile).toHaveBeenCalledTimes(1);
    expect(noButton(RESTORE)).toBeNull();
  });
});
