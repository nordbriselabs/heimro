// Sharing the copies from before a restore on the backup screen (#736, ADR-0061 §3), with a fake service: that
// the button never asks with the text for the general support data, what is told where, and that a file is only
// shared again while it holds what the list shows. The whole way over real files is in
// `__tests__/app/restore-without-data.test.tsx`. Synthetic data only.
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

import { BackupScreen } from '../../../features/backup/backup-screen';
import type { BackupService } from '../../../features/backup/use-backup';
import type { CopiesBeforeRestore } from '../../../services/backup/copies-before-restore';
import type { CreateBackupOutcome } from '../../../services/backup/manual-backup';
import { CheckStuckError } from '../../../services/backup/stuck-check';
import {
  SupportDataError,
  type SupportDataFailure,
  type SupportDataState,
  type WrittenSupportData,
} from '../../../services/backup/support-data';
import type { MissingSupportData } from '../../../services/backup/support-data-gaps';
import { spyOnAlert, type AlertSpy } from '../../../test-support/alert-spy';
import { copiesBeforeRestoreOf } from '../../../test-support/copies-before-restore';
import { dataFoldersOf } from '../../../test-support/data-folders';
import { blur, refocus } from '../../../test-support/fake-focus';
import { keptBackupsOf } from '../../../test-support/kept-backups';
import { NO_RESTORE } from '../../../test-support/no-restore-service';
import { safetyBackupsOf } from '../../../test-support/safety-backups';

jest.mock('expo-router', () => ({
  router: { push: jest.fn() },
  useFocusEffect: jest.requireActual<typeof import('../../../test-support/fake-focus')>(
    '../../../test-support/fake-focus',
  ).fakeUseFocusEffect,
}));

const FIRST_MS = new Date(2026, 11, 1, 9, 5).getTime();
const SECOND_MS = new Date(2026, 11, 2, 9, 5).getTime();

const SHARE_ONE = 'Kopie für den Support teilen, aus der Zeit vor einer Wiederherstellung';
const SHARE_BOTH = 'Alle 2 Kopien für den Support teilen, aus der Zeit vor einer Wiederherstellung';
const DELETE_ONE = 'Kopie löschen, aus der Zeit vor einer Wiederherstellung';
const DELETE_BOTH = 'Alle 2 Kopien löschen, aus der Zeit vor einer Wiederherstellung';
const DELETE_FOLDER = /^Ältere oder andere Daten, beiseitegelegt am .* löschen$/;
const SHARE_DATA = 'Daten für den Support teilen';
const CREATE = 'Backup erstellen';
const YES = 'Teilen';
const CANCEL = 'Abbrechen';
const DATA_QUESTION = 'Daten für den Support teilen?';
const COPIES_QUESTION = 'Kopien für den Support teilen?';
const FAILED_TITLE = 'Daten für den Support nicht geteilt';
const INCOMPLETE = 'Datei für den Support ist unvollständig';
const WRITING_COPIES = /^Die Datei mit den Kopien wird erstellt/;
const WRITING_DATA = /^Die Datei für den Support wird erstellt/;
const LEAVE_LATER = /die Seite erst verlassen, wenn die Datei am Ziel angekommen ist/;
const SECTION = 'Kopien aus der Zeit vor einer Wiederherstellung';

const NONE = copiesBeforeRestoreOf([]);
const ONE = copiesBeforeRestoreOf([FIRST_MS]);
const BOTH = copiesBeforeRestoreOf([SECOND_MS, FIRST_MS]);

/** A failed backup with ways out, so the general support data is offered as well. */
const DAMAGED: CreateBackupOutcome = {
  status: 'failed',
  failure: {
    code: 'snapshot-damaged',
    check: 'integrity',
    table: null,
    column: null,
    count: null,
  },
};

const fileFor = (
  state: SupportDataState,
  missing: Partial<MissingSupportData> = {},
): WrittenSupportData => ({
  path: `/cache/support/${state}.zip`,
  size: 1,
  missing: { databaseFiles: 0, walFiles: 0, storedFiles: 0, folders: 0, ...missing },
});

