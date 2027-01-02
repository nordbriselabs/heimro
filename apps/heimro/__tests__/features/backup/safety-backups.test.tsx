// The list of the safety backups on the backup screen (#514): what each entry says and offers, and deleting
// one with its questions. The last part runs the real lists and the real delete over fake files. What goes
// here can be the only copy, so most tests check what stays. Synthetic data only.
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Alert } from 'react-native';

import { BackupScreen } from '../../../features/backup/backup-screen';
import type { BackupService } from '../../../features/backup/use-backup';
import { loadStoredFileStat } from '../../../modules/stored-file-stat';
import { appDataLock } from '../../../services/backup/data-lock';
import {
  isLiveDataOpen,
  keptLiveManualBackups,
} from '../../../services/backup/expo-kept-manual-backups';
import { createExpoLeftoverFiles } from '../../../services/backup/expo-leftover-files';
import {
  deleteLiveSafetyBackup,
  type LiveSafetyBackupDeletion,
} from '../../../services/backup/expo-safety-backup-deletion';
import { liveSafetyBackups } from '../../../services/backup/expo-safety-backup-list';
import type { CreateBackupOutcome, NoBackupReason } from '../../../services/backup/manual-backup';
import { SafetyBackupCopyError } from '../../../services/backup/safety-backup-copy';
import {
  readSafetyBackups,
  type SafetyBackupList,
} from '../../../services/backup/safety-backup-list';
import { createNobleSha256 } from '../../../services/backup/sha256';
import { CheckStuckError } from '../../../services/backup/stuck-check';
import { holdDatabase } from '../../../services/database/live-database-slot';
import type { FileTree } from '../../../services/files/file-stat';
import { spyOnAlert, type AlertSpy } from '../../../test-support/alert-spy';
import { failedStart } from '../../../test-support/failed-start';
import { fakeMarkerFiles } from '../../../test-support/fake-backup-step-files';
import { blur, refocus } from '../../../test-support/fake-focus';
import {
  createFakeLeftoverFiles,
  FAKE_DOCUMENT_DIRECTORY,
  type FakeLeftoverFiles,
} from '../../../test-support/fake-leftover-files';
import { keptBackupsOf } from '../../../test-support/kept-backups';
import { NO_RESTORE } from '../../../test-support/no-restore-service';
import { safetyBackupsOf, type SafetyBackupInput } from '../../../test-support/safety-backups';
import { cutShortZip, storedZip } from '../../../test-support/stored-zip';

jest.mock('expo-router', () => ({
  router: { push: jest.fn() },
  useFocusEffect: jest.requireActual<typeof import('../../../test-support/fake-focus')>(
    '../../../test-support/fake-focus',
  ).fakeUseFocusEffect,
}));
jest.mock('../../../services/backup/expo-leftover-files', () => ({
  createExpoLeftoverFiles: jest.fn(),
}));
jest.mock('../../../services/backup/expo-kept-manual-backups', () => ({
  keptLiveManualBackups: jest.fn(),
  isLiveDataOpen: jest.fn(),
}));
jest.mock('../../../services/backup/expo-safety-backup-list', () => ({
  liveSafetyBackups: jest.fn(),
}));
jest.mock('../../../modules/stored-file-stat', () => ({ loadStoredFileStat: jest.fn() }));

/** 2026-12-01 and 2026-12-02, 09:05 on the device. */
const FIRST_MS = new Date(2026, 11, 1, 9, 5).getTime();
const SECOND_MS = new Date(2026, 11, 2, 9, 5).getTime();
const FIRST_MOMENT = 'Dienstag, 1. Dezember 2026, 09:05 Uhr';
const SECOND_MOMENT = 'Mittwoch, 2. Dezember 2026, 09:05 Uhr';

const SAFETY: SafetyBackupInput = {
  backup: 'safety',
  date: { kind: 'data-from', at: FIRST_MS },
};
const KEPT: SafetyBackupInput = { backup: { keptAt: SECOND_MS } };
const NOT_READABLE = { canShareAndRestore: false, fingerprint: null } as const;
const CUT_SHORT = { canShareAndRestore: false } as const;
const MANUAL = { takenAt: SECOND_MS, shareablePath: '/manual.zip' };

const SAFETY_NAME = `Sicherheits-Backup vom ${FIRST_MOMENT}`;
const KEPT_NAME = `Sicherheits-Backup, beiseitegelegt am ${SECOND_MOMENT}`;
const DELETE_SAFETY = `${SAFETY_NAME} löschen`;
const DELETE_KEPT = `${KEPT_NAME} löschen`;
const SHARE_SAFETY = `${SAFETY_NAME} teilen`;
const DELETE_MANUAL = `Backup vom ${SECOND_MOMENT} löschen`;
const CREATE = 'Backup erstellen';
const RETRY = 'Erneut versuchen';
const DELETE = 'Löschen';
const ANYWAY = 'Trotzdem löschen';

const SET_ASIDE_NOTE = /^Das ist der Zeitpunkt, zu dem Heimro es beiseitegelegt hat/;
const UNUSABLE = 'Es lässt sich nicht mehr verwenden.';
const MAY_BE_WHOLE = 'Es kann trotzdem vollständig sein.';
const ONLY_COPY = 'Vielleicht liegen sie sonst nirgends, und das ist die einzige Kopie';
const BEFORE_RESTORE = 'die Daten, die vor einer Wiederherstellung in Heimro waren';
const FOR_GOOD = 'Das Löschen lässt sich nicht rückgängig machen';
const HOLDS_DELETED = 'kann Einträge enthalten, die inzwischen endgültig gelöscht sind';
const NOT_COUNTED = 'das Sicherheits-Backup einer unterbrochenen Wiederherstellung sind nicht';
const NONE_READABLE = 'ist kein Backup, das Heimro gerade fehlerfrei lesen kann';
const SHARE_FIRST = 'das Backup teilen und an einem anderen Ort ablegen';
const UNREADABLE_TITLE = 'Sicherheits-Backups nicht gelesen';
const WAITING = /^Heimro löscht, sobald kein anderer Vorgang mehr läuft/;
const NOTHING = 'Nichts gelöscht';
const CHANGED = /^Was in der Nachfrage stand, stimmt nicht mehr/;
const FAILED = /^Heimro konnte das nicht löschen oder nicht feststellen, ob es gelöscht ist: /;
const NOT_LISTED = 'In der Liste steht es jetzt nicht mehr.';
const LATER = /Bleibt es dabei, den Support kontaktieren[.]$/;

