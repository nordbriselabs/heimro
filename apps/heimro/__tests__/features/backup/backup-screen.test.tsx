// The backup screen (#284) without a navigator. The first block runs the whole way from the tap to
// the shared file: the screen, `createManualBackup`, `runManualBackup` and the share check are
// real, and the files, the steps B2–B8 and the share dialog are fakes. The rest gives the screen a
// fake service and checks what it shows and offers. Synthetic data only.
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { BackupSnapshot, DeviceId } from '@nordbrise/home-core';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';
import { shareAsync } from 'expo-sharing';

import { BackupScreen } from '../../../features/backup/backup-screen';
import type { BackupService } from '../../../features/backup/use-backup';
import { i18n } from '../../../i18n';
import { format } from '../../../i18n/format';
import type { BackupSteps, BackupStepsFailure } from '../../../services/backup/backup-service';
import { createDataLock } from '../../../services/backup/data-lock';
import { shareZip } from '../../../services/backup/expo-share-zip';
import {
  readKeptManualBackups,
  type KeptManualBackups,
} from '../../../services/backup/kept-manual-backups';
import {
  backupFileName,
  createManualBackup,
  type BackupSource,
  type CreateBackupDeps,
  type CreateBackupOutcome,
  type CreateBackupRequest,
  type CreatedBackup,
} from '../../../services/backup/manual-backup';
import { findSafetyBackups } from '../../../services/backup/safety-backup-copy';
import { ShareableZip } from '../../../services/backup/shareable-zip';
import { SupportDataError } from '../../../services/backup/support-data';
import type { AskDialog } from '../../../services/dialog';
import { spyOnAlert } from '../../../test-support/alert-spy';
import {
  createFakeBackupExclusion,
  fileStatOverKind,
} from '../../../test-support/fake-backup-exclusion';
import { fakeMarkerFiles } from '../../../test-support/fake-backup-step-files';
import { blur, refocus } from '../../../test-support/fake-focus';
import {
  createFakeLeftoverFiles,
  FAKE_DOCUMENT_DIRECTORY,
  type FakeLeftoverFiles,
} from '../../../test-support/fake-leftover-files';
import { endProcess, filesOf, startApp } from '../../../test-support/fake-restore-device';
import { leftoverFilesOf } from '../../../test-support/fake-restore-swap';
import { keptBackupsOf } from '../../../test-support/kept-backups';
import { NO_RESTORE } from '../../../test-support/no-restore-service';
import { endsAfter, swapFrom } from '../../../test-support/restore-ends';
import { safetyListOf } from '../../../test-support/safety-backups';
import { cutShortZip, storedZip } from '../../../test-support/stored-zip';

jest.mock('expo-router', () => ({
  router: { push: jest.fn() },
  useFocusEffect: jest.requireActual<typeof import('../../../test-support/fake-focus')>(
    '../../../test-support/fake-focus',
  ).fakeUseFocusEffect,
}));
jest.mock('expo-sharing', () => ({
  isAvailableAsync: jest.fn(() => Promise.resolve(true)),
  shareAsync: jest.fn(() => Promise.resolve()),
}));

const DOCUMENTS = FAKE_DOCUMENT_DIRECTORY;
const DEVICE_ID = '01900000-0000-7000-8000-0000000000d1' as DeviceId;
/** 2027-01-01, 12:00 on the device, whatever its time zone. */
const NOW = new Date(2027, 0, 1, 12).getTime();
const ZIP = `${DOCUMENTS}/backups/manual/${NOW}/Heimro-Backup-2027-01-01.zip`;
/** 2026-12-01, 09:05 on the device. */
const PREVIOUS_MS = new Date(2026, 11, 1, 9, 5).getTime();
const PREVIOUS_ZIP = `${DOCUMENTS}/backups/manual/${PREVIOUS_MS}/Heimro-Backup-2026-12-01.zip`;
const PREVIOUS_MOMENT = 'Dienstag, 1. Dezember 2026, 09:05 Uhr';
const SHARE_PREVIOUS = `Backup vom ${PREVIOUS_MOMENT} teilen`;
const STAYS =
  'bleibt auf diesem Gerät, weil es vielleicht fehlende Fotos oder Dokumente enthält. Heimro löscht es nicht von selbst.';

const HOLDS_DELETED =
  'Frühere Backups können Einträge enthalten, die inzwischen endgültig gelöscht sind.';
/** The first text of the list if one of its backups can be shared (#509). */
const LIST_INTRO =
  'Am besten jedes Backup teilen und an einem anderen Ort ablegen, zum Beispiel auf einem Computer. Die Backups können Einträge enthalten, die inzwischen endgültig gelöscht sind.';
const WAIT_AFTER_LIST = /^Erst ein neues Backup erstellen, wenn die geteilte Datei am Ziel/;
const MAY_LACK_NEWEST = /^Den Backups auf dieser Seite können die neuesten Einträge fehlen/;
const SHARE_NEW = 'Neues Backup teilen';
const SHARE_SUPPORT_DATA = 'Daten für den Support teilen';
const CREATE = 'Backup erstellen';
const SUPPORT = 'Support kontaktieren';
const WAIT_FOR_ARRIVAL = /^Erst ein neues Backup erstellen, wenn die Datei am Ziel/;
const KEEP_HEIMRO = 'Heimro selbst und die Daten von Heimro dabei nicht löschen';
const UNENCRYPTED = /nicht verschlüsselt und enthält alles/;
const NOT_SYNCED =
  /^Heimro konnte nicht sicherstellen, dass .* dauerhaft auf diesem Gerät gespeichert sind[.] Das neue Backup enthält sie[.] .* kein früheres ersetzt, und auch spätere Backups ersetzen es nicht[.] Es belegt deshalb weiter Speicher[.] Liegen auf diesem Gerät frühere Backups, belegen auch sie weiter Speicher[.]$/;
const NEXT_ALL = /^Heimro ganz schließen: .* höchstens ein weiteres Backup .* Support/;

const DAMAGED_TITLE = 'Neues Backup vielleicht beschädigt';
const DAMAGED_END =
  /^Heimro konnte die Datei des neuen Backups nach dem Speichern nicht fehlerfrei lesen[.].* hat kein früheres ersetzt[.] Dieses Backup nicht als einzige Kopie nutzen[.]$/;
const DAMAGED_NEXT =
  'Ein neues Backup erstellen. Kommt dieser Hinweis dann wieder, den Support kontaktieren.';
/** What no text may say about a backup whose end is not intact (#665), in any form of the words. */
const CLAIMS_CHECKED =
  /geprüft|vollständig|enthält alles außer|Alles andere ist enthalten|enthält sie/;

/** A device with one earlier backup. */
const previousOnly = (): Promise<KeptManualBackups> =>
  Promise.resolve(keptBackupsOf([{ takenAt: PREVIOUS_MS, shareablePath: PREVIOUS_ZIP }]));

const button = (name: string) => screen.getByRole('button', { name });
const noButton = (name: string) => screen.queryByRole('button', { name });

/** Presses `name` and lets everything that can run without a further event run. */
async function press(name: string): Promise<void> {
  await fireEvent.press(button(name));
  await settle();
}

/** Runs timers of 0 ms and promises until the flow waits for something else. */
async function settle(): Promise<void> {
  await act(async () => {
    for (let round = 0; round < 3; round += 1) {
      await new Promise<void>((resolve) => setTimeout(() => resolve(), 0));
    }
  });
}

/** A promise the test settles. */
function deferred<T>(): { readonly promise: Promise<T>; resolve(value: T): void } {
  let settleWith: (value: T) => void = () => undefined;
  const promise = new Promise<T>((resolve) => {
    settleWith = resolve;
  });
  return { promise, resolve: (value) => settleWith(value) };
}