const WRITE_COPIES = 'write copies-before-restore';
const SHARE_COPIES = 'share /cache/support/copies-before-restore.zip';
const WRITE_DATA = 'write snapshot-damaged';
const SHARE_DATA_FILE = 'share /cache/support/snapshot-damaged.zip';

const button = (name: string | RegExp) => screen.getByRole('button', { name });
const noButton = (name: string | RegExp) => screen.queryByRole('button', { name });
const isDisabled = (name: string | RegExp): unknown =>
  button(name).props.accessibilityState.disabled;

/** Where `text` stands on the screen, from the top. */
const placeOf = (text: string): number => JSON.stringify(screen.toJSON()).indexOf(text);

async function settle(): Promise<void> {
  await act(async () => {
    for (let round = 0; round < 6; round += 1) {
      await new Promise<void>((resolve) => setTimeout(() => resolve(), 0));
    }
  });
}

async function press(name: string | RegExp): Promise<void> {
  await fireEvent.press(button(name));
  await settle();
}

let alert: AlertSpy;

async function answer(label: string): Promise<void> {
  await alert.press(label);
  await settle();
}

async function shareNow(name: string): Promise<void> {
  await press(name);
  await answer(YES);
}

/** A promise the test settles. */
function deferred<T>(): { readonly promise: Promise<T>; resolve(value: T): void } {
  let settleWith: (value: T) => void = () => undefined;
  const promise = new Promise<T>((resolve) => {
    settleWith = resolve;
  });
  return { promise, resolve: (value) => settleWith(value) };
}

/** Opens the screen; the reads of the list give `results` in turn, then the last one again. */
async function open(
  results: readonly CopiesBeforeRestore[],
  overrides: Partial<BackupService> = {},
): Promise<readonly string[]> {
  alert = spyOnAlert();
  const calls: string[] = [];
  const copiesBeforeRestore = jest.fn<BackupService['copiesBeforeRestore']>();
  for (const result of results.slice(0, -1)) copiesBeforeRestore.mockResolvedValueOnce(result);
  copiesBeforeRestore.mockResolvedValue(results.at(-1) ?? NONE);
  const service: BackupService = {
    noBackupReason: () => null,
    create: () => Promise.resolve(DAMAGED),
    share: () => Promise.resolve(),
    keptBackups: () => Promise.resolve(keptBackupsOf([])),
    isDataOpen: () => true,
    deleteBackup: () => Promise.reject(new Error('test: no delete of a manual backup expected')),
    safetyBackups: () => Promise.resolve(safetyBackupsOf([])),
    deleteSafetyBackup: () => Promise.reject(new Error('test: no safety backup expected')),
    dataFoldersAside: () => Promise.resolve(dataFoldersOf([])),
    deleteDataFolderAside: () => Promise.reject(new Error('test: no data folder expected')),
    finishedSafetyBackups: () => [],
    copySafetyBackup: () => Promise.reject(new Error('test: no copy expected')),
    shareSafetyBackupCopy: () => Promise.resolve(),
    discardSafetyBackupCopy: () => Promise.resolve(),
    ...NO_RESTORE,
    copiesBeforeRestore,
    repairProblem: () => null,
    contactSupport: () => Promise.resolve(),
    openStorageSettings: () => Promise.resolve(true),
    discardSupportData: () => {
      calls.push('discard');
      return Promise.resolve(true);
    },
    ...overrides,
    writeSupportData: (state) => {
      calls.push(`write ${state}`);
      return overrides.writeSupportData?.(state) ?? Promise.resolve(fileFor(state));
    },
    shareSupportData: (zipPath, signal) => {
      calls.push(`share ${zipPath}`);
      return overrides.shareSupportData?.(zipPath, signal) ?? Promise.resolve();
    },
  };
  await render(<BackupScreen service={service} />);
  await settle();
  return calls;
}