const GONE = { status: 'done', remains: 'nothing' } as const;
const ZIP_LEFT = { status: 'done', remains: 'zip' } as const;
const CONFIRM = {
  status: 'confirm-unreadable',
  zip: { sizeInBytes: 12_300_000, modifiedAt: 9 },
} as const;

const button = (name: string) => screen.getByRole('button', { name });
const noButton = (name: string) => screen.queryByRole('button', { name });
const isDisabled = (name: string): unknown => button(name).props.accessibilityState.disabled;

/** Runs timers of 0 ms and promises until the flow waits for something else. */
async function settle(): Promise<void> {
  await act(async () => {
    for (let round = 0; round < 5; round += 1) {
      await new Promise<void>((resolve) => setTimeout(() => resolve(), 0));
    }
  });
}

async function press(name: string): Promise<void> {
  await fireEvent.press(button(name));
  await settle();
}

/** A promise the test settles. */
function deferred<T>(): { readonly promise: Promise<T>; resolve(value: T): void } {
  let settleWith: (value: T) => void = () => undefined;
  const promise = new Promise<T>((resolve) => {
    settleWith = resolve;
  });
  return { promise, resolve: (value) => settleWith(value) };
}

let alert: AlertSpy;

async function answer(label: string): Promise<void> {
  await alert.press(label);
  await settle();
}

/** Presses `name` and answers the first question with "Löschen". */
async function confirmDelete(name: string): Promise<void> {
  await press(name);
  await answer(DELETE);
}

const question = (): string => alert.last().message ?? '';

/** Opens the screen; the reads of the list give `results` in turn, then the last one again. */
async function open(
  results: readonly SafetyBackupList[],
  overrides: Partial<BackupService> = {},
  outcomes: readonly LiveSafetyBackupDeletion[] = [],
) {
  alert = spyOnAlert();
  const safetyBackups = jest.fn<BackupService['safetyBackups']>();
  for (const result of results.slice(0, -1)) safetyBackups.mockResolvedValueOnce(result);
  safetyBackups.mockResolvedValue(results.at(-1) ?? safetyBackupsOf([]));
  const deleteSafetyBackup = jest.fn<BackupService['deleteSafetyBackup']>();
  for (const outcome of outcomes) deleteSafetyBackup.mockResolvedValueOnce(outcome);
  const keptBackups = jest.fn<BackupService['keptBackups']>().mockResolvedValue(keptBackupsOf([]));
  const service: BackupService = {
    noBackupReason: () => null,
    create: () => Promise.resolve({ status: 'cancelled' }),
    share: () => Promise.resolve(),
    keptBackups,
    isDataOpen: () => true,
    deleteBackup: () => Promise.reject(new Error('test: no delete of a manual backup expected')),
    safetyBackups,
    deleteSafetyBackup,
    dataFoldersAside: () => Promise.resolve({ status: 'read', folders: [] }),
    deleteDataFolderAside: () => Promise.reject(new Error('test: no data folder expected')),
    finishedSafetyBackups: () => [],
    copySafetyBackup: () => Promise.reject(new Error('test: no copy expected')),
    shareSafetyBackupCopy: () => Promise.resolve(),
    discardSafetyBackupCopy: () => Promise.resolve(),
    writeSupportData: () => Promise.reject(new Error('test: no support data expected')),
    shareSupportData: () => Promise.reject(new Error('test: no support data expected')),
    discardSupportData: () => Promise.resolve(true),
    ...NO_RESTORE,
    repairProblem: () => null,
    contactSupport: () => Promise.resolve(),
    openStorageSettings: null,
    ...overrides,
  };
  const { unmount } = await render(<BackupScreen service={service} />);
  await settle();
  return { safetyBackups, deleteSafetyBackup, keptBackups, unmount };
}

afterEach(() => {
  jest.restoreAllMocks();
  delete globalThis.__nordbriseWalloryDataLock;
  delete globalThis.__nordbriseWalloryLiveDatabase;
  delete globalThis.__nordbriseHeimroStuckCheck;
});