beforeEach(() => {
  jest.mocked(shareAsync).mockClear();
  jest.mocked(router.push).mockClear();
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('from the tap to the shared file', () => {
  const SNAPSHOT: BackupSnapshot = {
    databasePath: `${DOCUMENTS}/backup-work/database.sqlite`,
    createdAt: NOW,
    schemaVersion: 6,
    checks: 'full',
    files: [],
    missingFiles: ['photo/a.jpg', 'photo/b.jpg'],
    liveDataSynced: true,
  };

  /** The real flow over `files`, whose archive step waits for `gate`. */
  function realService(
    files: FakeLeftoverFiles,
    source: BackupSource,
    gate: Promise<void> = Promise.resolve(),
    snapshot: BackupSnapshot = SNAPSHOT,
  ): BackupService {
    const steps: BackupSteps = {
      createSnapshot: (path) => {
        files.addFile(path);
        return Promise.resolve(snapshot);
      },
      writeArchive: async (_snapshot, partialPath) => {
        await gate;
        const bytes = storedZip();
        files.addFile(partialPath, bytes);
        return { partialPath, entries: [], archiveSize: bytes.length };
      },
      readBack: () => Promise.resolve(),
    };
    const share = (zipPath: string): Promise<void> =>
      shareZip(ShareableZip.ofManualBackup(files, zipPath), 'Backup teilen');
    const deps: CreateBackupDeps = {
      lock: createDataLock(),
      heldStart: () => undefined,
      cleanup: { now: () => NOW, reportError: () => undefined, snapshotWritesSettled: () => true },
      files: {
        ...files,
        ...fakeMarkerFiles(files),
        createDirectory: files.addDirectory,
      },
      source,
      steps,
      readOrigin: () => ({ deviceId: DEVICE_ID, restoreNumber: { status: 'none' } }),
      deviceBackup: {
        fileStat: fileStatOverKind(files.kind),
        exclusion: createFakeBackupExclusion(),
      },
      now: () => NOW,
      share,
      t: i18n.t,
      formatDate: format.dateLong,
      report: () => undefined,
    };
    return fakeService({ create: (request) => createManualBackup(request, deps), share });
  }

  it('creates a checked backup and hands exactly that ZIP to the share dialog', async () => {
    const files = createFakeLeftoverFiles();
    const recorded: number[] = [];
    const source: BackupSource = {
      kind: 'normal',
      recordLastBackupAt: (backedUpAt) => recorded.push(backedUpAt),
    };
    await render(<BackupScreen service={realService(files, source)} />);

    expect(screen.getByText(UNENCRYPTED)).toBeOnTheScreen();
    await press(CREATE);

    expect(screen.getByText('Backup erstellt und geprüft')).toBeOnTheScreen();
    expect(screen.getByText('Backup vom Freitag, 1. Januar 2027')).toBeOnTheScreen();
    expect(screen.getByText('Größe: 1 MB')).toBeOnTheScreen();
    expect(screen.getByText(/^2 Fotos oder Dokumente fehlen/)).toBeOnTheScreen();
    expect(recorded).toEqual([NOW]);
    // The warning is still there when the user can share.
    expect(screen.getByText(UNENCRYPTED)).toBeOnTheScreen();
    expect(shareAsync).not.toHaveBeenCalled();

    await press('Teilen');

    expect(jest.mocked(shareAsync).mock.calls).toEqual([
      [`file://${ZIP}`, { dialogTitle: 'Backup teilen' }],
    ]);
  });

  it('keeps the backup that holds a missing file, and shares it', async () => {
    const files = createFakeLeftoverFiles();
    files.addFile(PREVIOUS_ZIP, storedZip({ files: ['photo/a.jpg'] }));
    const source: BackupSource = { kind: 'normal', recordLastBackupAt: () => undefined };
    await render(<BackupScreen service={realService(files, source)} />);

    await press(CREATE);

    expect(screen.getByText('Backup erstellt und geprüft')).toBeOnTheScreen();
    expect(screen.getByText(`Das Backup vom ${PREVIOUS_MOMENT} ${STAYS}`)).toBeOnTheScreen();
    await press(SHARE_PREVIOUS);
    expect(jest.mocked(shareAsync).mock.calls).toEqual([
      [`file://${PREVIOUS_ZIP}`, { dialogTitle: 'Backup teilen' }],
    ]);
  });

  it('names the backup it could not protect, shares it, and protects it the next time', async () => {
    const files = createFakeLeftoverFiles();
    const keepMark = `${DOCUMENTS}/backups/manual/${PREVIOUS_MS}/keep.mark`;
    files.addFile(PREVIOUS_ZIP, storedZip({ files: ['photo/a.jpg'] }));
    let blocked = true;
    const failing: FakeLeftoverFiles = {
      ...files,
      kind: (path) => {
        if (blocked && path === keepMark) throw new Error('fake: cannot check');
        return files.kind(path);
      },
    };
    const source: BackupSource = { kind: 'normal', recordLastBackupAt: () => undefined };
    await render(<BackupScreen service={realService(failing, source)} />);

    await press(CREATE);

    expect(screen.getByText('Backup erstellt und geprüft')).toBeOnTheScreen();
    expect(
      screen.getByText(new RegExp(`^Heimro konnte das frühere Backup vom ${PREVIOUS_MOMENT}`)),
    ).toBeOnTheScreen();
    expect(files.bytesOf(PREVIOUS_ZIP)).toBeDefined();
    await press(SHARE_PREVIOUS);
    expect(shareAsync).toHaveBeenCalledWith(`file://${PREVIOUS_ZIP}`, expect.anything());

    blocked = false;
    // The clock of this test stands still, and two backups never share a folder.
    files.removeDirectory(`${DOCUMENTS}/backups/manual/${NOW}`);
    await press(CREATE);
    expect(screen.getByText(`Das Backup vom ${PREVIOUS_MOMENT} ${STAYS}`)).toBeOnTheScreen();
    expect(files.kind(keepMark)).toBe('file');
  });

  it('says so when none of the previous backups could be checked', async () => {
    const files = createFakeLeftoverFiles();
    files.addFile(PREVIOUS_ZIP, storedZip());
    files.failOn('list', `${DOCUMENTS}/backups/manual`);
    const source: BackupSource = { kind: 'normal', recordLastBackupAt: () => undefined };
    await render(<BackupScreen service={realService(files, source)} />);

    await press(CREATE);

    expect(screen.getByText('Backup erstellt und geprüft')).toBeOnTheScreen();
    expect(screen.getByText(/^Heimro konnte nicht prüfen, welche früheren/)).toBeOnTheScreen();
    expect(files.bytesOf(PREVIOUS_ZIP)).toBeDefined();
  });

  // ADR-0054, addendum of #425.
  it('says that it replaced nothing when the data was not fully synced', async () => {
    const files = createFakeLeftoverFiles();
    files.addFile(PREVIOUS_ZIP, storedZip());
    files.addFile(`${DOCUMENTS}/backups/manual/${PREVIOUS_MS}/origin-${DEVICE_ID}-synced.mark`);
    const source: BackupSource = { kind: 'normal', recordLastBackupAt: () => undefined };
    const snapshot = { ...SNAPSHOT, missingFiles: [], liveDataSynced: false };
    await render(<BackupScreen service={realService(files, source, undefined, snapshot)} />);

    await press(CREATE);

    expect(screen.getByText('Backup erstellt und geprüft')).toBeOnTheScreen();
    expect(screen.getByText(NOT_SYNCED)).toBeOnTheScreen();
    expect(files.bytesOf(PREVIOUS_ZIP)).toBeDefined();
  });

  /** `files` where the new ZIP loses its end right after B8's rename, as without `fsync` it could. */
  const losingTheNewEnd = (files: FakeLeftoverFiles): FakeLeftoverFiles => ({
    ...files,
    rename: (from, to) => {
      files.rename(from, to);
      files.addFile(to, cutShortZip());
    },
  });
  const failingToReadTheNewEnd = (files: FakeLeftoverFiles): FakeLeftoverFiles => {
    files.failOn('readEnd', ZIP);
    return files;
  };

  // #665. The previous backup is one that an intact new backup replaces.
  it.each([
    ['is missing after the rename', 'normal', losingTheNewEnd],
    ['cannot be read after the rename', 'normal', failingToReadTheNewEnd],
    ['is missing after the rename in safe mode', 'safe', losingTheNewEnd],
  ] as const)(
    'never calls the new backup checked if its end %s, and replaces nothing',
    async (_case, mode, broken) => {
      const files = createFakeLeftoverFiles();
      files.addFile(PREVIOUS_ZIP, storedZip());
      files.addFile(`${DOCUMENTS}/backups/manual/${PREVIOUS_MS}/origin-${DEVICE_ID}-synced.mark`);
      const source: BackupSource =
        mode === 'safe'
          ? { kind: 'safe' }
          : { kind: 'normal', recordLastBackupAt: () => undefined };
      const service = realService(broken(files), source, undefined, {
        ...SNAPSHOT,
        missingFiles: [],
      });
      const confirm = (dialog: Parameters<AskDialog>[0]) =>
        Promise.resolve(dialog.buttons.at(-1)?.choice ?? dialog.dismissChoice);
      await render(<BackupScreen service={service} ask={confirm as AskDialog} />);

      await press(CREATE);

      expect(screen.getByText(DAMAGED_TITLE)).toBeOnTheScreen();
      expect(screen.getByText(DAMAGED_END)).toBeOnTheScreen();
      expect(screen.queryByText(CLAIMS_CHECKED)).toBeNull();
      expect(noButton('Teilen')).toBeNull();
      expect(noButton(SHARE_NEW)).toBeNull();
      expect(button(CREATE)).toBeOnTheScreen();
      expect(files.bytesOf(PREVIOUS_ZIP)).toEqual(storedZip());
    },
  );

  // #509: the message names no earlier backup here, but one can be the only reliable copy.
  it('points to the earlier intact backup in the list, and shares it, if the new end is missing', async () => {
    const files = createFakeLeftoverFiles();
    files.addFile(PREVIOUS_ZIP, storedZip());
    files.addFile(`${DOCUMENTS}/backups/manual/${PREVIOUS_MS}/origin-${DEVICE_ID}-synced.mark`);
    const source: BackupSource = { kind: 'normal', recordLastBackupAt: () => undefined };
    const service: BackupService = {
      ...realService(losingTheNewEnd(files), source, undefined, { ...SNAPSHOT, missingFiles: [] }),
      keptBackups: () =>
        readKeptManualBackups({
          files: { ...files, ...fakeMarkerFiles(files) },
          currentOrigin: { deviceId: DEVICE_ID, restoreNumber: null },
          missingFiles: [],
          nextBackupMode: 'normal',
          report: () => undefined,
        }),
    };
    await render(<BackupScreen service={service} />);

    await press(CREATE);

    expect(screen.getByText(DAMAGED_TITLE)).toBeOnTheScreen();
    expect(
      screen.getByText(
        'Frühere Backups stehen weiter unten auf dieser Seite und lassen sich dort teilen.',
      ),
    ).toBeOnTheScreen();
    await press(SHARE_PREVIOUS);
    expect(jest.mocked(shareAsync).mock.calls).toEqual([
      [`file://${PREVIOUS_ZIP}`, { dialogTitle: 'Backup teilen' }],
    ]);
  });

  it('claims no earlier backup when the first one was made without a full sync', async () => {
    const files = createFakeLeftoverFiles();
    const source: BackupSource = { kind: 'normal', recordLastBackupAt: () => undefined };
    const snapshot = { ...SNAPSHOT, missingFiles: [], liveDataSynced: false };
    await render(<BackupScreen service={realService(files, source, undefined, snapshot)} />);

    await press(CREATE);

    expect(screen.getByText(NOT_SYNCED)).toBeOnTheScreen();
    expect(screen.queryByText(/Alle diese Backups/)).toBeNull();
  });

  it('is still a finished backup when only its size cannot be read', async () => {
    const files = createFakeLeftoverFiles();
    const unsized: FakeLeftoverFiles = {
      ...files,
      readEnd: (path, maxLength) => {
        if (maxLength === 0) throw new Error('fake: no size');
        return files.readEnd(path, maxLength);
      },
    };
    const source: BackupSource = { kind: 'normal', recordLastBackupAt: () => undefined };
    await render(<BackupScreen service={realService(unsized, source)} />);

    await press(CREATE);

    expect(screen.getByText('Backup erstellt und geprüft')).toBeOnTheScreen();
    expect(screen.queryByText(/^Größe/)).toBeNull();
  });

  it('cancels before the check is done: no backup stays, and the previous one is untouched', async () => {
    const files = createFakeLeftoverFiles();
    files.addFile(PREVIOUS_ZIP, storedZip());
    const gate = deferred<void>();
    const source: BackupSource = { kind: 'normal', recordLastBackupAt: () => undefined };
    await render(<BackupScreen service={realService(files, source, gate.promise)} />);

    await press(CREATE);
    await press('Abbrechen');
    expect(screen.getByText(/wird abgebrochen/)).toBeOnTheScreen();
    expect(button('Abbrechen').props.accessibilityState).toEqual({ disabled: true });
    gate.resolve();
    await settle();

    expect(screen.getByText(/^Backup abgebrochen/)).toBeOnTheScreen();
    expect(files.bytesOf(PREVIOUS_ZIP)).toBeDefined();
    expect(files.entries().filter((path) => path.endsWith('.zip'))).toHaveLength(1);
    expect(button(CREATE)).toBeOnTheScreen();
  });

  it('asks in safe mode before it replaces a previous backup', async () => {
    const files = createFakeLeftoverFiles();
    files.addFile(PREVIOUS_ZIP, storedZip());
    // Made from the same database, or it would stay (ADR-0054).
    files.addFile(`${DOCUMENTS}/backups/manual/${PREVIOUS_MS}/origin-${DEVICE_ID}-synced.mark`);
    const alert = spyOnAlert();
    await render(<BackupScreen service={realService(files, { kind: 'safe' })} />);

    await press(CREATE);
    expect(alert.last().title).toBe('Vorheriges Backup ersetzen?');
    await alert.press('Vorheriges teilen');
    await settle();
    expect(shareAsync).toHaveBeenCalledWith(`file://${PREVIOUS_ZIP}`, expect.anything());
    await alert.press('Neues Backup erstellen');
    await settle();

    expect(screen.getByText('Backup erstellt und geprüft')).toBeOnTheScreen();
    expect(files.bytesOf(PREVIOUS_ZIP)).toBeUndefined();
    expect(files.bytesOf(ZIP)).toBeDefined();
  });

  it('starts nothing and asks nothing more once the user left the screen', async () => {
    const files = createFakeLeftoverFiles();
    files.addFile(PREVIOUS_ZIP, storedZip());
    const answer = deferred<void>();
    const ask = jest.fn(async (dialog: Parameters<AskDialog>[0]) => {
      await answer.promise;
      return dialog.buttons.at(-1)?.choice ?? dialog.dismissChoice;
    });
    const service = realService(files, { kind: 'safe' });
    const { unmount } = await render(<BackupScreen service={service} ask={ask as AskDialog} />);

    await press(CREATE);
    await unmount();
    answer.resolve();
    await settle();

    expect(ask).toHaveBeenCalledTimes(1);
    expect(files.bytesOf(PREVIOUS_ZIP)).toBeDefined();
    expect(files.bytesOf(ZIP)).toBeUndefined();
  });
});

/** The finished backup; `overrides` changes what the test is about. */
const createdWith = (overrides: Partial<CreatedBackup> = {}): CreateBackupOutcome => ({
  status: 'created',
  backup: {
    zipPath: ZIP,
    takenAt: NOW,
    size: 12_300_000,
    endIntact: true,
    missingFiles: 0,
    protectedBackups: null,
    otherDataBackups: null,
    unprotectedBackups: null,
    ...overrides,
  },
});
const CREATED = createdWith();

/** A service whose calls do nothing unless `overrides` says so. */
function fakeService(overrides: Partial<BackupService> = {}): BackupService {
  return {
    noBackupReason: () => null,
    create: () => Promise.resolve(CREATED),
    share: () => Promise.resolve(),
    keptBackups: () => Promise.resolve(keptBackupsOf([])),
    isDataOpen: () => true,
    deleteBackup: () => Promise.reject(new Error('test: no delete expected')),
    finishedSafetyBackups: () => [],
    safetyBackups: () => Promise.resolve(safetyListOf([])),
    deleteSafetyBackup: () => Promise.reject(new Error('test: no safety backup expected')),
    dataFoldersAside: () => Promise.resolve({ status: 'read', folders: [] }),
    deleteDataFolderAside: () => Promise.reject(new Error('test: no data folder expected')),
    copySafetyBackup: () => Promise.reject(new Error('test: no safety backup expected')),
    shareSafetyBackupCopy: () => Promise.reject(new Error('test: no safety backup expected')),
    discardSafetyBackupCopy: () => Promise.resolve(),
    writeSupportData: () => Promise.reject(new Error('test: no support data expected')),
    shareSupportData: () => Promise.reject(new Error('test: no support data expected')),
    discardSupportData: () => Promise.resolve(true),
    ...NO_RESTORE,
    repairProblem: () => null,
    contactSupport: () => Promise.resolve(),
    openStorageSettings: () => Promise.resolve(true),
    ...overrides,
  };
}

/** Renders the screen, whose backup ends with `outcome`, and taps "Backup erstellen". */
async function endWith(
  outcome: CreateBackupOutcome,
  overrides: Partial<BackupService> = {},
): Promise<void> {
  const service = fakeService({ create: () => Promise.resolve(outcome), ...overrides });
  await render(<BackupScreen service={service} />);
  await press(CREATE);
}

const failed = (failure: BackupStepsFailure): CreateBackupOutcome => ({
  status: 'failed',
  failure,
});

const DAMAGED = failed({
  code: 'snapshot-damaged',
  check: 'integrity',
  table: null,
  column: null,
  count: null,
});
const STORAGE_FULL = failed({
  code: 'insufficient-storage',
  bytesNeeded: 512_000_001,
  bytesAvailable: 1,
});

describe('while a backup runs', () => {
  it('says whether it waits or works, and a second tap starts nothing', async () => {
    let request: CreateBackupRequest | null = null;
    const create = jest.fn((given: CreateBackupRequest) => {
      request = given;
      return new Promise<CreateBackupOutcome>(() => undefined);
    });
    await render(<BackupScreen service={fakeService({ create })} />);
    const createButton = button(CREATE);
    await act(() => {
      createButton.props.onClick?.();
      createButton.props.onClick?.();
    });
    await settle();

    expect(create).toHaveBeenCalledTimes(1);
    expect(noButton(CREATE)).toBeNull();
    expect(screen.getByText(/^Das Backup wird erstellt und geprüft/)).toBeOnTheScreen();

    const running = request as CreateBackupRequest | null;
    await act(() => running?.onPhase('waiting'));
    expect(screen.getByText(/^Heimro beendet noch einen anderen Vorgang/)).toBeOnTheScreen();
    await act(() => running?.onPhase('working'));
    expect(screen.getByText(/^Das Backup wird erstellt und geprüft/)).toBeOnTheScreen();

    await act(() => running?.onStuck());
    expect(screen.getByText(/reagiert nicht mehr/)).toBeOnTheScreen();
    expect(noButton(CREATE)).toBeNull();
    // Nothing of that run changes the screen any more.
    await act(() => running?.onPhase('working'));
    expect(screen.getByText(/reagiert nicht mehr/)).toBeOnTheScreen();
  });

  it('is cancelled when the user leaves the screen', async () => {
    let signal = { aborted: false } as CreateBackupRequest['signal'];
    const outcome = deferred<CreateBackupOutcome>();
    const create = (request: CreateBackupRequest): Promise<CreateBackupOutcome> => {
      signal = request.signal;
      return outcome.promise;
    };
    const { unmount } = await render(<BackupScreen service={fakeService({ create })} />);
    await press(CREATE);
    expect(signal.aborted).toBe(false);

    await unmount();

    expect(signal.aborted).toBe(true);
    outcome.resolve(CREATED);
    await settle();
  });

  it('is cancelled for another tab too, says so after coming back and can start again', async () => {
    const requests: CreateBackupRequest[] = [];
    const outcome = deferred<CreateBackupOutcome>();
    const create = (request: CreateBackupRequest): Promise<CreateBackupOutcome> => {
      requests.push(request);
      return requests.length === 1 ? outcome.promise : Promise.resolve(CREATED);
    };
    await render(<BackupScreen service={fakeService({ create })} />);
    await press(CREATE);
    expect(screen.getByText(/Wer sie verlässt, bricht das Backup ab/)).toBeOnTheScreen();

    await blur();
    expect(requests[0]?.signal.aborted).toBe(true);
    await refocus();
    expect(screen.getByText(/wird abgebrochen/)).toBeOnTheScreen();
    outcome.resolve({ status: 'cancelled' });
    await settle();
    expect(screen.getByText(/^Backup abgebrochen/)).toBeOnTheScreen();

    await press(CREATE);
    expect(requests[1]?.signal.aborted).toBe(false);
    expect(screen.getByText('Backup erstellt und geprüft')).toBeOnTheScreen();
  });

  it('says before it starts that leaving cancels it, while it waits', async () => {
    const create = (request: CreateBackupRequest): Promise<CreateBackupOutcome> => {
      request.onPhase('waiting');
      return new Promise(() => undefined);
    };
    await render(<BackupScreen service={fakeService({ create })} />);

    await press(CREATE);

    expect(screen.getByText(/^Heimro beendet noch .* bricht das Backup ab\.$/)).toBeOnTheScreen();
  });

  it('shows a backup that was already done when the user left', async () => {
    const outcome = deferred<CreateBackupOutcome>();
    await render(<BackupScreen service={fakeService({ create: () => outcome.promise })} />);
    await press(CREATE);

    await blur();
    outcome.resolve(CREATED);
    await settle();
    await refocus();

    expect(screen.getByText('Backup erstellt und geprüft')).toBeOnTheScreen();
    // Leaving with nothing running changes nothing.
    await blur();
    await refocus();
    expect(screen.getByText('Backup erstellt und geprüft')).toBeOnTheScreen();
  });
});

describe('sharing', () => {
  it('opens one dialog at a time and offers no new backup meanwhile', async () => {
    const dialog = deferred<void>();
    const share = jest.fn(() => dialog.promise);
    await endWith(CREATED, { share });
    expect(screen.getByText('Größe: 13 MB')).toBeOnTheScreen();
    expect(screen.queryByText(/fehl(t|en) auf diesem Gerät/)).toBeNull();

    await press('Teilen');
    await press('Teilen');

    expect(share.mock.calls).toEqual([[ZIP]]);
    expect(noButton(CREATE)).toBeNull();
    dialog.resolve();
    await settle();
    expect(button(CREATE)).toBeOnTheScreen();
  });

  it('explains a failed share and tries again', async () => {
    const share = jest
      .fn<BackupService['share']>()
      .mockRejectedValueOnce(new Error('test: no dialog'))
      .mockResolvedValue(undefined);
    await endWith(createdWith({ missingFiles: 2 }), { share });

    await press('Teilen');
    expect(screen.getByText('Backup nicht geteilt')).toBeOnTheScreen();
    // What the backup is stays on the screen.
    expect(screen.getByText('Backup vom Freitag, 1. Januar 2027')).toBeOnTheScreen();
    expect(screen.getByText('Größe: 13 MB')).toBeOnTheScreen();
    expect(screen.getByText(/^2 Fotos oder Dokumente fehlen/)).toBeOnTheScreen();
    expect(screen.queryByText(WAIT_FOR_ARRIVAL)).toBeNull();
    await press('Erneut teilen');

    expect(share).toHaveBeenCalledTimes(2);
    expect(screen.getByText('Backup erstellt und geprüft')).toBeOnTheScreen();
  });

  it('says after sharing to wait before a new backup', async () => {
    const share = jest
      .fn<BackupService['share']>()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValue(new Error('test: no dialog'));
    const next = createdWith({ zipPath: ZIP.replace(String(NOW), String(NOW + 1)) });
    const create = jest
      .fn<BackupService['create']>()
      .mockResolvedValueOnce(CREATED)
      .mockResolvedValue(next);
    await endWith(CREATED, { share, create });
    // The list shares it later too (#509).
    expect(screen.queryByText(/Verlassen dieser Seite/)).toBeNull();
    expect(screen.queryByText(WAIT_FOR_ARRIVAL)).toBeNull();

    await press('Teilen');
    expect(screen.getByText(WAIT_FOR_ARRIVAL)).toBeOnTheScreen();

    // A failed second share does not end the first one: its target may still be reading.
    await press('Teilen');
    expect(screen.getByText('Backup nicht geteilt')).toBeOnTheScreen();
    expect(screen.getByText(WAIT_FOR_ARRIVAL)).toBeOnTheScreen();

    // The new backup has not been shared yet.
    await press(CREATE);
    expect(screen.queryByText(WAIT_FOR_ARRIVAL)).toBeNull();
  });

  it('changes nothing when it ends after the user left', async () => {
    const dialog = deferred<void>();
    const service = fakeService({ share: () => dialog.promise });
    const { unmount } = await render(<BackupScreen service={service} />);
    await press(CREATE);
    await press('Teilen');

    await unmount();
    dialog.resolve();
    await settle();
  });

  it('leaves out a size it could not read', async () => {
    await endWith(createdWith({ size: null, missingFiles: 1 }));

    expect(screen.queryByText(/^Größe/)).toBeNull();
    expect(screen.getByText(/^1 Foto oder Dokument fehlt/)).toBeOnTheScreen();
  });
});

describe('protected backups after a backup with missing files', () => {
  const PROTECTED = { count: 1, takenAt: PREVIOUS_MS, shareablePath: PREVIOUS_ZIP };

  it('claims none was kept when there is none', async () => {
    await endWith(createdWith({ missingFiles: 1 }));

    expect(screen.getByText(/^1 Foto oder Dokument fehlt/)).toBeOnTheScreen();
    expect(screen.queryByText(/nicht von selbst/)).toBeNull();
    expect(noButton(SHARE_PREVIOUS)).toBeNull();
  });

  it('says how many there are and names the newest', async () => {
    await endWith(createdWith({ missingFiles: 1, protectedBackups: { ...PROTECTED, count: 2 } }));

    expect(screen.getByText(/^2 frühere Backups bleiben auf diesem Gerät/)).toBeOnTheScreen();
    expect(screen.getByText(new RegExp(`ist vom ${PREVIOUS_MOMENT}`))).toBeOnTheScreen();
    expect(button(SHARE_PREVIOUS)).toBeOnTheScreen();
    expect(screen.getByText(HOLDS_DELETED)).toBeOnTheScreen();
    // Two backups are on the screen, so the button says which one it shares.
    expect(button(SHARE_NEW)).toBeOnTheScreen();
    expect(noButton('Teilen')).toBeNull();
  });

  it('names one that is not intact without offering to share it', async () => {
    await endWith(
      createdWith({ missingFiles: 1, protectedBackups: { ...PROTECTED, shareablePath: null } }),
    );

    expect(screen.getByText(`Das Backup vom ${PREVIOUS_MOMENT} ${STAYS}`)).toBeOnTheScreen();
    expect(noButton(SHARE_PREVIOUS)).toBeNull();
    expect(screen.queryByText(HOLDS_DELETED)).toBeNull();
    expect(button(SHARE_NEW)).toBeOnTheScreen();
  });

  it('says which share failed, and never that a new backup could delete the protected one', async () => {
    const share = jest
      .fn<BackupService['share']>()
      .mockRejectedValueOnce(new Error('test: no dialog'))
      .mockResolvedValue(undefined);
    await endWith(createdWith({ missingFiles: 1, protectedBackups: PROTECTED }), { share });

    await press(SHARE_PREVIOUS);
    expect(screen.getByText('Backup nicht geteilt')).toBeOnTheScreen();
    expect(
      screen.getByText(new RegExp(`oder das Backup vom ${PREVIOUS_MOMENT} nicht lesen`)),
    ).toBeOnTheScreen();
    expect(button(SHARE_NEW)).toBeOnTheScreen();
    await press(SHARE_PREVIOUS);

    expect(share.mock.calls).toEqual([[PREVIOUS_ZIP], [PREVIOUS_ZIP]]);
    expect(screen.getByText('Backup erstellt und geprüft')).toBeOnTheScreen();
    expect(screen.queryByText(WAIT_FOR_ARRIVAL)).toBeNull();
  });
});

// ADR-0054 §3 (#499). Sharing and deleting them is not part of this message.
describe('earlier backups that stay because they may come from other data', () => {
  const OTHER_DATA = { count: 1, takenAt: PREVIOUS_MS, shareablePath: PREVIOUS_ZIP };
  const ONE = `Das Backup vom ${PREVIOUS_MOMENT} bleibt auf diesem Gerät, weil es vielleicht aus anderen Daten stammt oder Einträge enthält, die jetzt fehlen. Es belegt weiter Speicher.`;
  const SEVERAL_REASONS = /^Ein früheres Backup kann aus mehreren Gründen bleiben/;

  it('names one by its date, and says which backup to share', async () => {
    await endWith(createdWith({ otherDataBackups: OTHER_DATA }));

    expect(screen.getByText(ONE)).toBeOnTheScreen();
    expect(screen.queryByText(SEVERAL_REASONS)).toBeNull();
    expect(button(SHARE_NEW)).toBeOnTheScreen();
    expect(noButton('Teilen')).toBeNull();
    expect(noButton(SHARE_PREVIOUS)).toBeNull();
    expect(noButton(SUPPORT)).toBeNull();
  });

  it('counts several and names the newest', async () => {
    await endWith(createdWith({ otherDataBackups: { ...OTHER_DATA, count: 3 } }));

    expect(
      screen.getByText(
        `3 frühere Backups bleiben auf diesem Gerät, weil sie vielleicht aus anderen Daten stammen oder Einträge enthalten, die jetzt fehlen. Sie belegen weiter Speicher. Das neueste davon ist vom ${PREVIOUS_MOMENT}.`,
      ),
    ).toBeOnTheScreen();
  });

  it.each([
    ['protected for missing files', { missingFiles: 1, protectedBackups: OTHER_DATA }],
    ['not protected', { unprotectedBackups: OTHER_DATA }],
  ])('says that one can be named twice next to one %s', async (_case, others) => {
    await endWith(createdWith({ otherDataBackups: OTHER_DATA, ...others }));

    expect(screen.getByText(ONE)).toBeOnTheScreen();
    expect(screen.getByText(SEVERAL_REASONS)).toBeOnTheScreen();
  });

  // #684: it is about the numbers, so no step may stand between them.
  it.each<[string, Partial<CreatedBackup>, RegExp, RegExp]>([
    [
      'one that could not be protected',
      { protectedBackups: OTHER_DATA, unprotectedBackups: OTHER_DATA },
      /^Heimro konnte das frühere Backup vom/,
      /^Das nächste Backup prüft die früheren erneut/,
    ],
    [
      'data that was not fully synced',
      { protectedBackups: OTHER_DATA, unprotectedBackups: 'not-synced' },
      /^Das Backup vom .* aus anderen Daten stammt/,
      NOT_SYNCED,
    ],
  ])('says so right after the numbers, with %s', async (_case, others, before, after) => {
    await endWith(createdWith({ otherDataBackups: OTHER_DATA, ...others }));

    const texts = screen.getAllByText(/./).map(({ props }) => String(props.children));
    const at = texts.findIndex((text) => SEVERAL_REASONS.test(text));
    expect(texts[at - 1]).toMatch(before);
    expect(texts[at + 1]).toMatch(after);
  });

  it('says nothing when there is none', async () => {
    await endWith(CREATED);

    expect(screen.queryByText(/aus anderen Daten/)).toBeNull();
  });
});

describe('a failed share of the new backup next to a protected one', () => {
  it('says that it was the new backup', async () => {
    const protectedBackups = { count: 1, takenAt: PREVIOUS_MS, shareablePath: PREVIOUS_ZIP };
    await endWith(createdWith({ missingFiles: 1, protectedBackups }), {
      share: () => Promise.reject(new Error('test: no dialog')),
    });

    await press(SHARE_NEW);

    expect(screen.getByText(/oder das neue Backup nicht lesen/)).toBeOnTheScreen();
  });
});

// ADR-0054, addendum point 4: the new backup is finished all the same.
describe('a previous backup that could not be protected', () => {
  const UNPROTECTED = { count: 1, takenAt: PREVIOUS_MS, shareablePath: PREVIOUS_ZIP };
  const NOT_REPLACED = `Heimro konnte das frühere Backup vom ${PREVIOUS_MOMENT} nicht prüfen oder nicht als geschützt kennzeichnen. Das neue Backup hat es deshalb nicht ersetzt, und es belegt weiter Speicher.`;
  const NEXT = /^Das nächste Backup prüft die früheren erneut[.].* den Support kontaktieren[.]$/;
  const unprotected = (unprotectedBackups: CreatedBackup['unprotectedBackups']) =>
    createdWith({ unprotectedBackups });

  it('is named next to the finished backup, with what to do, the share and the support', async () => {
    const contactSupport = jest.fn<BackupService['contactSupport']>().mockResolvedValue();
    const share = jest.fn<BackupService['share']>().mockResolvedValue();
    await endWith(unprotected(UNPROTECTED), { share, contactSupport });

    expect(screen.getByText('Backup erstellt und geprüft')).toBeOnTheScreen();
    expect(screen.getByText(NOT_REPLACED)).toBeOnTheScreen();
    expect(screen.getByText(NEXT)).toBeOnTheScreen();
    expect(screen.getByText(HOLDS_DELETED)).toBeOnTheScreen();
    // Nothing promises that Heimro keeps it for good.
    expect(screen.queryByText(/nicht von selbst/)).toBeNull();

    await press(SHARE_NEW);
    expect(screen.getByText(WAIT_FOR_ARRIVAL)).toBeOnTheScreen();
    await press(SHARE_PREVIOUS);
    expect(share.mock.calls).toEqual([[ZIP], [PREVIOUS_ZIP]]);
    // A later backup may delete this one too, unlike a protected one.
    expect(screen.getByText(/^Erst noch ein Backup erstellen, wenn die Datei/)).toBeOnTheScreen();
    expect(screen.queryByText(WAIT_FOR_ARRIVAL)).toBeNull();

    await press(SUPPORT);
    expect(contactSupport).toHaveBeenCalledTimes(1);
  });

  it('is counted, and the newest named, if there are several', async () => {
    await endWith(unprotected({ ...UNPROTECTED, count: 2, shareablePath: null }));

    expect(screen.getByText(/^2 frühere Backups konnte Heimro nicht prüfen/)).toBeOnTheScreen();
    expect(screen.getByText(new RegExp(`ist vom ${PREVIOUS_MOMENT}`))).toBeOnTheScreen();
    expect(noButton(SHARE_PREVIOUS)).toBeNull();
    expect(screen.queryByText(HOLDS_DELETED)).toBeNull();
    expect(button(SHARE_NEW)).toBeOnTheScreen();
  });

  it('is not named if none of them could be checked', async () => {
    await endWith(unprotected('all'));

    expect(screen.getByText(/^Heimro konnte nicht prüfen, welche früheren/)).toBeOnTheScreen();
    // Each backup would add a full copy, so it asks for one more at most, after a restart.
    expect(
      screen.getByText(/^Heimro ganz schließen: .* höchstens ein weiteres Backup .* Support/),
    ).toBeOnTheScreen();
    expect(screen.queryByText(NEXT)).toBeNull();
    expect(screen.queryByRole('button', { name: /^Backup vom .* teilen/ })).toBeNull();
    expect(button(SUPPORT)).toBeOnTheScreen();
  });

  it('is not named if the data was not fully synced: then none was replaced', async () => {
    await endWith(unprotected('not-synced'));

    expect(screen.getByText('Backup erstellt und geprüft')).toBeOnTheScreen();
    expect(screen.getByText(NOT_SYNCED)).toBeOnTheScreen();
    expect(screen.getByText(NEXT_ALL)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: /^Backup vom .* teilen/ })).toBeNull();
    expect(button(SHARE_NEW)).toBeOnTheScreen();
    expect(button(SUPPORT)).toBeOnTheScreen();
  });

  // Closing Heimro leaves this page (#499).
  it.each(['all', 'not-synced'] as const)(
    'says before the restart that the new backup is complete and to be shared now, for %s',
    async (unprotectedBackups) => {
      await endWith(unprotected(unprotectedBackups));

      expect(
        screen.getByText(
          'Das gerade erstellte Backup ist vollständig. Es jetzt teilen und an einem anderen Ort ablegen, bevor Heimro geschlossen wird.',
        ),
      ).toBeOnTheScreen();
      expect(screen.getByText(NEXT_ALL)).toBeOnTheScreen();
    },
  );

  it('never calls the new backup complete if files are missing', async () => {
    await endWith(createdWith({ missingFiles: 1, unprotectedBackups: 'all' }));

    expect(screen.queryByText(/ist vollständig/)).toBeNull();
    expect(
      screen.getByText(
        /^Das gerade erstellte Backup enthält alles außer den fehlenden Fotos oder Dokumenten[.] Es jetzt teilen/,
      ),
    ).toBeOnTheScreen();
  });

  // Later backups do not replace the new one then, so none can delete the file being read (#447).
  it('asks for no wait after sharing the new backup if the data was not fully synced', async () => {
    const share = jest.fn<BackupService['share']>().mockResolvedValue();
    await endWith(unprotected('not-synced'), { share });

    await press(SHARE_NEW);

    expect(share.mock.calls).toEqual([[ZIP]]);
    expect(screen.getByText(NOT_SYNCED)).toBeOnTheScreen();
    expect(screen.queryByText(WAIT_FOR_ARRIVAL)).toBeNull();
  });

  it('still asks to wait after sharing the new backup if none could be checked', async () => {
    await endWith(unprotected('all'));

    await press(SHARE_NEW);

    expect(screen.getByText(WAIT_FOR_ARRIVAL)).toBeOnTheScreen();
  });

  it('is offered next to a protected one, and a failed share names the right one', async () => {
    const otherZip = `${DOCUMENTS}/backups/manual/1000/Heimro-Backup.zip`;
    const outcome = createdWith({
      missingFiles: 1,
      protectedBackups: { count: 1, takenAt: 1000, shareablePath: otherZip },
      unprotectedBackups: UNPROTECTED,
    });
    await endWith(outcome, { share: () => Promise.reject(new Error('test: no dialog')) });
    expect(screen.getAllByText(HOLDS_DELETED)).toHaveLength(1);

    await press(SHARE_PREVIOUS);
    expect(
      screen.getByText(new RegExp(`oder das Backup vom ${PREVIOUS_MOMENT} nicht lesen`)),
    ).toBeOnTheScreen();
    await fireEvent.press(
      screen.getByRole('button', { name: /^Backup vom Donnerstag, 1[.] Januar 1970, .* teilen/ }),
    );
    await settle();
    expect(screen.getByText(/oder das Backup vom Donnerstag, 1[.] Januar 1970/)).toBeOnTheScreen();
    expect(screen.getByText(NOT_REPLACED)).toBeOnTheScreen();
  });
});