const notWritten = (detail: SupportDataFailure) => () =>
  Promise.reject(new SupportDataError(detail));

afterEach(() => {
  jest.restoreAllMocks();
});

describe('the button', () => {
  it('is there only with a copy in the list', async () => {
    await open([NONE]);
    expect(noButton(/für den Support teilen/)).toBeNull();
  });

  it('names how many copies it shares', async () => {
    await open([BOTH]);
    expect(button(SHARE_BOTH)).toBeEnabled();
    expect(screen.getByText('Alle 2 Kopien für den Support teilen')).toBeOnTheScreen();
  });

  it('asks with the text of ADR-0061 §3 and never with that for all data', async () => {
    const calls = await open([ONE]);

    await press(SHARE_ONE);

    const { title, message, buttons } = alert.last();
    expect(title).toBe(COPIES_QUESTION);
    for (const fact of [
      'kein Backup',
      'Heimro kann sie nicht wiederherstellen',
      'für den Support gedacht',
      'nicht verschlüsselt',
      'Jeder, der die Datei bekommt, kann alles darin lesen',
      'Einträge enthalten, die inzwischen endgültig gelöscht sind',
      'Kontaktdaten anderer Personen',
      'ohne Fotos und Dokumente',
      'sobald diese Seite verlassen wird',
      'Die Kopien selbst bleiben auf diesem Gerät',
    ]) {
      expect(message).toContain(fact);
    }
    expect(message).not.toMatch(/alles aus Heimro|alle Fotos/);
    expect(buttons.map(({ text }) => text)).toEqual([CANCEL, YES]);
    expect(calls).toEqual([]);

    await answer(CANCEL);
    expect(calls).toEqual([]);
    await shareNow(SHARE_ONE);
    expect(calls).toEqual([WRITE_COPIES, SHARE_COPIES]);
    expect(screen.getByText(LEAVE_LATER)).toBeOnTheScreen();
  });

  it('asks with its own text next to the general one, and each writes its own file', async () => {
    const calls = await open([ONE]);
    await press(CREATE);

    await shareNow(SHARE_DATA);
    expect(alert.last().title).toBe(DATA_QUESTION);
    expect(alert.last().message).toContain('alles aus Heimro');
    await shareNow(SHARE_ONE);
    expect(alert.last().title).toBe(COPIES_QUESTION);

    expect(calls).toEqual([WRITE_DATA, SHARE_DATA_FILE, WRITE_COPIES, SHARE_COPIES]);
  });

  it('is off while the list is read again', async () => {
    const again = deferred<CopiesBeforeRestore>();
    const copiesBeforeRestore = jest
      .fn<BackupService['copiesBeforeRestore']>()
      .mockResolvedValueOnce(ONE)
      .mockReturnValueOnce(again.promise);
    await open([], { copiesBeforeRestore });
    await blur();
    await refocus();
    await settle();
    expect(isDisabled(SHARE_ONE)).toBe(true);

    again.resolve(ONE);
    await settle();
    expect(isDisabled(SHARE_ONE)).toBe(false);
  });

  it('is off while the copies are deleted, and they cannot be deleted while it shares', async () => {
    const dialog = deferred<void>();
    await open([ONE], {
      shareSupportData: () => dialog.promise,
      deleteCopiesBeforeRestore: () => new Promise(() => undefined),
    });
    await shareNow(SHARE_ONE);
    expect([SHARE_ONE, DELETE_ONE, CREATE].map(isDisabled)).toEqual([true, true, true]);
    dialog.resolve();
    await settle();

    await press(DELETE_ONE);
    await answer('Löschen');

    expect(isDisabled(SHARE_ONE)).toBe(true);
  });

  it('is missing while an operation hangs, which the file would wait for', async () => {
    await open([ONE], { noBackupReason: () => 'check-stuck' });
    expect(screen.getByText(SECTION)).toBeOnTheScreen();
    expect(noButton(SHARE_ONE)).toBeNull();
  });

  it('goes away if an operation hangs while the file waits', async () => {
    await open([ONE], { writeSupportData: () => Promise.reject(new CheckStuckError()) });
    await shareNow(SHARE_ONE);
    expect(screen.getByText(/reagiert nicht mehr.*ganz schließen/)).toBeOnTheScreen();
    expect(screen.queryByText(FAILED_TITLE)).toBeNull();
    expect(noButton(SHARE_ONE)).toBeNull();
  });
});

