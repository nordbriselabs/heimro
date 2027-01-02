// "Backup wiederherstellen" on the backup screen (#516): the real screen below the real view of a restore,
// with the real choice of a file, confirmation and slot of the shown restore. The file dialog, the copies
// and the restore itself are fakes. What must never happen: a restore without "Ersetzen", an unencrypted
// copy that nobody deletes, and anything else of the screen next to it. Synthetic data only.
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';
import { ScrollView } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { BackupScreen } from '../../../features/backup/backup-screen';
import { RestoreCovered } from '../../../features/backup/restore-cover';
import { takeRestoreFollowUp } from '../../../features/backup/restore-follow-up';
import type { BackupService } from '../../../features/backup/use-backup';
import type { RestoreService } from '../../../features/backup/use-restore';
import { createBackupFileChoice } from '../../../services/backup/backup-file-choice';
import type { LiveRestoreResult } from '../../../services/backup/expo-restore';
import { ListedBackupChangedError } from '../../../services/backup/listed-backup';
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
import { dataFoldersOf } from '../../../test-support/data-folders';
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
/** Whether the backups of the lists are still on the device as shown. */
let isListedThere: boolean;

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

/** A backup of the lists as `listed-backup.ts` gives it, as long as it is there. */
const takeListedBackup = jest.fn<RestoreService['takeListedBackup']>(() =>
  isListedThere
    ? {
        restore: (run) => {
          if (!isListedThere) throw new ListedBackupChangedError();
          return run({
            open: () => {
              throw new Error('test: nothing reads the file');
            },
          });
        },
      }
    : null,
);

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
    discardSupportData: () => Promise.resolve(true),
    isRestoreOffered: () => true,
    createFileChoice: () =>
      createBackupFileChoice({
        pickFile,
        openForReading: () => {
          throw new Error('test: nothing reads the file');
        },
      }),
    takeListedBackup,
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
  isListedThere = true;
  takeListedBackup.mockClear();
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