// #665: the new file may be unusable, so nothing on the screen vouches for it or shares it.
describe('a new backup whose end is not intact', () => {
  const EARLIER = { count: 1, takenAt: PREVIOUS_MS, shareablePath: PREVIOUS_ZIP };
  const damaged = (overrides: Partial<CreatedBackup> = {}): CreateBackupOutcome =>
    createdWith({ endIntact: false, ...overrides });

  it('names the backup, what to do next and the support, but no size and no share', async () => {
    const contactSupport = jest.fn<BackupService['contactSupport']>().mockResolvedValue();
    await endWith(damaged({ missingFiles: 2 }), { contactSupport });

    expect(screen.getByText(DAMAGED_TITLE)).toBeOnTheScreen();
    expect(screen.getByText('Backup vom Freitag, 1. Januar 2027')).toBeOnTheScreen();
    expect(screen.getByText(DAMAGED_END)).toBeOnTheScreen();
    expect(screen.getByText(DAMAGED_NEXT)).toBeOnTheScreen();
    expect(screen.queryByText(CLAIMS_CHECKED)).toBeNull();
    expect(screen.queryByText(/^Größe/)).toBeNull();
    expect(screen.queryByText(/jetzt teilen/)).toBeNull();
    expect(screen.queryByRole('button', { name: /[Tt]eilen/ })).toBeNull();

    await press(SUPPORT);
    expect(contactSupport).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['all', /^Heimro konnte nicht prüfen, welche früheren/],
    [
      'not-synced',
      // "vielleicht": a later backup does replace a ZIP that is surely cut short.
      'Heimro konnte auch nicht sicherstellen, dass die neuesten Einträge dauerhaft auf diesem Gerät gespeichert sind. Das neue Backup belegt weiter Speicher, und vielleicht ersetzen es auch spätere Backups nicht. Liegen auf diesem Gerät frühere Backups, belegen auch sie weiter Speicher.',
    ],
  ] as const)(
    'keeps the hint about the earlier backups without a claim about the new one, for %s',
    async (unprotectedBackups, hint) => {
      await endWith(damaged({ missingFiles: 1, unprotectedBackups }));

      expect(screen.getByText(DAMAGED_TITLE)).toBeOnTheScreen();
      expect(screen.getByText(DAMAGED_END)).toBeOnTheScreen();
      expect(screen.getByText(hint)).toBeOnTheScreen();
      // The only instruction (#684): a second one would ask for a backup without the restart.
      expect(screen.getByText(NEXT_ALL)).toBeOnTheScreen();
      expect(screen.queryByText(DAMAGED_NEXT)).toBeNull();
      expect(screen.queryByText(/ein neues (Backup )?erstellen/i)).toBeNull();
      expect(screen.queryByText(CLAIMS_CHECKED)).toBeNull();
      expect(screen.queryByText(/jetzt teilen/)).toBeNull();
    },
  );

  it.each([
    ['protected', { missingFiles: 1, protectedBackups: EARLIER }],
    ['not protected', { unprotectedBackups: EARLIER }],
  ])('still shares an earlier one that is %s', async (_case, earlier) => {
    const share = jest
      .fn<BackupService['share']>()
      .mockRejectedValueOnce(new Error('test: no dialog'))
      .mockResolvedValue(undefined);
    await endWith(damaged(earlier), { share });
    expect(screen.getByText(HOLDS_DELETED)).toBeOnTheScreen();
    expect(noButton(SHARE_NEW)).toBeNull();

    await press(SHARE_PREVIOUS);
    // The failed share hides nothing about the new backup.
    expect(screen.getByText('Backup nicht geteilt')).toBeOnTheScreen();
    expect(screen.getByText(DAMAGED_END)).toBeOnTheScreen();
    await press(SHARE_PREVIOUS);

    expect(share.mock.calls).toEqual([[PREVIOUS_ZIP], [PREVIOUS_ZIP]]);
    expect(screen.getByText(DAMAGED_TITLE)).toBeOnTheScreen();
    expect(screen.queryByText(CLAIMS_CHECKED)).toBeNull();
  });
});