describe('what is told', () => {
  it('stands in the section of the copies, also next to the general support data', async () => {
    const written = deferred<WrittenSupportData>();
    await open([ONE], { writeSupportData: () => written.promise });
    await press(CREATE);

    await shareNow(SHARE_ONE);

    expect(screen.getByText(WRITING_COPIES)).toBeOnTheScreen();
    expect(screen.queryByText(WRITING_DATA)).toBeNull();
    written.resolve(fileFor('copies-before-restore', { databaseFiles: 1 }));
    await settle();
    expect(screen.queryByText(WRITING_COPIES)).toBeNull();
    for (const text of [INCOMPLETE, 'die Seite erst verlassen']) {
      expect(placeOf(text)).toBeGreaterThan(placeOf(SECTION));
    }
    expect(screen.getAllByText(LEAVE_LATER)).toHaveLength(1);
  });

  it('stands at the general button for the general support data', async () => {
    await open([ONE], {
      writeSupportData: notWritten({ code: 'support-data-failed', reason: 'error' }),
    });
    await press(CREATE);

    await shareNow(SHARE_DATA);

    expect(screen.getAllByText(FAILED_TITLE)).toHaveLength(1);
    expect(placeOf(FAILED_TITLE)).toBeLessThan(placeOf(SECTION));
    await shareNow(SHARE_ONE);
    expect(screen.getAllByText(FAILED_TITLE)).toHaveLength(1);
    expect(placeOf(FAILED_TITLE)).toBeGreaterThan(placeOf(SECTION));
  });

  it('names the copies that are missing in the file', async () => {
    await open([ONE], {
      writeSupportData: (state) => Promise.resolve(fileFor(state, { databaseFiles: 1 })),
    });
    await shareNow(SHARE_ONE);
    expect(screen.getByText(INCOMPLETE)).toBeOnTheScreen();
    expect(screen.getByText(/^Mindestens eine Kopie ließ sich nicht/)).toBeOnTheScreen();
    expect(screen.queryByText(/Datenbankdatei/)).toBeNull();
  });

  it('says how much storage is missing, with the way to the settings', async () => {
    const openStorageSettings = jest.fn(() => Promise.resolve(true));
    await open([ONE], {
      openStorageSettings,
      writeSupportData: notWritten({
        code: 'insufficient-storage',
        bytesNeeded: 5_000_001,
        bytesAvailable: 1,
      }),
    });
    await shareNow(SHARE_ONE);
    expect(screen.getByText(/mindestens 6 MB frei/)).toBeOnTheScreen();
    await press('Speicher verwalten');
    expect(openStorageSettings).toHaveBeenCalledTimes(1);
  });

  it.each<[string, Partial<BackupService>, RegExp]>([
    [
      'nothing found',
      { writeSupportData: notWritten({ code: 'support-data-failed', reason: 'nothing-found' }) },
      /^Heimro hat gerade keine Kopie gefunden.*neu öffnen/,
    ],
    [
      'an error',
      { writeSupportData: notWritten({ code: 'support-data-failed', reason: 'error' }) },
      /ein unerwarteter Fehler/,
    ],
    [
      'no share dialog',
      { shareSupportData: () => Promise.reject(new Error('test: /secret')) },
      /das Teilen nicht öffnen oder die Datei nicht lesen/,
    ],
  ])('explains %s and can be tried again', async (_case, service, text) => {
    await open([ONE], service);
    await shareNow(SHARE_ONE);
    expect(screen.getByText(FAILED_TITLE)).toBeOnTheScreen();
    expect(screen.getByText(text)).toBeOnTheScreen();
    expect(screen.queryByText(/secret/)).toBeNull();
    expect(isDisabled(SHARE_ONE)).toBe(false);
  });

  it('stays until the user leaves, also once the copies are deleted', async () => {
    const calls = await open([ONE, NONE], {
      deleteCopiesBeforeRestore: () => Promise.resolve({ status: 'done', remains: 'nothing' }),
    });
    await shareNow(SHARE_ONE);
    await press(DELETE_ONE);
    await answer('Löschen');
    await press(CREATE);

    expect(noButton(SHARE_ONE)).toBeNull();
    expect(screen.getByText(SECTION)).toBeOnTheScreen();
    expect(screen.getByText(LEAVE_LATER)).toBeOnTheScreen();
    expect(calls).not.toContain('discard');
    await blur();
    expect(calls.at(-1)).toBe('discard');
    expect(screen.queryByText(LEAVE_LATER)).toBeNull();
    expect(screen.queryByText(SECTION)).toBeNull();
  });
});