describe('the copy of the file once no button leads to it any more (#719)', () => {
  it.each([CONTINUE, 'Backups teilen', SUPPORT_DATA])(
    'goes with a result that offered "Erneut versuchen" and was left by "%s"',
    async (way) => {
      await renderApp();
      await start();
      await endRestore(FAILED);
      expect(button(RETRY)).toBeOnTheScreen();
      expect(copies.size).toBe(1);

      await press(way);

      expect(copies.size).toBe(0);
      // And another file can be chosen on the same stay.
      await start();
      await endRestore(RESTORED);
      expect(restores).toHaveLength(2);
      expect(copies.size).toBe(0);
    },
  );

  it.each(['the result', 'the message that none started'])(
    'goes before the next file dialog, also if that is closed: after %s',
    async (before) => {
      await renderApp(before === 'the result' ? {} : { startRestore: () => null });
      await start();
      if (before === 'the result') await endRestore(FILE_UNREADABLE);
      expect(button(RETRY)).toBeOnTheScreen();
      expect(copies.size).toBe(1);
      const pick = deferred<FilePick>();
      nextPicks.push(pick.promise);

      await press(before === 'the result' ? PICK_AGAIN : RESTORE);

      // So the next copy has its space, too.
      expect(pickFile).toHaveBeenCalledTimes(2);
      expect(copies.size).toBe(0);
      pick.resolve({ kind: 'cancelled' });
      await settle();
      expect(noButton(RETRY)).toBeNull();
      expect(copies.size).toBe(0);
    },
  );

  it('goes even if no file dialog opens, because a restore is not offered any more', async () => {
    let isOffered = true;
    await renderApp({ isRestoreOffered: () => isOffered });
    await start();
    await endRestore(FILE_UNREADABLE);
    isOffered = false;

    await press(PICK_AGAIN);

    expect(pickFile).toHaveBeenCalledTimes(1);
    expect(copies.size).toBe(0);
  });

  it('goes with a new backup, before that needs the space', async () => {
    const copiesAtStart: number[] = [];
    await renderApp({
      startRestore: () => null,
      create: () => {
        copiesAtStart.push(copies.size);
        return new Promise<CreateBackupOutcome>(() => undefined);
      },
    });
    await start();
    expect(copies.size).toBe(1);

    await press(CREATE);

    expect(copiesAtStart).toEqual([0]);
  });

  it('stays while the next restore reads it, until that has ended', async () => {
    await renderApp();
    await start();
    await endRestore(FAILED);
    await press(RETRY);
    expect(screen.getByText(RUNNING)).toBeOnTheScreen();
    expect(copies.size).toBe(1);

    await endRestore(FAILED);
    expect(copies.size).toBe(1);
    await press(CONTINUE);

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
    expect(copies.size).toBe(0);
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

describe('a backup of the lists (#517)', () => {
  const RESTORE_MANUAL = 'Backup vom Dienstag, 1. Dezember 2026, 09:05 Uhr wiederherstellen';
  const RESTORE_SAFETY =
    'Sicherheits-Backup vom Dienstag, 1. Dezember 2026, 09:05 Uhr wiederherstellen';
  const RESTORE_KEPT =
    'Sicherheits-Backup, beiseitegelegt am Dienstag, 1. Dezember 2026, 09:05 Uhr wiederherstellen';
  const SAFETY = { backup: 'safety', date: { kind: 'data-from', at: TAKEN_AT } } as const;
  const KEPT = { backup: { keptAt: TAKEN_AT } } as const;
  const CHANGED = /^Dieses Backup liegt nicht mehr so auf dem Gerät/;
  const withSafety = (overrides: Partial<BackupService> = {}) =>
    renderApp({
      safetyBackups: () => Promise.resolve(safetyBackupsOf([SAFETY, KEPT])),
      ...overrides,
    });
  const restoreButtons = () =>
    screen
      .queryAllByRole('button', { name: /wiederherstellen$/ })
      // The one for a file has no label besides its text.
      .map(({ props }) => (props.accessibilityLabel as string | undefined) ?? RESTORE);

  it.each([
    [RESTORE_MANUAL, 'other', 'wird das alte ersetzt'],
    [RESTORE_KEPT, 'other', 'wird das alte ersetzt'],
    // ADR-0055 §4: the one restored from stays.
    [RESTORE_SAFETY, 'safety-zip', 'Es bleibt danach auf diesem Gerät'],
  ])('asks the same and starts with its source: %s', async (name, source, ofSafety) => {
    await withSafety();

    await press(name);

    expect(alert.last().title).toBe(QUESTION);
    expect(alert.last().message).toContain(ofSafety);
    expect(alert.last().message?.includes('wird das alte ersetzt')).toBe(source === 'other');
    expect(restores).toEqual([]);
    await alert.press(REPLACE);
    await settle();
    expect(restores.map((restore) => restore.source)).toEqual([source]);
    expect(screen.getByText(RUNNING)).toBeOnTheScreen();
    expect(pickFile).not.toHaveBeenCalled();
    expect(JSON.stringify([screen.toJSON(), alert.shown()])).not.toContain('/documents');
  });

  // Also if it is the only one, so that nobody restores another one than the one meant (#723).
  it.each([RESTORE_MANUAL, RESTORE_SAFETY, RESTORE_KEPT])(
    'names the chosen one as its list does: %s',
    async (label) => {
      await withSafety();

      await press(label);

      const name = label.replace(' wiederherstellen', '');
      expect(alert.last().message).toContain(`Ausgewählt ist: ${name}.`);
      expect(screen.getByText(name)).toBeOnTheScreen();
    },
  );

  it('names it with its number, or if the list cannot be read any more without', async () => {
    const twice = safetyBackupsOf([SAFETY, KEPT, { backup: { keptAt: TAKEN_AT + 1 } }]);
    const safetyBackups = jest
      .fn<BackupService['safetyBackups']>()
      .mockResolvedValue({ status: 'unreadable' })
      .mockResolvedValueOnce(twice)
      .mockResolvedValueOnce(twice);
    await renderApp({ safetyBackups });
    const name = RESTORE_KEPT.replace(' wiederherstellen', '');

    await press(`${name} (Nr. 2) wiederherstellen`);
    expect(alert.last().message).toContain(`Ausgewählt ist: ${name} (Nr. 2).`);
    await alert.press(CANCEL);
    await settle();
    await press(`${name} (Nr. 2) wiederherstellen`);
    expect(alert.last().message).toContain(`Ausgewählt ist: ${name}.`);
  });

  it('names one without a known date as its list does', async () => {
    const takenAt = Number.MAX_SAFE_INTEGER;
    await renderApp({
      keptBackups: () => Promise.resolve(keptBackupsOf([{ takenAt, shareablePath: MANUAL_ZIP }])),
    });

    await press('Backup vom unbekannten Datum wiederherstellen');

    expect(alert.last().message).toContain('Ausgewählt ist: Backup, Datum unbekannt.');
    expect(screen.getByText('Backup, Datum unbekannt')).toBeOnTheScreen();
  });

  it.each([1, 2])('leads to the lists if it could not be read, failure %s', async (times) => {
    const scrollTo = jest.spyOn(ScrollView.prototype, 'scrollTo').mockImplementation(() => {});
    const keptBackups = jest.fn(() =>
      Promise.resolve(keptBackupsOf([{ takenAt: TAKEN_AT, shareablePath: MANUAL_ZIP }])),
    );
    await renderApp({ keptBackups });
    let list = screen.getByText('Backups auf diesem Gerät').parent;
    while (list !== null && list.props.onLayout === undefined) list = list.parent;
    if (list === null) throw new Error('test: no list');
    await fireEvent(list, 'layout', { nativeEvent: { layout: { y: 555 } } });
    await press(RESTORE_MANUAL);
    await alert.press(REPLACE);
    await settle();
    if (times === 2) {
      await endRestore(FILE_UNREADABLE);
      await press(RETRY);
    }
    const reads = keptBackups.mock.calls.length;
    scrollTo.mockClear();

    await endRestore(FILE_UNREADABLE);
    expect(noButton(PICK_AGAIN)).toBeNull();
    expect(noButton('Andere Kopie wählen')).toBeNull();
    await press('Zur Liste der Backups');

    expect(scrollTo.mock.calls).toEqual([[{ y: 555 }]]);
    expect(pickFile).not.toHaveBeenCalled();
    expect(shownRestore()).toBeNull();
    expect(keptBackups.mock.calls.length).toBeGreaterThan(reads);
    expect(button(RESTORE_MANUAL)).toBeEnabled();
  });

  it('says before that a later backup is there', async () => {
    await renderApp({
      keptBackups: () =>
        Promise.resolve(
          keptBackupsOf([
            { takenAt: TAKEN_AT + 86_400_000, shareablePath: '/2.zip' },
            { takenAt: TAKEN_AT, shareablePath: MANUAL_ZIP },
          ]),
        ),
    });

    await press(RESTORE_MANUAL);

    expect(alert.last().message).toMatch(/späteren Datum[.] Änderungen nach dem Dienstag, 1[.]/);
  });

  it('still asks if the manual backups cannot be read again', async () => {
    const keptBackups = jest
      .fn<BackupService['keptBackups']>()
      .mockResolvedValue(keptBackupsOf([{ takenAt: TAKEN_AT, shareablePath: MANUAL_ZIP }]));
    await renderApp({ keptBackups });
    keptBackups.mockRejectedValueOnce(new Error(MANUAL_ZIP));

    await press(RESTORE_MANUAL);

    expect(alert.last().title).toBe(QUESTION);
  });

  it('is offered for every one that ends intact, protected ones too, and nothing else', async () => {
    await renderApp({
      keptBackups: () =>
        Promise.resolve(
          keptBackupsOf(
            [
              {
                takenAt: TAKEN_AT,
                shareablePath: MANUAL_ZIP,
                keepReasons: ['may-hold-missing-files'],
              },
              { takenAt: 1, shareablePath: null, isNotIntact: true },
              { takenAt: 2, shareablePath: null },
            ],
            { furtherCopies: [{ takenAt: 3, sizeInBytes: 1 }] },
          ),
        ),
      safetyBackups: () =>
        Promise.resolve(
          safetyBackupsOf([
            { ...SAFETY, canShareAndRestore: false },
            KEPT,
            { backup: { keptAt: 5 }, canShareAndRestore: false, fingerprint: null },
          ]),
        ),
      dataFoldersAside: () =>
        Promise.resolve(dataFoldersOf([{ deletableName: `data.damaged-${TAKEN_AT}` }])),
    });

    expect(restoreButtons()).toEqual([RESTORE, RESTORE_MANUAL, RESTORE_KEPT]);
  });

  it('is not offered where "Backup wiederherstellen" is not', async () => {
    await withSafety({ isRestoreOffered: () => false });

    expect(restoreButtons()).toEqual([]);
    expect(button(SHARE_MANUAL)).toBeOnTheScreen();
  });

  it.each([
    ['before the question', false],
    ['after it', true],
  ])('starts nothing and reads the lists again if it changed %s', async (_, isAsked) => {
    const safetyBackups = jest.fn(() => Promise.resolve(safetyBackupsOf([SAFETY])));
    const keptBackups = jest.fn(() =>
      Promise.resolve(keptBackupsOf([{ takenAt: TAKEN_AT, shareablePath: MANUAL_ZIP }])),
    );
    await renderApp({ safetyBackups, keptBackups });
    if (isAsked) await press(RESTORE_SAFETY);
    isListedThere = false;
    const reads = [safetyBackups.mock.calls.length, keptBackups.mock.calls.length];

    if (isAsked) await alert.press(REPLACE);
    else await press(RESTORE_SAFETY);
    await settle();

    expect(alert.shown()).toHaveLength(isAsked ? 1 : 0);
    expect(restores).toEqual([]);
    expect(shownRestore()).toBeNull();
    expect(screen.getByText(CHANGED)).toBeOnTheScreen();
    expect(safetyBackups.mock.calls.length).toBe(Number(reads[0]) + 1);
    expect(keptBackups.mock.calls.length).toBe(Number(reads[1]) + 1);
    expect(button(RESTORE_SAFETY)).toBeEnabled();
    isListedThere = true;
    await press(RESTORE_SAFETY);
    expect(screen.queryByText(CHANGED)).toBeNull();
    expect(alert.last().title).toBe(QUESTION);
  });

  it('says the same after an error, without its text', async () => {
    takeListedBackup.mockImplementationOnce(() => {
      throw new Error(MANUAL_ZIP);
    });
    await renderApp();

    await press(RESTORE_MANUAL);

    expect(screen.getByText(CHANGED)).toBeOnTheScreen();
    expect(screen.queryByText(/documents/)).toBeNull();
  });

  it('starts again from it after a failure, without a question', async () => {
    await withSafety();
    await press(RESTORE_SAFETY);
    await alert.press(REPLACE);
    await settle();
    await endRestore(FAILED);

    await press(RETRY);

    expect(restores.map(({ source }) => source)).toEqual(['safety-zip', 'safety-zip']);
    expect(alert.shown()).toHaveLength(1);
  });

  it('asks again on screens built anew, and never for a file', async () => {
    const app = await withSafety();
    await press(RESTORE_SAFETY);
    await alert.press(REPLACE);
    await settle();
    await app.buildAnew();
    await endRestore(UNDONE);

    await press(RETRY);

    expect(alert.last().title).toBe(QUESTION);
    await alert.press(REPLACE);
    await settle();
    expect(restores.map(({ source }) => source)).toEqual(['safety-zip', 'safety-zip']);
    expect(pickFile).not.toHaveBeenCalled();
  });

  it('keeps it for another try if no restore could start', async () => {
    let isBlocked = true;
    await renderApp({
      startRestore: (request, actions) => (isBlocked ? null : startRestore(request, actions)),
    });
    await press(RESTORE_MANUAL);
    await alert.press(REPLACE);
    await settle();
    expect(screen.getByText(NOT_STARTED)).toBeOnTheScreen();

    isBlocked = false;
    await press(RETRY);
    await alert.press(REPLACE);
    await settle();

    expect(restores).toHaveLength(1);
  });

  it('gives up the copy of a file chosen before', async () => {
    await renderApp({ startRestore: () => null });
    await start();
    expect(copies.size).toBe(1);

    await press(RESTORE_MANUAL);

    expect(copies.size).toBe(0);
  });

  it('starts nothing after a no, and once the user left', async () => {
    await renderApp();
    await press(RESTORE_MANUAL);
    await alert.press(CANCEL);
    await settle();
    expect(button(RESTORE_MANUAL)).toBeEnabled();

    await press(RESTORE_MANUAL);
    await blur();
    await alert.press(REPLACE);
    await settle();

    expect(restores).toEqual([]);
  });

  it('starts one restore for a double tap, and none once every one would be refused', async () => {
    let isOffered = true;
    await renderApp({ isRestoreOffered: () => isOffered });
    const tap = button(RESTORE_MANUAL).props.onClick as (event: object) => void;

    await act(() => {
      tap({});
      tap({});
    });
    await settle();
    expect(takeListedBackup).toHaveBeenCalledTimes(1);
    await alert.press(CANCEL);
    await settle();

    isOffered = false;
    await act(() => tap({}));
    await settle();
    expect(takeListedBackup).toHaveBeenCalledTimes(1);
  });
});

describe('next to the other actions of the screen', () => {
  const never = () => new Promise<never>(() => undefined);
  const RESTORE_MANUAL = 'Backup vom Dienstag, 1. Dezember 2026, 09:05 Uhr wiederherstellen';
  const SAFETY_NAME = 'Sicherheits-Backup vom Dienstag, 1. Dezember 2026, 09:05 Uhr';
  const DELETE_FOLDER =
    'Ältere oder andere Daten, beiseitegelegt am Dienstag, 1. Dezember 2026, 09:05 Uhr löschen';

  /** Also below the view of a running restore, which hides the screen from a screen reader. */
  const expectLocked = (names: readonly string[]): void => {
    for (const name of names) {
      expect(screen.getByRole('button', { name, includeHiddenElements: true })).toBeDisabled();
    }
  };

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

    for (const name of [RESTORE, RESTORE_MANUAL]) {
      expect(button(name)).toBeDisabled();
      await press(name);
    }
    expect(pickFile).not.toHaveBeenCalled();
    expect(takeListedBackup).not.toHaveBeenCalled();
  });

  it('lets nothing else begin from the choice of the file until the restore ended', async () => {
    const pick = deferred<FilePick>();
    nextPicks.push(pick.promise);
    await renderApp({
      safetyBackups: () =>
        Promise.resolve(
          safetyBackupsOf([{ backup: 'safety', date: { kind: 'data-from', at: TAKEN_AT } }]),
        ),
      dataFoldersAside: () =>
        Promise.resolve(dataFoldersOf([{ deletableName: `data.damaged-${TAKEN_AT}` }])),
    });
    const others = [
      CREATE,
      SHARE_MANUAL,
      RESTORE_MANUAL,
      DELETE_MANUAL,
      `${SAFETY_NAME} teilen`,
      `${SAFETY_NAME} wiederherstellen`,
      `${SAFETY_NAME} löschen`,
      DELETE_FOLDER,
    ];

    await press(RESTORE);
    expectLocked([...others, RESTORE]);
    pick.resolve(pickedFile());
    await settle();
    expect(alert.last().title).toBe(QUESTION);
    expectLocked([...others, RESTORE]);
    await alert.press(REPLACE);
    await settle();
    expect(screen.getByText(RUNNING)).toBeOnTheScreen();
    expectLocked([...others, RESTORE]);
    await endRestore(FAILED);
    await press(CONTINUE);

    for (const name of [...others, RESTORE]) expect(button(name)).toBeEnabled();
  });

  it('lets no support data of a failed backup be shared meanwhile either', async () => {
    const writeSupportData = jest.fn<BackupService['writeSupportData']>(never);
    await renderApp({
      writeSupportData,
      create: () =>
        Promise.resolve({
          status: 'failed',
          failure: { code: 'archive-failed', step: 'B7', reason: 'error' },
        }),
    });
    await press(CREATE);
    expect(button(SUPPORT_DATA)).toBeEnabled();
    const pick = deferred<FilePick>();
    nextPicks.push(pick.promise);

    await press(RESTORE);
    expectLocked([SUPPORT_DATA]);
    pick.resolve(pickedFile());
    await settle();
    expectLocked([SUPPORT_DATA]);
    await alert.press(REPLACE);
    await settle();
    expect(screen.getByText(RUNNING)).toBeOnTheScreen();
    expectLocked([SUPPORT_DATA]);

    expect(writeSupportData).not.toHaveBeenCalled();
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