describe('the ways out of a failed backup', () => {
  it('shares every finished backup, and offers no retry while the dialog is open', async () => {
    const dialog = deferred<void>();
    const share = jest.fn(() => dialog.promise);
    await endWith(DAMAGED, { share, keptBackups: previousOnly });
    // Only in the list, not once more among the ways out.
    expect(screen.getAllByRole('button', { name: SHARE_PREVIOUS })).toHaveLength(1);
    expect(screen.getByText(LIST_INTRO)).toBeOnTheScreen();

    await press(SHARE_PREVIOUS);
    expect(noButton('Erneut versuchen')).toBeNull();
    expect(button(SHARE_SUPPORT_DATA).props.accessibilityState).toEqual({ disabled: true });
    dialog.resolve();
    await settle();

    expect(share.mock.calls).toEqual([[PREVIOUS_ZIP]]);
    expect(button('Erneut versuchen')).toBeOnTheScreen();
    expect(screen.getByText(WAIT_AFTER_LIST)).toBeOnTheScreen();
  });

  it('says which share failed', async () => {
    const share = () => Promise.reject(new Error('test: no dialog'));
    await endWith(DAMAGED, { share, keptBackups: previousOnly });

    await press(SHARE_PREVIOUS);

    expect(
      screen.getByText(new RegExp(`oder das Backup vom ${PREVIOUS_MOMENT} nicht lesen`)),
    ).toBeOnTheScreen();
    expect(screen.getByText('Backup nicht erstellt')).toBeOnTheScreen();
  });

  it.each([
    ['too little storage', STORAGE_FULL],
    [
      'a timeout',
      failed({ code: 'snapshot-failed', step: 'B3', reason: 'timeout' } as BackupStepsFailure),
    ],
  ])('are not offered after %s', async (_case, outcome) => {
    await endWith(outcome, { keptBackups: previousOnly });

    // The list of backups is there in every state (#509).
    expect(button(SHARE_PREVIOUS)).toBeOnTheScreen();
    expect(noButton(SHARE_SUPPORT_DATA)).toBeNull();
    expect(noButton(SUPPORT)).toBeNull();
  });
});