describe('the file once the copies are deleted (#748)', () => {
  const STILL_HOLDS =
    /^Die Datei für den Support liegt vielleicht noch auf diesem Gerät und enthält dann weiterhin/;
  const NOT_DELETED =
    /^Die Datei für den Support liegt vielleicht noch auf diesem Gerät. Sie ist nicht verschlüsselt/;
  /** A part of `NOT_DELETED` that no other text has. */
  const NOT_DELETED_PART = 'auf diesem Gerät. Sie ist nicht verschlüsselt';
  const DELETED = 'Die Kopie aus der Nachfrage ist gelöscht.';
  const notShared = () => Promise.reject(new Error('test: no dialog'));
  const deletingAll: Partial<BackupService> = {
    deleteCopiesBeforeRestore: () => Promise.resolve({ status: 'done', remains: 'nothing' }),
  };
  const deletingSome: Partial<BackupService> = {
    deleteCopiesBeforeRestore: () => Promise.resolve({ status: 'done', remains: 'copies' }),
  };

  async function deleteNow(name: string): Promise<void> {
    await press(name);
    await answer('Löschen');
  }

  it('is named with the result, until the user leaves', async () => {
    await open([ONE, NONE], deletingAll);
    await shareNow(SHARE_ONE);
    expect(screen.queryByText(STILL_HOLDS)).toBeNull();

    await deleteNow(DELETE_ONE);

    expect(screen.getByText(DELETED)).toBeOnTheScreen();
    expect(screen.getByText(STILL_HOLDS)).toBeOnTheScreen();
    await blur();
    expect(screen.queryByText(STILL_HOLDS)).toBeNull();
  });

  it('is named if the delete left some of them', async () => {
    await open([BOTH, ONE], deletingSome);
    await shareNow(SHARE_BOTH);
    await deleteNow(DELETE_BOTH);
    expect(screen.getByText(STILL_HOLDS)).toBeOnTheScreen();
  });

  it('is named if it could neither be shared nor deleted', async () => {
    await open([ONE, NONE], {
      ...deletingAll,
      shareSupportData: notShared,
      discardSupportData: () => Promise.resolve(false),
    });
    await shareNow(SHARE_ONE);
    await deleteNow(DELETE_ONE);
    expect(screen.getByText(STILL_HOLDS)).toBeOnTheScreen();
  });

  /** Writes one file, then every further write fails with `error`. */
  const thenFailing = (error: Error) =>
    jest
      .fn<BackupService['writeSupportData']>()
      .mockImplementationOnce((state) => Promise.resolve(fileFor(state)))
      .mockRejectedValue(error);
  const WRITE_ERROR = new SupportDataError({ code: 'support-data-failed', reason: 'error' });

  it.each<[string, Error, boolean, number]>([
    ['is named if the next write fails and it cannot be deleted', WRITE_ERROR, false, 1],
    ['is not named if the next write fails and it is deleted', WRITE_ERROR, true, 0],
    ['is named if an operation hangs at the next write', new CheckStuckError(), false, 1],
  ])('%s', async (_case, error, isDeletedThen, count) => {
    await open([ONE, NONE], {
      ...deletingAll,
      writeSupportData: thenFailing(error),
      shareSupportData: notShared,
      discardSupportData: jest
        .fn<() => Promise<boolean>>()
        .mockResolvedValueOnce(false)
        .mockResolvedValue(isDeletedThen),
    });
    await shareNow(SHARE_ONE);
    await shareNow(SHARE_ONE);
    expect(screen.queryAllByText(NOT_DELETED)).toHaveLength(count);

    await deleteNow(DELETE_ONE);

    expect(screen.queryAllByText(STILL_HOLDS)).toHaveLength(count);
  });

  it('is named in its own section if the write of the general support data fails', async () => {
    // The backup reads the list again, too.
    await open([ONE, ONE, NONE], {
      ...deletingAll,
      writeSupportData: thenFailing(WRITE_ERROR),
      shareSupportData: notShared,
      discardSupportData: () => Promise.resolve(false),
    });
    await press(CREATE);
    await shareNow(SHARE_ONE);

    await shareNow(SHARE_DATA);

    expect(placeOf(FAILED_TITLE)).toBeLessThan(placeOf(SECTION));
    expect(screen.getAllByText(NOT_DELETED)).toHaveLength(1);
    expect(placeOf(NOT_DELETED_PART)).toBeGreaterThan(placeOf(SECTION));
    await deleteNow(DELETE_ONE);
    expect(screen.getByText(STILL_HOLDS)).toBeOnTheScreen();
  });

  // What is left can be the general file or a part of the one with the copies (#767).
  it('is named with the copies if their write fails after one of the general support data', async () => {
    await open([ONE, ONE, NONE], {
      ...deletingAll,
      writeSupportData: jest
        .fn<BackupService['writeSupportData']>()
        .mockImplementationOnce((state) => Promise.resolve(fileFor(state, { databaseFiles: 1 })))
        .mockRejectedValue(WRITE_ERROR),
      discardSupportData: () => Promise.resolve(false),
    });
    await press(CREATE);
    // Shared, so only the failed write tries to delete it.
    await shareNow(SHARE_DATA);

    await shareNow(SHARE_ONE);

    expect(placeOf(FAILED_TITLE)).toBeGreaterThan(placeOf(SECTION));
    expect(screen.getAllByText(NOT_DELETED)).toHaveLength(1);
    expect(placeOf(NOT_DELETED_PART)).toBeGreaterThan(placeOf(SECTION));
    // What the general file lacked says nothing about the copies.
    expect(screen.queryByText(INCOMPLETE)).toBeNull();
    await deleteNow(DELETE_ONE);
    expect(screen.getByText(STILL_HOLDS)).toBeOnTheScreen();
  });

  it.each([
    ['is named if its first write fails and it cannot be deleted', false, 1],
    ['is not named if its first write fails and nothing is left', true, 0],
  ])('%s (#767)', async (_case, isDeleted, count) => {
    await open([ONE, NONE], {
      ...deletingAll,
      writeSupportData: () => Promise.reject(WRITE_ERROR),
      discardSupportData: () => Promise.resolve(isDeleted),
    });
    await shareNow(SHARE_ONE);
    expect(screen.queryAllByText(NOT_DELETED)).toHaveLength(count);

    await deleteNow(DELETE_ONE);

    expect(screen.getByText(DELETED)).toBeOnTheScreen();
    expect(screen.queryAllByText(STILL_HOLDS)).toHaveLength(count);
  });

  it('is not named with the copies if only the general support data was tried (#767)', async () => {
    await open([ONE, ONE, NONE], {
      ...deletingAll,
      writeSupportData: () => Promise.reject(WRITE_ERROR),
      discardSupportData: () => Promise.resolve(false),
    });
    await press(CREATE);

    await shareNow(SHARE_DATA);

    expect(screen.getAllByText(NOT_DELETED)).toHaveLength(1);
    expect(placeOf(NOT_DELETED_PART)).toBeLessThan(placeOf(SECTION));
    await deleteNow(DELETE_ONE);
    expect(screen.queryByText(STILL_HOLDS)).toBeNull();
  });

  it('keeps the advice to stay if it was shared and an operation hangs at the next write', async () => {
    await open([BOTH, ONE], {
      ...deletingSome,
      writeSupportData: thenFailing(new CheckStuckError()),
    });
    await shareNow(SHARE_BOTH);
    await deleteNow(DELETE_BOTH);

    await shareNow(SHARE_ONE);

    expect(screen.getByText(/reagiert nicht mehr/)).toBeOnTheScreen();
    expect(screen.getByText(LEAVE_LATER)).toBeOnTheScreen();
  });

  it('is not named if it is gone after a failed share', async () => {
    await open([ONE, NONE], { ...deletingAll, shareSupportData: notShared });
    await shareNow(SHARE_ONE);
    await deleteNow(DELETE_ONE);
    expect(screen.getByText(DELETED)).toBeOnTheScreen();
    expect(screen.queryByText(STILL_HOLDS)).toBeNull();
  });

  it('is not named if it holds the general support data', async () => {
    // The backup reads the list again, too.
    await open([ONE, ONE, NONE], deletingAll);
    await press(CREATE);
    await shareNow(SHARE_DATA);
    await deleteNow(DELETE_ONE);
    expect(screen.getByText(DELETED)).toBeOnTheScreen();
    expect(screen.queryByText(STILL_HOLDS)).toBeNull();
  });

  it('is not named if it was written after the delete', async () => {
    await open([BOTH, ONE], deletingSome);
    await deleteNow(DELETE_BOTH);
    expect(screen.getByText(/^Heimro konnte nicht alles löschen/)).toBeOnTheScreen();

    await shareNow(SHARE_ONE);

    expect(screen.getByText(LEAVE_LATER)).toBeOnTheScreen();
    expect(screen.queryByText(STILL_HOLDS)).toBeNull();
  });
});