describe('the list', () => {
  it('shows each with date, size, share and delete, without a failed backup before', async () => {
    await open([safetyBackupsOf([SAFETY, { ...KEPT, sizeInBytes: null }])]);

    expect(screen.getByRole('header', { name: 'Sicherheits-Backups' })).toBeOnTheScreen();
    expect(screen.getByText(SAFETY_NAME)).toBeOnTheScreen();
    expect(screen.getByText('Größe: 13 MB')).toBeOnTheScreen();
    expect(screen.getByText(KEPT_NAME)).toBeOnTheScreen();
    expect(screen.getByText('Größe unbekannt')).toBeOnTheScreen();
    // Only for the one whose manifest gives no date.
    expect(screen.getByText(SET_ASIDE_NOTE)).toBeOnTheScreen();
    for (const name of [SHARE_SAFETY, DELETE_SAFETY, `${KEPT_NAME} teilen`, DELETE_KEPT]) {
      expect(isDisabled(name)).toBe(false);
    }
  });

  it('shows nothing if there is none', async () => {
    await open([safetyBackupsOf([])]);
    // The start of every title, name and intro; the privacy text names them always (#292).
    expect(screen.queryByText(/^(Sicherheits-Backup|Vor dem Wiederherstellen)/)).toBeNull();
  });

  // #689: the question during a restore sends the user here to share them.
  it.each<NoBackupReason>([
    'not-opened',
    'storage-full',
    'restart-required',
    'data-folder-unexpected',
    'restore-recovery-failed',
  ])('shows them also if no backup is possible: %s', async (reason) => {
    const copySafetyBackup = jest.fn<BackupService['copySafetyBackup']>().mockResolvedValue('/c');
    await open([safetyBackupsOf([SAFETY])], {
      noBackupReason: () => reason,
      isDataOpen: () => false,
      finishedSafetyBackups: () => ['safety'],
      copySafetyBackup,
    });

    expect(screen.getAllByRole('button', { name: /^Sicherheits-Backup.* teilen$/ })).toHaveLength(
      1,
    );
    expect(isDisabled(DELETE_SAFETY)).toBe(false);
    await press(SHARE_SAFETY);
    expect(copySafetyBackup).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/^Heimro löscht die Kopie des Sicherheits-Backups/)).toBeOnTheScreen();
  });

  it('names no date the clock got wrong, and tells apart what has the same name', async () => {
    const noDate = { date: null };
    await open([
      safetyBackupsOf([
        { backup: 'safety' },
        { backup: { keptAt: 2 }, ...noDate },
        { backup: { keptAt: 1 }, ...noDate },
      ]),
    ]);

    expect(screen.getByText('Sicherheits-Backup, Datum unbekannt')).toBeOnTheScreen();
    const unknown = 'Sicherheits-Backup, beiseitegelegt, Zeitpunkt unbekannt';
    expect(screen.getByText(`${unknown} (Nr. 1)`)).toBeOnTheScreen();
    expect(screen.getByText(`${unknown} (Nr. 2)`)).toBeOnTheScreen();
    expect(screen.queryByText(/1970/)).toBeNull();
  });

  it('offers only to delete one without an intact end, and says that it is of no use', async () => {
    await open([safetyBackupsOf([{ ...SAFETY, ...CUT_SHORT }])]);

    expect(screen.getByText(new RegExp(UNUSABLE))).toBeOnTheScreen();
    expect(noButton(SHARE_SAFETY)).toBeNull();
    expect(button(DELETE_SAFETY)).toBeOnTheScreen();
  });

  it('never calls one it cannot read damaged, and offers to read it again first', async () => {
    await open([safetyBackupsOf([{ ...SAFETY, ...NOT_READABLE }]), safetyBackupsOf([SAFETY])]);

    expect(screen.getByText(new RegExp(MAY_BE_WHOLE))).toBeOnTheScreen();
    expect(screen.queryByText(/beschädigt|nicht mehr verwenden/)).toBeNull();
    expect(noButton(SHARE_SAFETY)).toBeNull();
    await press(`${SAFETY_NAME} erneut lesen`);

    expect(button(SHARE_SAFETY)).toBeOnTheScreen();
    expect(screen.queryByText(new RegExp(MAY_BE_WHOLE))).toBeNull();
  });

  it.each([
    ['says so', () => Promise.resolve<SafetyBackupList>({ status: 'unreadable' })],
    ['throws', () => Promise.reject(new Error('test: /secret'))],
  ])('is an error with a retry, never empty, if reading %s', async (_case, first) => {
    const safetyBackups = jest
      .fn<BackupService['safetyBackups']>()
      .mockImplementationOnce(first)
      .mockImplementationOnce(first)
      .mockResolvedValue(safetyBackupsOf([SAFETY]));
    await open([], { safetyBackups });

    expect(screen.getByText(UNREADABLE_TITLE)).toBeOnTheScreen();
    expect(screen.queryByText(LATER)).toBeNull();
    await press(RETRY);
    expect(screen.getByText(LATER)).toBeOnTheScreen();
    await press(RETRY);

    expect(screen.queryByText(UNREADABLE_TITLE)).toBeNull();
    expect(button(DELETE_SAFETY)).toBeOnTheScreen();
  });

  it('does not claim that there is no backup while it cannot tell', async () => {
    const reason: Partial<BackupService> = { noBackupReason: () => 'data-folder-unexpected' };
    const none = /kein Backup gefunden/;
    for (const list of [
      { status: 'unreadable' } as const,
      safetyBackupsOf([{ ...SAFETY, ...NOT_READABLE }]),
      safetyBackupsOf([SAFETY]),
    ]) {
      const { unmount } = await open([list], reason);
      expect(screen.queryByText(none)).toBeNull();
      await unmount();
    }
    await open([safetyBackupsOf([{ ...SAFETY, ...CUT_SHORT }])], reason);
    expect(screen.getByText(none)).toBeOnTheScreen();
  });

  it('is read again after a backup and when the user comes back', async () => {
    const { safetyBackups } = await open([safetyBackupsOf([SAFETY]), safetyBackupsOf([KEPT])]);
    await press(CREATE);
    expect(button(DELETE_KEPT)).toBeOnTheScreen();
    expect(noButton(DELETE_SAFETY)).toBeNull();
    await blur();
    await refocus();
    await settle();
    expect(safetyBackups).toHaveBeenCalledTimes(3);
  });
});

describe('sharing one of the list', () => {
  it('reads again if another backup has its place by then, and shares nothing', async () => {
    const shareSafetyBackupCopy = jest.fn<BackupService['shareSafetyBackupCopy']>();
    const { safetyBackups } = await open([safetyBackupsOf([SAFETY]), safetyBackupsOf([])], {
      copySafetyBackup: () => Promise.reject(new SafetyBackupCopyError({ code: 'not-as-shown' })),
      shareSafetyBackupCopy,
    });

    await press(SHARE_SAFETY);

    expect(shareSafetyBackupCopy).not.toHaveBeenCalled();
    expect(safetyBackups).toHaveBeenCalledTimes(2);
    // Also if the list is empty now.
    expect(screen.getByText(/vielleicht ein anderes Sicherheits-Backup/)).toBeOnTheScreen();
  });

  it('lets nothing be deleted, created or shared while a copy is made or shared', async () => {
    const copied = deferred<string | null>();
    const dialog = deferred<void>();
    await open([safetyBackupsOf([SAFETY, KEPT])], {
      keptBackups: () => Promise.resolve(keptBackupsOf([MANUAL])),
      copySafetyBackup: () => copied.promise,
      shareSafetyBackupCopy: () => dialog.promise,
    });
    const all = [DELETE_SAFETY, DELETE_KEPT, SHARE_SAFETY, DELETE_MANUAL, CREATE];

    await press(SHARE_SAFETY);
    expect(all.map(isDisabled)).toEqual(all.map(() => true));
    copied.resolve('/copy');
    await settle();
    expect(all.map(isDisabled)).toEqual(all.map(() => true));
    await press(DELETE_SAFETY);
    expect(alert.shown()).toHaveLength(0);
    dialog.resolve();
    await settle();

    expect(all.map(isDisabled)).toEqual(all.map(() => false));
  });
});