describe('a backup that failed', () => {
  it('offers a retry and the support with codes only', async () => {
    const contactSupport = jest.fn<BackupService['contactSupport']>().mockResolvedValue();
    const create = jest
      .fn<BackupService['create']>()
      .mockResolvedValueOnce(DAMAGED)
      .mockResolvedValue(CREATED);
    await render(<BackupScreen service={fakeService({ create, contactSupport })} />);
    await press(CREATE);

    expect(screen.getByText('Backup nicht erstellt')).toBeOnTheScreen();
    await press(SUPPORT);
    expect(contactSupport).toHaveBeenCalledWith({
      code: 'snapshot-damaged',
      details: ['integrity'],
      counts: { count: null },
    });

    await press('Erneut versuchen');
    expect(screen.getByText('Backup erstellt und geprüft')).toBeOnTheScreen();
  });

  it('opens the storage settings, never offers to delete a backup, and has no ways out', async () => {
    const openStorageSettings = jest.fn(() => Promise.resolve(true));
    await endWith(STORAGE_FULL, { openStorageSettings });

    expect(screen.getByText(/mindestens 513 MB frei/)).toBeOnTheScreen();
    expect(noButton('Vorheriges Backup löschen')).toBeNull();
    expect(noButton(SUPPORT)).toBeNull();
    await press('Speicher verwalten');

    expect(openStorageSettings).toHaveBeenCalledTimes(1);
  });

  it('says how to go on when the storage settings do not open', async () => {
    const alert = spyOnAlert();
    await endWith(STORAGE_FULL, { openStorageSettings: () => Promise.resolve(false) });

    await press('Speicher verwalten');

    expect(alert.last().title).toBe('Einstellungen nicht geöffnet');
    expect(alert.last().message).toContain(KEEP_HEIMRO);
    await alert.press('Schließen');
  });

  it('leaves out the storage button where the platform cannot open the settings', async () => {
    await endWith(STORAGE_FULL, { openStorageSettings: null });

    expect(noButton('Speicher verwalten')).toBeNull();
    expect(button('Erneut versuchen')).toBeOnTheScreen();
  });

  it('leads to the trash when the backup is too large', async () => {
    await endWith(
      failed({ code: 'backup-too-large', cap: 'entries', actual: 100_002, limit: 100_000 }),
    );

    await press('Papierkorb leeren');

    expect(router.push).toHaveBeenCalledWith('/more/trash');
    expect(button(SUPPORT)).toBeOnTheScreen();
  });

  it('shows the general message for an error nobody expected', async () => {
    const create = () => Promise.reject(new Error('test: a bug'));
    await render(<BackupScreen service={fakeService({ create })} />);

    await press(CREATE);

    expect(screen.getByText('Backup fehlgeschlagen')).toBeOnTheScreen();
    expect(screen.queryByText(/a bug/)).toBeNull();
    expect(button('Erneut versuchen')).toBeOnTheScreen();
  });
});