describe('sharing again', () => {
  it('shares the same file while the list is the same', async () => {
    const calls = await open([ONE]);
    await shareNow(SHARE_ONE);
    await shareNow(SHARE_ONE);
    expect(calls).toEqual([WRITE_COPIES, SHARE_COPIES, SHARE_COPIES]);
  });

  // Otherwise the file would still hold a copy the user has just deleted.
  it('writes a new file once a copy is deleted', async () => {
    const calls = await open([BOTH, ONE], {
      deleteCopiesBeforeRestore: () => Promise.resolve({ status: 'done', remains: 'copies' }),
    });
    await shareNow(SHARE_BOTH);
    await press(DELETE_BOTH);
    await answer('Löschen');
    await shareNow(SHARE_ONE);
    expect(calls).toEqual([WRITE_COPIES, SHARE_COPIES, WRITE_COPIES, SHARE_COPIES]);
  });

  // Otherwise the user could delete a copy that never was in the shared file.
  it('writes a new file once a copy is added that a data folder held back', async () => {
    const calls = await open([ONE, BOTH], {
      dataFoldersAside: () =>
        Promise.resolve(dataFoldersOf([{ deletableName: `data.damaged-${SECOND_MS}` }])),
      deleteDataFolderAside: () => Promise.resolve({ status: 'done', remains: 'nothing' }),
    });
    await shareNow(SHARE_ONE);
    await press(DELETE_FOLDER);
    await answer('Löschen');
    await shareNow(SHARE_BOTH);
    expect(calls).toEqual([WRITE_COPIES, SHARE_COPIES, WRITE_COPIES, SHARE_COPIES]);
  });
});