describe('while a backup or restore hangs (#709)', () => {
  const NO_BACKUP =
    /^Ein Backup oder eine Wiederherstellung reagiert nicht mehr.*kein Backup erstellen.*Sicherheits-Backups.*nicht teilen.*Heimro ganz schließen/;
  const NO_SHARE =
    /^Ein Backup oder eine Wiederherstellung reagiert nicht mehr.*kein Sicherheits-Backup teilen.*Heimro ganz schließen.*wieder öffnen und erneut teilen.*Die App nicht löschen/;
  const SHARE_KEPT = `${KEPT_NAME} teilen`;
  const SHARE_MANUAL = `Backup vom ${SECOND_MOMENT} teilen`;
  const COPYING = /^Eine Kopie des Sicherheits-Backups wird erstellt/;

  /** The list says what helps instead of offering a share that could never end. */
  function expectNoSafetyShare(): void {
    expect(screen.getByText(SAFETY_NAME)).toBeOnTheScreen();
    expect(screen.getByText(KEPT_NAME)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: /^Sicherheits-Backup.*teilen/ })).toBeNull();
    expect(screen.getByText(NO_BACKUP)).toBeOnTheScreen();
    expect(screen.getByText(NO_SHARE)).toBeOnTheScreen();
    expect(screen.queryByText(/deinstallier/i)).toBeNull();
    expect(noButton(CREATE)).toBeNull();
  }

  it('offers no safety backup to share, but still the manual ones, which wait for nothing', async () => {
    const share = jest.fn<BackupService['share']>().mockResolvedValue();
    await open([safetyBackupsOf([SAFETY, KEPT])], {
      noBackupReason: () => 'check-stuck',
      finishedSafetyBackups: () => ['pending', 'safety', { keptAt: SECOND_MS }],
      keptBackups: () => Promise.resolve(keptBackupsOf([MANUAL])),
      share,
    });

    expectNoSafetyShare();
    await press(SHARE_MANUAL);
    expect(share).toHaveBeenCalledWith(MANUAL.shareablePath);
  });

  it('still offers to delete each, and asks first (#712)', async () => {
    const { deleteSafetyBackup } = await open([safetyBackupsOf([SAFETY, KEPT])], {
      noBackupReason: () => 'check-stuck',
    });

    for (const name of [DELETE_SAFETY, DELETE_KEPT]) {
      expect(isDisabled(name)).toBe(false);
      await press(name);
      expect(alert.last().title).toBe('Sicherheits-Backup löschen?');
      await answer('Abbrechen');
    }
    expect(alert.shown()).toHaveLength(2);
    expect(deleteSafetyBackup).not.toHaveBeenCalled();
  });

  it('never advises to delete the app if a list cannot be read again and again', async () => {
    await open([safetyBackupsOf([SAFETY])], {
      noBackupReason: () => 'check-stuck',
      keptBackups: () => Promise.resolve({ status: 'unreadable' }),
    });
    await press(RETRY);
    expect(screen.getByText(LATER)).toBeOnTheScreen();
    expect(screen.queryByText(/deinstallier/i)).toBeNull();
  });

  it('says nothing about sharing if no safety backup could be shared anyway', async () => {
    await open([safetyBackupsOf([{ ...SAFETY, ...CUT_SHORT }])], {
      noBackupReason: () => 'check-stuck',
    });
    expect(screen.getByText(NO_BACKUP)).toBeOnTheScreen();
    expect(screen.queryByText(NO_SHARE)).toBeNull();
  });

  it.each([
    ['safety.zip', SHARE_SAFETY],
    ['one set aside', SHARE_KEPT],
    [
      'that of an unfinished restore',
      'Sicherheits-Backup der unterbrochenen Wiederherstellung teilen',
    ],
  ])('ends a share that waits already with the same message: %s', async (_case, name) => {
    let hang = (): void => undefined;
    const shareSafetyBackupCopy = jest.fn<BackupService['shareSafetyBackupCopy']>();
    const { safetyBackups } = await open([safetyBackupsOf([SAFETY, KEPT])], {
      create: () => Promise.resolve({ status: 'restart-required' }),
      finishedSafetyBackups: () => ['pending', 'safety', { keptAt: SECOND_MS }],
      copySafetyBackup: () =>
        new Promise((_resolve, reject) => {
          hang = () => reject(new CheckStuckError());
        }),
      shareSafetyBackupCopy,
    });
    await press(CREATE);
    const reads = safetyBackups.mock.calls.length;
    await press(name);
    expect(screen.getByText(COPYING)).toBeOnTheScreen();

    hang();
    await settle();

    expect(screen.queryByText(COPYING)).toBeNull();
    expect(screen.queryByText('Sicherheits-Backup nicht geteilt')).toBeNull();
    expectNoSafetyShare();
    expect(shareSafetyBackupCopy).not.toHaveBeenCalled();
    // The backup itself did not change.
    expect(safetyBackups).toHaveBeenCalledTimes(reads);
  });

  it('changes nothing if the user left before', async () => {
    let hang = (): void => undefined;
    await open([safetyBackupsOf([SAFETY])], {
      copySafetyBackup: () =>
        new Promise((_resolve, reject) => {
          hang = () => reject(new CheckStuckError());
        }),
    });
    await press(SHARE_SAFETY);
    await blur();
    hang();
    await settle();

    expect(screen.queryByText(NO_BACKUP)).toBeNull();
    expect(screen.queryByText(COPYING)).toBeNull();
  });
});