describe('a backup that did not start', () => {
  it('offers a retry and the support after a failed cleanup', async () => {
    const contactSupport = jest.fn<BackupService['contactSupport']>().mockResolvedValue();
    await endWith(
      { status: 'cleanup-failed', code: 'leftoverCleanupFailed', failedSteps: ['pending-zip'] },
      { contactSupport },
    );

    expect(screen.getByText('Backup nicht gestartet')).toBeOnTheScreen();
    expect(button('Erneut versuchen')).toBeOnTheScreen();
    await press(SUPPORT);
    expect(contactSupport).toHaveBeenCalledWith({
      code: 'leftoverCleanupFailed',
      details: ['pending-zip'],
    });
  });

  it('asks for a restart while a restore is unfinished, without a button', async () => {
    await endWith({ status: 'restart-required' });

    expect(screen.getByText('Bitte Heimro neu starten')).toBeOnTheScreen();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });

  it('shows why as soon as the database cannot be read any more', async () => {
    await endWith({ status: 'unavailable', reason: 'not-opened' });

    expect(screen.getByText('Backup gerade nicht möglich')).toBeOnTheScreen();
  });
});

describe('when no backup can be made', () => {
  it.each([
    ['storage-full', /zu wenig Speicher frei/, true],
    ['storage-full', new RegExp(KEEP_HEIMRO), true],
    ['not-opened', /beim Start nicht öffnen/, false],
    ['restart-required', /nicht sauber abbrechen.*Heimro ganz schließen/, false],
    ['check-stuck', /reagiert nicht mehr/, false],
  ] as const)('says so at once: %s', async (reason, text, storage) => {
    const contactSupport = jest.fn<BackupService['contactSupport']>().mockResolvedValue();
    const openStorageSettings = jest.fn(() => Promise.resolve(true));
    const service = fakeService({
      noBackupReason: () => reason,
      contactSupport,
      openStorageSettings,
    });
    await render(<BackupScreen service={service} />);

    expect(screen.getByText(text)).toBeOnTheScreen();
    // Not true if a repair succeeded and the database start after it failed (#305).
    expect(screen.queryByText(/an den Daten nichts verändert/)).toBeNull();
    expect(noButton(CREATE)).toBeNull();
    await press(SUPPORT);
    expect(contactSupport).toHaveBeenCalledWith(undefined);
    if (storage) {
      await press('Speicher verwalten');
      expect(openStorageSettings).toHaveBeenCalledTimes(1);
    } else {
      expect(noButton('Speicher verwalten')).toBeNull();
    }
  });
});