describe('the question before a delete', () => {
  it('names date, size, content, what stays and that it is for good; "Abbrechen" deletes nothing', async () => {
    const { deleteSafetyBackup } = await open([safetyBackupsOf([SAFETY, KEPT])], {
      keptBackups: () =>
        Promise.resolve(
          keptBackupsOf([MANUAL], { furtherCopies: [{ takenAt: 1, sizeInBytes: 1 }] }),
        ),
    });

    await press(DELETE_SAFETY);

    expect(alert.last().title).toBe('Sicherheits-Backup löschen?');
    expect(alert.last().buttons.map(({ text, style }) => [text, style])).toEqual([
      ['Abbrechen', 'cancel'],
      [DELETE, 'destructive'],
    ]);
    for (const text of [
      `${SAFETY_NAME}. Größe: 13 MB.`,
      BEFORE_RESTORE,
      ONLY_COPY,
      FOR_GOOD,
      SHARE_FIRST,
      '1 weiteres Sicherheits-Backup bleibt auf diesem Gerät.',
      '1 selbst erstelltes Backup bleibt auf diesem Gerät.',
      '1 weitere Kopie, die Heimro nicht prüfen kann, bleibt auf diesem Gerät.',
      NOT_COUNTED,
      HOLDS_DELETED,
    ]) {
      expect(question()).toContain(text);
    }
    for (const text of [NONE_READABLE, 'nicht geöffnet', UNUSABLE, MAY_BE_WHOLE]) {
      expect(question()).not.toContain(text);
    }
    await answer('Abbrechen');
    await press(DELETE_SAFETY);
    await alert.dismiss();
    await settle();
    expect(deleteSafetyBackup).not.toHaveBeenCalled();
    expect(isDisabled(DELETE_SAFETY)).toBe(false);
  });

  it('says that the date is when it was set aside, and warns if nothing readable stays', async () => {
    await open([safetyBackupsOf([{ ...SAFETY, ...CUT_SHORT }, KEPT])], { isDataOpen: () => false });

    await press(DELETE_KEPT);
    expect(question()).toContain(KEPT_NAME);
    expect(question()).toContain('Die Daten darin können älter sein');
    expect(question()).toContain(NONE_READABLE);
    expect(question()).toContain('Heimro hat die Daten gerade nicht geöffnet');
    await answer('Abbrechen');

    await press(DELETE_SAFETY);
    expect(question()).toContain(UNUSABLE);
    expect(question()).toContain(ONLY_COPY);
    expect(question()).not.toContain(SHARE_FIRST);
    expect(question()).not.toContain('beiseitegelegt hat');
  });

  it('says that the data is not open once only a restart helps, also with a connection (#702)', async () => {
    await open([safetyBackupsOf([SAFETY])], {
      isDataOpen: () => true,
      create: () => Promise.resolve({ status: 'restart-required' }),
    });
    await press(CREATE);

    await press(DELETE_SAFETY);

    expect(question()).toContain('Heimro hat die Daten gerade nicht geöffnet');
  });

  it('says so if nothing stays, and gives no wrong number if something may be hidden', async () => {
    const { unmount } = await open([safetyBackupsOf([SAFETY])]);
    await press(DELETE_SAFETY);
    // The screen can still show copies from before a restore (#735).
    const none = 'Danach stehen in den Listen der Backups auf dieser Seite keine Einträge mehr.';
    expect(question()).toContain(none);
    await unmount();

    await open([safetyBackupsOf([SAFETY])], {
      keptBackups: () => Promise.resolve({ status: 'unreadable' }),
    });
    await press(DELETE_SAFETY);
    expect(question()).toContain('noch mehr, die Heimro gerade nicht zeigen kann');
    expect(question()).not.toContain(none);
  });

  it('cannot be asked before the other list was read', async () => {
    await open([safetyBackupsOf([SAFETY])], { keptBackups: () => new Promise(() => undefined) });
    expect(isDisabled(DELETE_SAFETY)).toBe(true);
    expect(isDisabled(SHARE_SAFETY)).toBe(false);
  });

  // #719: it would count from the old list.
  it.each(['safetyBackups', 'keptBackups'] as const)(
    'cannot be asked while one of the lists is read again: %s',
    async (name) => {
      const device = await open([safetyBackupsOf([SAFETY])]);
      const list = name === 'safetyBackups' ? safetyBackupsOf([SAFETY]) : keptBackupsOf([]);
      const again = deferred<typeof list>();
      (device[name] as jest.Mock<() => Promise<unknown>>).mockReturnValueOnce(again.promise);
      expect(isDisabled(DELETE_SAFETY)).toBe(false);

      await blur();
      await refocus();
      await settle();
      expect(isDisabled(DELETE_SAFETY)).toBe(true);
      await press(DELETE_SAFETY);
      expect(alert.shown()).toEqual([]);

      again.resolve(list);
      await settle();
      expect(isDisabled(DELETE_SAFETY)).toBe(false);
    },
  );
});