describe('when the data folder looks unexpected at the start (#342)', () => {
  const SUPPORT_FILE = '/cache/support/a/support.zip';
  const NO_BACKUP = /kein Backup gefunden, das sich teilen lässt/;

  /** The service after such a start; `overrides` changes what is left on the device. */
  const startFailedService = (overrides: Partial<BackupService> = {}): BackupService =>
    fakeService({
      noBackupReason: () => 'data-folder-unexpected',
      keptBackups: previousOnly,
      finishedSafetyBackups: () => ['pending', 'safety'],
      ...overrides,
    });

  it('offers every backup, support data and the support at once, and no new backup', async () => {
    const share = jest.fn<BackupService['share']>().mockResolvedValue();
    const contactSupport = jest.fn<BackupService['contactSupport']>().mockResolvedValue();
    const copySafetyBackup = jest
      .fn<BackupService['copySafetyBackup']>()
      .mockResolvedValue('/cache/shared-backup/a/copy.zip');
    await render(
      <BackupScreen
        service={startFailedService({
          share,
          contactSupport,
          copySafetyBackup,
          shareSafetyBackupCopy: () => Promise.resolve(),
        })}
      />,
    );

    expect(screen.getByText('Daten können nicht geöffnet werden')).toBeOnTheScreen();
    expect(screen.getByText(/Die App und ihre Daten nicht löschen/)).toBeOnTheScreen();
    expect(screen.getByText(UNENCRYPTED)).toBeOnTheScreen();
    expect(screen.getByText(LIST_INTRO)).toBeOnTheScreen();
    expect(screen.getAllByRole('button', { name: SHARE_PREVIOUS })).toHaveLength(1);
    expect(screen.queryByText(NO_BACKUP)).toBeNull();
    expect(screen.queryByText(/abgesichert/i)).toBeNull();
    expect(noButton(CREATE)).toBeNull();

    await press(SHARE_PREVIOUS);
    expect(share).toHaveBeenCalledWith(PREVIOUS_ZIP);
    // Nothing here starts a new backup, so no text warns of one.
    expect(screen.queryByText(/Ein neues Backup kann/)).toBeNull();
    await press('Sicherheits-Backup der unterbrochenen Wiederherstellung teilen');
    expect(copySafetyBackup).toHaveBeenCalledWith('pending', expect.anything(), undefined);
    await press(SUPPORT);
    expect(contactSupport).toHaveBeenCalledWith({ code: 'data-folder-unexpected' });
  });

  it('writes the support data for this state, and says what may be in it', async () => {
    const writeSupportData = jest.fn<BackupService['writeSupportData']>().mockResolvedValue({
      path: SUPPORT_FILE,
      size: 1,
      missing: { databaseFiles: 0, walFiles: 0, storedFiles: 0, folders: 0 },
    });
    const shareSupportData = jest.fn<BackupService['shareSupportData']>().mockResolvedValue();
    const alert = spyOnAlert();
    const service = startFailedService({ writeSupportData, shareSupportData });
    await render(<BackupScreen service={service} />);

    expect(screen.getByText(/auch ältere Kopien davon/)).toBeOnTheScreen();
    await press(SHARE_SUPPORT_DATA);
    // The ZIP may hold nothing but copies of the database, so nothing promises the photos.
    const { message } = alert.last();
    expect(message).toContain('was Heimro auf diesem Gerät noch findet');
    expect(message).toContain('Fotos und Dokumente können fehlen');
    for (const fact of [
      'kein Backup',
      'nicht verschlüsselt',
      'ältere Datenbestände',
      'Reste endgültig gelöschter Einträge',
      'Wer die Datei hat, kann alles lesen',
    ]) {
      expect(message).toContain(fact);
    }
    expect(message).not.toMatch(/alles aus Heimro|alle Fotos/);
    await alert.press('Teilen');
    await settle();
    expect(screen.queryByText(/alles aus Heimro|alle Fotos|alle Daten als Datei/)).toBeNull();

    expect(writeSupportData).toHaveBeenCalledWith('data-folder-unexpected');
    expect(shareSupportData).toHaveBeenCalledWith(SUPPORT_FILE, expect.anything());
  });

  it('says that no backup and no support data was found, with the support as next step', async () => {
    const alert = spyOnAlert();
    const service = startFailedService({
      keptBackups: () => Promise.resolve(keptBackupsOf([])),
      finishedSafetyBackups: () => [],
      writeSupportData: () =>
        Promise.reject(
          new SupportDataError({ code: 'support-data-failed', reason: 'nothing-found' }),
        ),
    });
    await render(<BackupScreen service={service} />);

    expect(screen.getByText(NO_BACKUP)).toBeOnTheScreen();
    expect(screen.queryByText(HOLDS_DELETED)).toBeNull();
    await press(SHARE_SUPPORT_DATA);
    await alert.press('Teilen');
    await settle();

    expect(screen.getByText(/keine Daten gefunden.*Support kontaktieren/)).toBeOnTheScreen();
    expect(button(SUPPORT)).toBeOnTheScreen();
  });

  it('keeps the ways out when sharing a backup fails', async () => {
    const share = () => Promise.reject(new Error('test: no share dialog'));
    await render(<BackupScreen service={startFailedService({ share })} />);

    await press(SHARE_PREVIOUS);

    expect(
      screen.getByText(new RegExp(`Backup vom ${PREVIOUS_MOMENT} nicht lesen. Erneut teilen.`)),
    ).toBeOnTheScreen();
    expect(button(SHARE_PREVIOUS)).toBeOnTheScreen();
    expect(button(SHARE_SUPPORT_DATA)).toBeOnTheScreen();
  });

  it('offers them too if only the tap on "Backup erstellen" finds out', async () => {
    await endWith(
      { status: 'unavailable', reason: 'data-folder-unexpected' },
      { keptBackups: previousOnly },
    );

    expect(button(SHARE_PREVIOUS)).toBeOnTheScreen();
    expect(button(SHARE_SUPPORT_DATA)).toBeOnTheScreen();
  });
});

describe('when an interrupted restore could not be repaired (#305)', () => {
  it('offers the same ways out with its own text, and names the step to the support', async () => {
    const contactSupport = jest.fn<BackupService['contactSupport']>().mockResolvedValue();
    const writeSupportData = jest
      .fn<BackupService['writeSupportData']>()
      .mockRejectedValue(
        new SupportDataError({ code: 'support-data-failed', reason: 'nothing-found' }),
      );
    const alert = spyOnAlert();
    const service = fakeService({
      noBackupReason: () => 'restore-recovery-failed',
      repairProblem: () => ({ kind: 'failed', failure: 'delete-marker' }),
      keptBackups: previousOnly,
      finishedSafetyBackups: () => ['pending', 'safety'],
      contactSupport,
      writeSupportData,
    });
    await render(<BackupScreen service={service} />);

    expect(
      screen.getByRole('header', { name: 'Wiederherstellung nicht abgeschlossen' }),
    ).toBeOnTheScreen();
    expect(screen.getByText(/Heimro hat die Daten nicht gelöscht/)).toBeOnTheScreen();
    expect(screen.queryByText(/weder geöffnet noch verändert/)).toBeNull();
    expect(noButton(CREATE)).toBeNull();
    expect(button(SHARE_PREVIOUS)).toBeOnTheScreen();
    expect(
      button('Sicherheits-Backup der unterbrochenen Wiederherstellung teilen'),
    ).toBeOnTheScreen();
    await press(SUPPORT);
    expect(contactSupport).toHaveBeenCalledWith({
      code: 'restore-recovery-failed',
      details: ['delete-marker'],
    });

    await press(SHARE_SUPPORT_DATA);
    // The photos are usually still there, so whoever gets the file can see them.
    expect(alert.last().message).toContain('Fotos und Dokumente, Einträge');
    expect(alert.last().message).toContain('Etwas davon kann fehlen');
    await alert.press('Teilen');
    await settle();
    expect(writeSupportData).toHaveBeenCalledWith('restore-recovery-failed');
  });

  // ADR-0056: no safety backup of the old data exists then, only what was there before.
  it("offers the earlier backups and support data after safety: 'folder' (#444)", async () => {
    const unchecked = await swapFrom({ safety: 'folder' }, { endsAt: endsAfter('quick check') });
    const { automatic, started, after } = await startApp(endProcess(unchecked.after), {
      fails: ({ name }) => name.startsWith('rename data '),
    });
    if (automatic?.status !== 'failed' || started?.status.kind !== 'failed') {
      throw new Error('the app is not closed');
    }
    const { failure } = automatic;
    const { reason } = started.status;
    expect([failure, reason]).toEqual(['data-aside', 'restore-recovery-failed']);
    const found = findSafetyBackups(leftoverFilesOf(filesOf(after)), () => undefined);
    const service = fakeService({
      noBackupReason: () => 'restore-recovery-failed',
      repairProblem: () => ({ kind: 'failed', failure }),
      keptBackups: previousOnly,
      finishedSafetyBackups: () => found,
      safetyBackups: () => Promise.resolve(safetyListOf(found)),
    });

    await render(<BackupScreen service={service} />);
    await settle();

    expect(noButton(CREATE)).toBeNull();
    expect(button(SHARE_PREVIOUS)).toBeOnTheScreen();
    expect(button('Sicherheits-Backup, Datum unbekannt teilen')).toBeOnTheScreen();
    expect(noButton('Sicherheits-Backup der unterbrochenen Wiederherstellung teilen')).toBeNull();
    expect(button(SHARE_SUPPORT_DATA)).toBeOnTheScreen();
    expect(button(SUPPORT)).toBeOnTheScreen();
  });

  it('still warns what the support data holds before it is shared (#442)', async () => {
    const alert = spyOnAlert();
    await render(
      <BackupScreen
        service={fakeService({
          noBackupReason: () => 'restore-recovery-failed',
          repairProblem: () => ({ kind: 'failed', failure: 'delete-marker' }),
        })}
      />,
    );

    await press(SHARE_SUPPORT_DATA);

    const { message } = alert.last();
    for (const fact of [
      'kein Backup und lässt sich nicht wiederherstellen',
      'nicht verschlüsselt',
      'Papierkorb und Verlauf',
      'ältere Datenbestände',
      'Reste endgültig gelöschter Einträge',
      'Wer die Datei hat, kann alles lesen',
    ]) {
      expect(message).toContain(fact);
    }
  });

  it.each<[string, Partial<BackupService>]>([
    ['a manual backup', { keptBackups: previousOnly }],
    ['only a safety backup', { finishedSafetyBackups: () => ['pending'] }],
  ])('says that %s can lack the newest entries, and points to Home', async (_case, backups) => {
    for (const kind of ['failed', 'restart-required'] as const) {
      const { unmount } = await render(
        <BackupScreen
          service={fakeService({
            noBackupReason: () => 'restore-recovery-failed',
            repairProblem: () => ({ kind, failure: 'delete-marker' }),
            ...backups,
          })}
        />,
      );

      const text = screen.getByText(MAY_LACK_NEWEST).props.children;
      expect(text).toContain('Daten für den Support können sie enthalten');
      expect(text).toContain('auch dort kann etwas fehlen');
      expect(text).toContain('kein Backup');
      expect(screen.queryAllByText(/Unter „Home“ steht, was jetzt helfen kann/)).toHaveLength(
        kind === 'failed' ? 1 : 0,
      );
      await unmount();
    }
  });

  it('says nothing about the content of backups if there is none', async () => {
    const service = fakeService({
      noBackupReason: () => 'restore-recovery-failed',
      repairProblem: () => ({ kind: 'failed', failure: 'delete-marker' }),
    });
    await render(<BackupScreen service={service} />);

    expect(screen.getByText(/kein Backup gefunden, das sich teilen lässt/)).toBeOnTheScreen();
    expect(screen.queryByText(MAY_LACK_NEWEST)).toBeNull();
  });

  it('claims no unfinished restore once only a restart helps, and offers the same ways out', async () => {
    const contactSupport = jest.fn<BackupService['contactSupport']>().mockResolvedValue();
    const service = fakeService({
      noBackupReason: () => 'restore-recovery-failed',
      // The restored data can be complete by then: only `restore-check.started` may be left.
      repairProblem: () => ({ kind: 'restart-required', failure: 'latch-held' }),
      keptBackups: previousOnly,
      contactSupport,
    });
    await render(<BackupScreen service={service} />);

    expect(screen.getByRole('header', { name: 'Bitte Heimro neu starten' })).toBeOnTheScreen();
    expect(screen.queryByText(/nicht abgeschlossen|unterbrochen/)).toBeNull();
    expect(screen.getByText(/das Telefon neu starten/)).toBeOnTheScreen();
    expect(noButton(CREATE)).toBeNull();
    expect(button(SHARE_PREVIOUS)).toBeOnTheScreen();
    expect(button(SHARE_SUPPORT_DATA)).toBeOnTheScreen();
    await press(SUPPORT);
    expect(contactSupport).toHaveBeenCalledWith({
      code: 'restore-recovery-failed',
      details: ['latch-held'],
    });
  });
});

describe('backupFileName', () => {
  it('is the text plus the local date in plain ASCII', () => {
    const march = new Date(2027, 2, 4, 23, 59).getTime();

    expect(backupFileName(i18n.t('backup.fileName'), march)).toBe('Heimro-Backup-2027-03-04.zip');
  });
});