describe('the delete', () => {
  it('passes what was shown, reads both lists again and says that it is gone', async () => {
    const { deleteSafetyBackup, safetyBackups, keptBackups } = await open(
      [safetyBackupsOf([SAFETY]), safetyBackupsOf([])],
      {},
      [GONE],
    );

    await confirmDelete(DELETE_SAFETY);

    expect(deleteSafetyBackup.mock.calls).toEqual([
      [
        {
          facts: expect.objectContaining({
            entry: expect.objectContaining({ backup: 'safety', fingerprint: 'safety' }),
          }),
          signal: { aborted: false },
        },
      ],
    ]);
    expect(safetyBackups).toHaveBeenCalledTimes(2);
    expect(keptBackups).toHaveBeenCalledTimes(2);
    // Also if the list is empty now.
    expect(screen.getByText(`${SAFETY_NAME} ist gelöscht.`)).toBeOnTheScreen();
    await press(CREATE);
    expect(screen.queryByText(/ist gelöscht[.]$/)).toBeNull();
  });

  it('says it waits and lets nothing else begin, no second tap either', async () => {
    const outcome = deferred<LiveSafetyBackupDeletion>();
    const deleteSafetyBackup = jest.fn(() => outcome.promise);
    await open([safetyBackupsOf([SAFETY, KEPT])], {
      deleteSafetyBackup,
      keptBackups: () => Promise.resolve(keptBackupsOf([MANUAL])),
    });

    await confirmDelete(DELETE_SAFETY);

    expect(screen.getByText(WAITING)).toBeOnTheScreen();
    for (const { props } of screen.getAllByRole('button')) {
      expect(props.accessibilityState).toEqual({ disabled: true });
    }
    await press(DELETE_KEPT);
    await press(DELETE_MANUAL);
    expect(alert.shown()).toHaveLength(1);
    outcome.resolve(GONE);
    await settle();
    expect(screen.queryByText(WAITING)).toBeNull();
    expect(deleteSafetyBackup).toHaveBeenCalledTimes(1);
  });

  it.each([
    [DELETE_SAFETY, DELETE_MANUAL],
    [DELETE_MANUAL, DELETE_SAFETY],
  ])('is never asked about next to a manual backup: %s, then %s (#702)', async (one, other) => {
    await open([safetyBackupsOf([SAFETY])], {
      keptBackups: () => Promise.resolve(keptBackupsOf([MANUAL])),
    });
    const first = button(one);
    const second = button(other);

    // The second tap comes before the first question is answered.
    await fireEvent.press(first);
    await fireEvent.press(second);
    expect(alert.shown()).toHaveLength(1);
    await answer('Abbrechen');

    // Free again after the answer.
    await press(other);
    expect(alert.shown()).toHaveLength(2);
  });

  it.each([DELETE_SAFETY, DELETE_MANUAL])(
    'counts a question that could not be asked as "Abbrechen", and locks nothing: %s',
    async (name) => {
      const { deleteSafetyBackup } = await open([safetyBackupsOf([SAFETY])], {
        keptBackups: () => Promise.resolve(keptBackupsOf([MANUAL])),
      });
      jest.spyOn(Alert, 'alert').mockImplementationOnce(() => {
        throw new Error('test: no dialog');
      });

      await press(name);

      expect(deleteSafetyBackup).not.toHaveBeenCalled();
      expect(screen.queryByText(NOTHING)).toBeNull();
      for (const again of [DELETE_SAFETY, DELETE_MANUAL]) {
        const before = alert.shown().length;
        await press(again);
        expect(alert.shown()).toHaveLength(before + 1);
        await answer('Abbrechen');
      }
    },
  );

  it('is locked while a manual backup is deleted', async () => {
    await open([safetyBackupsOf([SAFETY])], {
      keptBackups: () => Promise.resolve(keptBackupsOf([MANUAL])),
      deleteBackup: () => new Promise(() => undefined),
    });
    await confirmDelete(DELETE_MANUAL);
    expect(isDisabled(DELETE_SAFETY)).toBe(true);
    expect(isDisabled(SHARE_SAFETY)).toBe(true);
  });

  it('is called off when the user leaves the screen', async () => {
    const deleteSafetyBackup = jest.fn<BackupService['deleteSafetyBackup']>(
      () => new Promise(() => undefined),
    );
    await open([safetyBackupsOf([SAFETY])], { deleteSafetyBackup });
    await confirmDelete(DELETE_SAFETY);
    await blur();
    await refocus();
    await settle();

    expect(deleteSafetyBackup.mock.calls[0]?.[0].signal).toEqual({ aborted: true });
    expect(screen.getByText(NOTHING)).toBeOnTheScreen();
    expect(screen.getByText(/^Diese Seite wurde verlassen, bevor/)).toBeOnTheScreen();
  });

  it.each<[Exclude<LiveSafetyBackupDeletion['status'], 'done' | 'confirm-unreadable'>, RegExp]>([
    ['reload', CHANGED],
    [
      'restart-required',
      /^Vielleicht ist eine Wiederherstellung noch nicht.*Heimro ganz schließen/,
    ],
    ['check-stuck', /reagiert nicht mehr.*Heimro ganz schließen/],
  ])('says why nothing was deleted and reads again: %s', async (status, text) => {
    const { safetyBackups } = await open([safetyBackupsOf([SAFETY])], {}, [{ status }]);

    await confirmDelete(DELETE_SAFETY);

    expect(screen.getByText(NOTHING)).toBeOnTheScreen();
    expect(screen.getByText(text)).toBeOnTheScreen();
    expect(noButton(RETRY)).toBeNull();
    expect(safetyBackups).toHaveBeenCalledTimes(2);
  });
});

describe('a delete that failed', () => {
  // #719: what stays is counted from that list too.
  it('cannot be repeated while the other list is read again', async () => {
    const device = await open([safetyBackupsOf([SAFETY])], {}, [ZIP_LEFT]);
    const again = deferred<ReturnType<typeof keptBackupsOf>>();
    device.keptBackups.mockReturnValueOnce(again.promise);

    await confirmDelete(DELETE_SAFETY);
    expect(screen.getByText(FAILED)).toBeOnTheScreen();
    expect(isDisabled(RETRY)).toBe(true);
    await press(RETRY);
    expect(device.deleteSafetyBackup).toHaveBeenCalledTimes(1);

    again.resolve(keptBackupsOf([]));
    await settle();
    expect(isDisabled(RETRY)).toBe(false);
  });

  it('can be repeated while the very entry is there, and never advises to delete the app', async () => {
    const { deleteSafetyBackup } = await open([safetyBackupsOf([SAFETY])], {}, [
      ZIP_LEFT,
      ZIP_LEFT,
      GONE,
    ]);

    await confirmDelete(DELETE_SAFETY);
    expect(screen.getByText(FAILED)).toBeOnTheScreen();
    expect(screen.queryByText(LATER)).toBeNull();
    await press(RETRY);
    expect(screen.getByText(LATER)).toBeOnTheScreen();
    expect(screen.queryByText(/deinstallier/i)).toBeNull();
    await press(RETRY);

    expect(alert.shown()).toHaveLength(1);
    expect(deleteSafetyBackup).toHaveBeenCalledTimes(3);
    expect(screen.getByText(/ist gelöscht[.]$/)).toBeOnTheScreen();
  });

  it('counts as failed if the delete threw', async () => {
    await open([safetyBackupsOf([SAFETY])], {
      deleteSafetyBackup: () => Promise.reject(new Error('test: /secret')),
    });
    await confirmDelete(DELETE_SAFETY);
    expect(screen.getByText(FAILED)).toBeOnTheScreen();
    expect(screen.queryByText(/secret/)).toBeNull();
  });

  it.each<[string, SafetyBackupList, boolean]>([
    ['it is gone', safetyBackupsOf([KEPT]), true],
    ['another one has its name', safetyBackupsOf([{ ...SAFETY, fingerprint: 'other' }]), false],
    ['another size is shown', safetyBackupsOf([{ ...SAFETY, sizeInBytes: 1 }]), false],
  ])('is not offered again if %s', async (_case, after, saysGone) => {
    await open([safetyBackupsOf([SAFETY]), after], {}, [ZIP_LEFT]);

    await confirmDelete(DELETE_SAFETY);

    expect(screen.getByText(FAILED)).toBeOnTheScreen();
    expect(noButton(RETRY)).toBeNull();
    expect(screen.queryAllByText(NOT_LISTED)).toHaveLength(saysGone ? 1 : 0);
  });

  it('does not claim that it is gone if the list cannot be read', async () => {
    await open([safetyBackupsOf([SAFETY]), { status: 'unreadable' }], {}, [ZIP_LEFT]);

    await confirmDelete(DELETE_SAFETY);

    expect(screen.queryByText(NOT_LISTED)).toBeNull();
    // Only that of the list, which reads it again.
    expect(screen.getAllByRole('button', { name: RETRY })).toHaveLength(1);
  });
});

describe('one that cannot be read', () => {
  const LIST = safetyBackupsOf([{ ...SAFETY, ...NOT_READABLE }]);

  it('goes only after a question of its own, which says that it may be intact', async () => {
    const { deleteSafetyBackup } = await open([LIST], {}, [CONFIRM, GONE]);

    await press(DELETE_SAFETY);
    expect(question()).toContain('weiß deshalb nicht sicher, welches es ist');
    expect(question()).not.toMatch(/beschädigt|nicht mehr verwenden/);
    await answer(DELETE);

    expect(deleteSafetyBackup).toHaveBeenCalledTimes(1);
    expect(deleteSafetyBackup.mock.calls[0]?.[0]).not.toHaveProperty('confirmedUnreadable');
    expect(alert.shown()).toHaveLength(2);
    expect(alert.last().title).toBe('Nicht lesbares Sicherheits-Backup löschen?');
    expect(question()).toContain('weiß deshalb nicht, welches Sicherheits-Backup es ist');
    expect(question()).toContain('trotzdem vollständig und die einzige Kopie');
    expect(question()).toContain('„Erneut versuchen“');
    expect(question()).toContain('Heimro ganz schließen');
    expect(question()).toContain(FOR_GOOD);
    expect(question()).not.toMatch(/beschädigt/);
    await answer(ANYWAY);

    expect(deleteSafetyBackup.mock.calls[1]?.[0]).toMatchObject({
      confirmedUnreadable: CONFIRM.zip,
    });
    expect(screen.getByText(/ist gelöscht[.]$/)).toBeOnTheScreen();
  });

  it.each(['button', 'dismiss'])('stays if the second question is declined: %s', async (how) => {
    const { deleteSafetyBackup, safetyBackups } = await open([LIST], {}, [CONFIRM]);
    await confirmDelete(DELETE_SAFETY);
    if (how === 'button') await alert.press('Abbrechen');
    else await alert.dismiss();
    await settle();

    expect(deleteSafetyBackup).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(NOTHING)).toBeNull();
    expect(screen.queryByText(WAITING)).toBeNull();
    expect(safetyBackups).toHaveBeenCalledTimes(2);
    expect(isDisabled(DELETE_SAFETY)).toBe(false);
  });

  it('stays if the second question could not be asked (#702)', async () => {
    const { deleteSafetyBackup } = await open([LIST], {}, [CONFIRM]);
    await press(DELETE_SAFETY);
    jest.spyOn(Alert, 'alert').mockImplementationOnce(() => {
      throw new Error('test: no dialog');
    });
    await answer(DELETE);

    expect(deleteSafetyBackup).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(FAILED)).toBeNull();
    expect(isDisabled(DELETE_SAFETY)).toBe(false);
  });

  it('stays if the user left before or during the second question', async () => {
    const first = deferred<LiveSafetyBackupDeletion>();
    const deleteSafetyBackup = jest
      .fn<BackupService['deleteSafetyBackup']>()
      .mockReturnValueOnce(first.promise)
      .mockResolvedValue(CONFIRM);
    await open([LIST], { deleteSafetyBackup });
    await confirmDelete(DELETE_SAFETY);
    await blur();
    first.resolve(CONFIRM);
    await settle();
    expect(alert.shown()).toHaveLength(1);

    await refocus();
    await settle();
    await confirmDelete(DELETE_SAFETY);
    expect(alert.shown()).toHaveLength(3);
    await blur();
    await answer(ANYWAY);

    expect(deleteSafetyBackup).toHaveBeenCalledTimes(2);
  });

  it('is asked again when a failed delete is repeated', async () => {
    const { deleteSafetyBackup } = await open([LIST], {}, [CONFIRM, ZIP_LEFT, CONFIRM, CONFIRM]);
    await confirmDelete(DELETE_SAFETY);
    await answer(ANYWAY);
    await press(RETRY);
    expect(alert.shown()).toHaveLength(3);
    expect(deleteSafetyBackup.mock.calls[2]?.[0]).not.toHaveProperty('confirmedUnreadable');
    await answer(ANYWAY);

    // Never a third question in one go: then nothing was deleted.
    expect(alert.shown()).toHaveLength(3);
    expect(screen.getByText(CHANGED)).toBeOnTheScreen();
  });
});

describe('over the files on the device', () => {
  const SAFETY_FOLDER = `${FAKE_DOCUMENT_DIRECTORY}/backups/safety`;
  const SAFETY_ZIP = `${SAFETY_FOLDER}/safety.zip`;
  const KEPT_ZIP = `${SAFETY_FOLDER}/kept-${SECOND_MS}.zip`;
  const PENDING_ZIP = `${SAFETY_FOLDER}/pending.zip`;
  const DAMAGED: CreateBackupOutcome = {
    status: 'failed',
    failure: { code: 'archive-failed', step: 'B8', reason: 'error' },
  };

  function device(): FakeLeftoverFiles {
    const files = createFakeLeftoverFiles();
    files.addFile(SAFETY_ZIP, storedZip({ createdAt: FIRST_MS }));
    files.addFile(KEPT_ZIP, storedZip());
    files.addFile(PENDING_ZIP, storedZip({ createdAt: SECOND_MS }));
    return files;
  }

  /** Opens the screen with the real list and the real delete over `files`. */
  async function openOver(files: FakeLeftoverFiles, overrides: Partial<BackupService> = {}) {
    const refuse = (): never => {
      throw new Error('test: not used here');
    };
    const fileTree: FileTree = {
      lstat: (path) => {
        const bytes = files.bytesOf(path);
        return bytes === undefined ? null : { type: 'file', size: bytes.length, mtimeMs: 9 };
      },
      realpath: (path) => path,
      list: refuse,
      unlink: refuse,
      removeEmptyDirectory: refuse,
    };
    jest.mocked(loadStoredFileStat).mockReturnValue(fileTree);
    jest.mocked(createExpoLeftoverFiles).mockReturnValue(files);
    jest.mocked(isLiveDataOpen).mockReturnValue(true);
    jest.mocked(keptLiveManualBackups).mockResolvedValue(keptBackupsOf([]));
    const { openForReading } = fakeMarkerFiles(files);
    jest.mocked(liveSafetyBackups).mockImplementation(() =>
      readSafetyBackups({
        files: { ...files, openForReading },
        createSha256: createNobleSha256,
        now: () => SECOND_MS + 1,
        report: () => undefined,
      }),
    );
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    holdDatabase(failedStart('unexpected'));
    await open([], {
      safetyBackups: liveSafetyBackups,
      deleteSafetyBackup: deleteLiveSafetyBackup,
      keptBackups: keptLiveManualBackups,
      isDataOpen: isLiveDataOpen,
      finishedSafetyBackups: () => ['pending', 'safety', { keptAt: SECOND_MS }],
      ...overrides,
    });
  }

  it('deletes only the chosen one', async () => {
    const files = device();
    await openOver(files);

    await confirmDelete(DELETE_KEPT);

    expect(files.bytesOf(KEPT_ZIP)).toBeUndefined();
    expect(files.bytesOf(SAFETY_ZIP)).toBeDefined();
    expect(files.bytesOf(PENDING_ZIP)).toBeDefined();
    expect(noButton(DELETE_KEPT)).toBeNull();
    expect(button(DELETE_SAFETY)).toBeOnTheScreen();
  });

  it('never offers to delete that of an unfinished restore, and each ZIP only once', async () => {
    await openOver(device(), { create: () => Promise.resolve(DAMAGED) });
    expect(screen.queryByText(/unterbrochenen/)).toBeNull();
    await press(CREATE);

    const shares = screen.getAllByRole('button', { name: /^Sicherheits-Backup.*teilen$/ });
    expect(shares).toHaveLength(3);
    expect(
      button('Sicherheits-Backup der unterbrochenen Wiederherstellung teilen'),
    ).toBeOnTheScreen();
    expect(screen.getAllByRole('button', { name: /^Sicherheits-Backup.*löschen$/ })).toHaveLength(
      2,
    );
    expect(screen.getAllByText(/^Vor dem Wiederherstellen legt Heimro/)).toHaveLength(1);
  });

  it('deletes nothing if a restore replaced safety.zip while the delete waited', async () => {
    const files = device();
    await openOver(files);
    const earlier = deferred<void>();
    void appDataLock().runExclusive(() => earlier.promise, { blocksWrites: false });
    await confirmDelete(DELETE_SAFETY);
    expect(screen.getByText(WAITING)).toBeOnTheScreen();

    const replaced = storedZip({ createdAt: SECOND_MS });
    files.addFile(SAFETY_ZIP, replaced);
    earlier.resolve();
    await settle();

    expect(screen.getByText(CHANGED)).toBeOnTheScreen();
    expect(files.bytesOf(SAFETY_ZIP)).toEqual(replaced);
    // The list has the date of the new one.
    expect(button(`Sicherheits-Backup vom ${SECOND_MOMENT} löschen`)).toBeOnTheScreen();
  });

  it('deletes one that is cut short, and an unreadable one only after its own question', async () => {
    const files = device();
    files.addFile(KEPT_ZIP, cutShortZip());
    files.failOn('readEnd', SAFETY_ZIP);
    await openOver(files);
    await confirmDelete(DELETE_KEPT);
    expect(files.bytesOf(KEPT_ZIP)).toBeUndefined();

    await confirmDelete('Sicherheits-Backup, Datum unbekannt löschen');
    expect(files.bytesOf(SAFETY_ZIP)).toBeDefined();
    await answer(ANYWAY);

    expect(files.bytesOf(SAFETY_ZIP)).toBeUndefined();
    expect(files.bytesOf(PENDING_ZIP)).toBeDefined();
  });

  it('deletes nothing if it can be read again behind the second question', async () => {
    const files = device();
    files.failOn('readEnd', SAFETY_ZIP);
    await openOver(files);
    await confirmDelete('Sicherheits-Backup, Datum unbekannt löschen');
    files.recover('readEnd', SAFETY_ZIP);
    await answer(ANYWAY);

    expect(screen.getByText(CHANGED)).toBeOnTheScreen();
    expect(files.bytesOf(SAFETY_ZIP)).toBeDefined();
    expect(button(SHARE_SAFETY)).toBeOnTheScreen();
  });
});
