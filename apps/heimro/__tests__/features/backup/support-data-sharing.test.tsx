// "Daten für den Support teilen" on the backup screen (#284, ADR-0012 §6, §7, §9), with a fake
// service: the note before it, the order of writing and sharing, the errors, and that the file is
// deleted and never shared once the user left. Synthetic data only.
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

import { BackupScreen } from '../../../features/backup/backup-screen';
import type { BackupService } from '../../../features/backup/use-backup';
import type { CancelSignal } from '../../../services/backup/backup-service';
import type { CreateBackupOutcome } from '../../../services/backup/manual-backup';
import { CheckStuckError } from '../../../services/backup/stuck-check';
import {
  SupportDataError,
  type SupportDataFailure,
  type WrittenSupportData,
} from '../../../services/backup/support-data';
import type { MissingSupportData } from '../../../services/backup/support-data-gaps';
import type { AskDialog, Dialog } from '../../../services/dialog';
import { blur, refocus } from '../../../test-support/fake-focus';
import { copiesBeforeRestoreOf } from '../../../test-support/copies-before-restore';
import { keptBackupsOf } from '../../../test-support/kept-backups';
import { NO_RESTORE } from '../../../test-support/no-restore-service';

jest.mock('expo-router', () => ({
  router: { push: jest.fn() },
  useFocusEffect: jest.requireActual<typeof import('../../../test-support/fake-focus')>(
    '../../../test-support/fake-focus',
  ).fakeUseFocusEffect,
}));

/** What the next frame waits for, or null for the real one. */
const mockFrame: { pending: Promise<void> | null } = { pending: null };

jest.mock('../../../features/backup/next-frame', () => {
  const actual = jest.requireActual<typeof import('../../../features/backup/next-frame')>(
    '../../../features/backup/next-frame',
  );
  return { nextFrame: () => mockFrame.pending ?? actual.nextFrame() };
});

const SHARE = 'Daten für den Support teilen';
const FAILED_TITLE = 'Daten für den Support nicht geteilt';
const FILE = '/cache/support/a/support.zip';
const PREVIOUS_ZIP = '/documents/backups/manual/1000/Heimro-Backup.zip';
const WRITING = /^Die Datei für den Support wird erstellt/;
const LEAVE_LATER = /die Seite erst verlassen, wenn die Datei am Ziel angekommen ist/;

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

/** A written file that lacks `missing`, by default nothing. */
const writtenFile = (missing: Partial<MissingSupportData> = {}): WrittenSupportData => ({
  path: FILE,
  size: 1,
  missing: { databaseFiles: 0, walFiles: 0, storedFiles: 0, folders: 0, ...missing },
});

const button = (name: string | RegExp) => screen.getByRole('button', { name });
const isDisabled = (name: string | RegExp): unknown =>
  button(name).props.accessibilityState.disabled;

/** Runs timers of 0 ms and promises until the flow waits for something else. */
async function settle(): Promise<void> {
  await act(async () => {
    for (let round = 0; round < 3; round += 1) {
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

/** Answers every dialog with `choice`, or its dismiss choice without one, and records it. */
function answering(choice: string | null) {
  const dialogs: Dialog<string>[] = [];
  const ask: AskDialog = (dialog) => {
    dialogs.push(dialog);
    const answer = dialog.buttons.find((candidate) => candidate.choice === choice);
    return Promise.resolve(answer?.choice ?? dialog.dismissChoice);
  };
  return { ask, dialogs };
}

/** The screen after a failed backup; the service records its support data calls in `calls`. */
async function renderFailed(
  overrides: Partial<BackupService> = {},
  ask: AskDialog = answering('share').ask,
) {
  const calls: string[] = [];
  const service: BackupService = {
    noBackupReason: () => null,
    create: () => Promise.resolve(DAMAGED),
    share: () => Promise.resolve(),
    isDataOpen: () => true,
    deleteBackup: () => Promise.reject(new Error('test: no delete expected')),
    keptBackups: () =>
      Promise.resolve(keptBackupsOf([{ takenAt: 1000, shareablePath: PREVIOUS_ZIP }])),
    finishedSafetyBackups: () => [],
    safetyBackups: () => Promise.resolve({ status: 'read', entries: [] }),
    deleteSafetyBackup: () => Promise.reject(new Error('test: no safety backup expected')),
    dataFoldersAside: () => Promise.resolve({ status: 'read', folders: [] }),
    deleteDataFolderAside: () => Promise.reject(new Error('test: no data folder expected')),
    copySafetyBackup: () => Promise.reject(new Error('test: no safety backup expected')),
    shareSafetyBackupCopy: () => Promise.reject(new Error('test: no safety backup expected')),
    discardSafetyBackupCopy: () => Promise.resolve(),
    repairProblem: () => null,
    contactSupport: () => Promise.resolve(),
    openStorageSettings: () => Promise.resolve(true),
    ...NO_RESTORE,
    discardSupportData: () => {
      calls.push('discard');
      return Promise.resolve(true);
    },
    ...overrides,
    writeSupportData: (state) => {
      calls.push(`write ${state}`);
      return overrides.writeSupportData?.(state) ?? Promise.resolve(writtenFile());
    },
    shareSupportData: (zipPath, signal) => {
      calls.push(`share ${zipPath}`);
      return overrides.shareSupportData?.(zipPath, signal) ?? Promise.resolve();
    },
  };
  const { unmount } = await render(<BackupScreen service={service} ask={ask} />);
  await press('Backup erstellen');
  return { calls, unmount };
}

const notWritten = (detail: SupportDataFailure) => () =>
  Promise.reject(new SupportDataError(detail));

afterEach(() => {
  mockFrame.pending = null;
  jest.restoreAllMocks();
});

describe('sharing support data', () => {
  it('says what the file is, writes it for the dead end and shares it', async () => {
    const { ask, dialogs } = answering('share');
    const { calls } = await renderFailed({}, ask);
    expect(calls).toEqual([]);

    await press(SHARE);

    expect(dialogs).toHaveLength(1);
    for (const fact of [
      'kein Backup',
      'nicht wiederherstellen',
      'nicht verschlüsselt',
      'alle Fotos und Dokumente',
      'Reste endgültig gelöschter Einträge',
      'versucht Heimro es bei einem späteren Start noch einmal',
    ]) {
      expect(dialogs[0]?.message).toContain(fact);
    }
    expect(calls).toEqual(['write snapshot-damaged', `share ${FILE}`]);
    expect(screen.getByText(LEAVE_LATER)).toBeOnTheScreen();
  });

  it('writes nothing without a yes', async () => {
    const { calls, unmount } = await renderFailed({}, answering(null).ask);

    await press(SHARE);
    await unmount();

    // Leaving deletes all the same: a file of an earlier visit may still be there.
    expect(calls).toEqual(['discard']);
  });

  it('starts no backup, share or second file while it writes and shares', async () => {
    const written = deferred<WrittenSupportData>();
    const dialog = deferred<void>();
    const { calls } = await renderFailed({
      writeSupportData: () => written.promise,
      shareSupportData: () => dialog.promise,
    });

    await press(SHARE);
    expect(screen.getByText(WRITING)).toBeOnTheScreen();
    const others = [SHARE, 'Erneut versuchen', /^Backup vom .* teilen$/];
    expect(others.map(isDisabled)).toEqual([true, true, true]);

    written.resolve(writtenFile());
    await settle();
    expect(screen.queryByText(WRITING)).toBeNull();
    expect(others.map(isDisabled)).toEqual([true, true, true]);

    dialog.resolve();
    await settle();
    expect(others.map(isDisabled)).toEqual([false, false, false]);
    expect(calls).toEqual(['write snapshot-damaged', `share ${FILE}`]);
  });

  it('asks once for two taps at the same time', async () => {
    const { ask, dialogs } = answering('share');
    const { calls } = await renderFailed({}, ask);
    const shareButton = button(SHARE);

    await act(() => {
      shareButton.props.onClick?.();
      shareButton.props.onClick?.();
    });
    await settle();

    expect(dialogs).toHaveLength(1);
    expect(calls).toHaveLength(2);
  });

  it('shares the same file again, which the first target may still be reading', async () => {
    const { calls } = await renderFailed();

    await press(SHARE);
    await press(SHARE);

    expect(calls).toEqual(['write snapshot-damaged', `share ${FILE}`, `share ${FILE}`]);
  });

  it('explains a failed share and writes a new file for the next try', async () => {
    const share = jest
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error('test: no dialog'))
      .mockResolvedValue(undefined);
    const { calls } = await renderFailed({ shareSupportData: share });

    await press(SHARE);
    expect(screen.getByText(FAILED_TITLE)).toBeOnTheScreen();
    expect(
      screen.getByText(/das Teilen nicht öffnen oder die Datei nicht lesen/),
    ).toBeOnTheScreen();
    await press(SHARE);

    expect(calls).toEqual([
      'write snapshot-damaged',
      `share ${FILE}`,
      'discard',
      'write snapshot-damaged',
      `share ${FILE}`,
    ]);
    expect(screen.queryByText(FAILED_TITLE)).toBeNull();
    expect(screen.getByText(LEAVE_LATER)).toBeOnTheScreen();
  });
});

describe('the file after a failed share (#748)', () => {
  const INCOMPLETE = 'Datei für den Support ist unvollständig';
  const STILL_THERE =
    /^Die Datei für den Support liegt vielleicht noch auf diesem Gerät. Sie ist nicht/;
  const notShared = () => Promise.reject(new Error('test: no dialog'));
  const incomplete = () => Promise.resolve(writtenFile({ folders: 1 }));

  it('is deleted, and nothing is said about it any more', async () => {
    const { calls } = await renderFailed({
      writeSupportData: incomplete,
      shareSupportData: notShared,
    });

    await press(SHARE);

    expect(calls.at(-1)).toBe('discard');
    expect(screen.getByText(FAILED_TITLE)).toBeOnTheScreen();
    for (const text of [INCOMPLETE, STILL_THERE, LEAVE_LATER]) {
      expect(screen.queryByText(text)).toBeNull();
    }
  });

  it('is said to be there if it could not be deleted, also during a new backup', async () => {
    const { calls } = await renderFailed({
      writeSupportData: incomplete,
      shareSupportData: notShared,
      discardSupportData: () => Promise.resolve(false),
    });

    await press(SHARE);

    expect(screen.getByText(STILL_THERE)).toBeOnTheScreen();
    expect(screen.getByText(INCOMPLETE)).toBeOnTheScreen();
    await press('Erneut versuchen');
    expect(screen.queryByText(FAILED_TITLE)).toBeNull();
    expect(screen.getByText(STILL_THERE)).toBeOnTheScreen();
    await press(SHARE);
    expect(calls.filter((call) => call.startsWith('write'))).toHaveLength(2);
    await blur();
    expect(screen.queryByText(STILL_THERE)).toBeNull();
  });

  // The target of the first share may still be reading it.
  it('stays if it was shared before, and the screen still says so', async () => {
    const share = jest
      .fn<() => Promise<void>>()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValue(new Error('test: no dialog'));
    const { calls } = await renderFailed({ shareSupportData: share });

    await press(SHARE);
    await press(SHARE);

    expect(screen.getByText(FAILED_TITLE)).toBeOnTheScreen();
    expect(screen.getByText(LEAVE_LATER)).toBeOnTheScreen();
    expect(calls).not.toContain('discard');
  });

  it.each([true, false])(
    'changes nothing about a newer file if its delete ends late (deleted: %s)',
    async (isDeleted) => {
      const discarded = deferred<boolean>();
      const share = jest
        .fn<() => Promise<void>>()
        .mockRejectedValueOnce(new Error('test: no dialog'))
        .mockResolvedValue(undefined);
      await renderFailed({
        shareSupportData: share,
        discardSupportData: () => discarded.promise,
      });
      await press(SHARE);
      await press(SHARE);
      expect(screen.getByText(LEAVE_LATER)).toBeOnTheScreen();

      discarded.resolve(isDeleted);
      await settle();

      expect(screen.getByText(LEAVE_LATER)).toBeOnTheScreen();
      expect(screen.queryByText(STILL_THERE)).toBeNull();
    },
  );

  /** Writes `first`, then every further write fails with `error`. */
  const thenFailing = (error: Error, first = writtenFile()) =>
    jest
      .fn<() => Promise<WrittenSupportData>>()
      .mockResolvedValueOnce(first)
      .mockRejectedValue(error);
  const WRITE_ERROR = new SupportDataError({ code: 'support-data-failed', reason: 'error' });

  it.each([
    ['stays named while it cannot be deleted', false],
    ['is not named any more once it is deleted', true],
  ])('%s, if the next write fails', async (_case, isDeletedThen) => {
    const discardSupportData = jest
      .fn<() => Promise<boolean>>()
      .mockResolvedValueOnce(false)
      .mockResolvedValue(isDeletedThen);
    await renderFailed({
      writeSupportData: thenFailing(WRITE_ERROR, writtenFile({ folders: 1 })),
      shareSupportData: notShared,
      discardSupportData,
    });
    await press(SHARE);

    await press(SHARE);

    expect(screen.getByText(/ein unerwarteter Fehler/)).toBeOnTheScreen();
    for (const text of [STILL_THERE, INCOMPLETE]) {
      expect(screen.queryAllByText(text)).toHaveLength(isDeletedThen ? 0 : 1);
    }
    expect(discardSupportData).toHaveBeenCalledTimes(2);
  });

  it('stays named while the next one is written', async () => {
    await renderFailed({
      writeSupportData: jest
        .fn<() => Promise<WrittenSupportData>>()
        .mockResolvedValueOnce(writtenFile())
        .mockReturnValue(new Promise(() => undefined)),
      shareSupportData: notShared,
      discardSupportData: () => Promise.resolve(false),
    });
    await press(SHARE);

    await press(SHARE);

    expect(screen.getByText(WRITING)).toBeOnTheScreen();
    expect(screen.getByText(STILL_THERE)).toBeOnTheScreen();
  });

  it.each([
    ['could not be deleted', () => Promise.resolve(false)],
    ['waits for a delete that never runs', () => new Promise<boolean>(() => undefined)],
  ])('stays named if it %s and an operation hangs', async (_case, discardSupportData) => {
    await renderFailed({
      writeSupportData: thenFailing(new CheckStuckError()),
      shareSupportData: notShared,
      discardSupportData,
    });
    await press(SHARE);

    await press(SHARE);

    expect(screen.getByText(/reagiert nicht mehr/)).toBeOnTheScreen();
    expect(screen.getByText(STILL_THERE)).toBeOnTheScreen();
  });

  it('is not deleted once more if the user left before the next write failed', async () => {
    let fail = (): void => undefined;
    const discardSupportData = jest.fn(() => Promise.resolve(false));
    await renderFailed({
      writeSupportData: jest
        .fn<() => Promise<WrittenSupportData>>()
        .mockResolvedValueOnce(writtenFile())
        .mockReturnValue(
          new Promise((_resolve, reject) => {
            fail = () => reject(WRITE_ERROR);
          }),
        ),
      // Fails, so the screen still names the file when the next write begins.
      discardSupportData,
      shareSupportData: notShared,
    });
    await press(SHARE);
    await press(SHARE);
    await blur();
    expect(discardSupportData).toHaveBeenCalledTimes(2);

    fail();
    await settle();

    expect(discardSupportData).toHaveBeenCalledTimes(2);
  });

  describe('if the write fails and no file was named before (#767)', () => {
    const failedWrite = () => Promise.reject(WRITE_ERROR);

    it.each([
      ['is said to be there if it cannot be deleted', false],
      ['is not named if nothing of it is left', true],
    ])('%s', async (_case, isDeleted) => {
      const { calls } = await renderFailed({
        writeSupportData: failedWrite,
        discardSupportData: () => Promise.resolve(isDeleted),
      });

      await press(SHARE);

      expect(calls).toEqual(['write snapshot-damaged']);
      expect(screen.getByText(/ein unerwarteter Fehler/)).toBeOnTheScreen();
      expect(screen.queryAllByText(STILL_THERE)).toHaveLength(isDeleted ? 0 : 1);
      // Nothing is known about what a file nobody finished lacks.
      expect(screen.queryByText(INCOMPLETE)).toBeNull();
    });

    it('is not named any more once a later try deletes it', async () => {
      await renderFailed({
        writeSupportData: failedWrite,
        discardSupportData: jest
          .fn<() => Promise<boolean>>()
          .mockResolvedValueOnce(false)
          .mockResolvedValue(true),
      });
      await press(SHARE);
      expect(screen.getByText(STILL_THERE)).toBeOnTheScreen();

      await press(SHARE);

      expect(screen.queryByText(STILL_THERE)).toBeNull();
    });

    it('is named if an operation hangs before its delete ran, until that delete succeeds', async () => {
      const discarded = deferred<boolean>();
      await renderFailed({
        writeSupportData: jest
          .fn<() => Promise<WrittenSupportData>>()
          .mockRejectedValueOnce(WRITE_ERROR)
          .mockRejectedValue(new CheckStuckError()),
        discardSupportData: () => discarded.promise,
      });
      await press(SHARE);
      expect(screen.queryByText(STILL_THERE)).toBeNull();

      await press(SHARE);

      expect(screen.getByText(/reagiert nicht mehr/)).toBeOnTheScreen();
      expect(screen.getByText(STILL_THERE)).toBeOnTheScreen();
      discarded.resolve(true);
      await settle();
      expect(screen.queryByText(STILL_THERE)).toBeNull();
    });

    it('is not named on the next visit if its delete ends after the user left', async () => {
      const discarded = deferred<boolean>();
      await renderFailed({
        writeSupportData: failedWrite,
        discardSupportData: () => discarded.promise,
      });
      await press(SHARE);
      await blur();
      await refocus();

      discarded.resolve(false);
      await settle();

      expect(screen.queryByText(STILL_THERE)).toBeNull();
    });
  });

  // A second delete could run after the user came back and take away the file of the new visit.
  it('is deleted only once if the user left before the share failed', async () => {
    let fail = (): void => undefined;
    const { calls } = await renderFailed({
      shareSupportData: () =>
        new Promise((_resolve, reject) => {
          fail = () => reject(new Error('test: no dialog'));
        }),
    });
    await press(SHARE);
    await blur();

    fail();
    await settle();

    expect(calls.filter((call) => call === 'discard')).toHaveLength(1);
    expect(screen.queryByText(FAILED_TITLE)).toBeNull();
  });
});

it.each<[string, Partial<BackupService>]>([
  ['share', { shareSupportData: () => Promise.reject(new Error('test: no dialog')) }],
  ['write', { writeSupportData: () => Promise.reject(new Error('test: a bug')) }],
])(
  'forgets a failed %s when a new backup starts, also if that fails too',
  async (_case, service) => {
    await renderFailed(service);
    await press(SHARE);
    expect(screen.getByText(FAILED_TITLE)).toBeOnTheScreen();

    await press('Erneut versuchen');

    expect(button(SHARE)).toBeOnTheScreen();
    expect(screen.queryByText(FAILED_TITLE)).toBeNull();
  },
);

describe('support data that lacks something (ADR-0050)', () => {
  const INCOMPLETE = 'Datei für den Support ist unvollständig';
  const UNKNOWN_NUMBER =
    'Mindestens ein Ordner ließ sich nicht vollständig lesen. Was daraus fehlt, ist nicht bekannt.';
  const DATABASE =
    'Mindestens eine Datenbankdatei ließ sich nicht lesen. In der Datei für den Support können deshalb Einträge oder die letzten Änderungen fehlen.';
  const STORED_FILES = /Fotos? oder Dokumente? .*nicht lesen/;

  it.each<[string, Partial<MissingSupportData>, readonly (string | RegExp)[]]>([
    ['home.db', { databaseFiles: 1 }, [DATABASE]],
    ['home.db-wal', { walFiles: 1 }, [DATABASE]],
    [
      'one stored file',
      { storedFiles: 1 },
      ['1 Foto oder Dokument ließ sich nicht lesen und fehlt in der Datei.'],
    ],
    [
      'database and stored files',
      { databaseFiles: 1, walFiles: 1, storedFiles: 1200 },
      [DATABASE, '1.200 Fotos oder Dokumente ließen sich nicht lesen und fehlen in der Datei.'],
    ],
    ['an unread folder', { folders: 2 }, [UNKNOWN_NUMBER]],
    [
      'stored files and a folder',
      { storedFiles: 2, folders: 1 },
      ['2 Fotos oder Dokumente ließen sich nicht lesen und fehlen in der Datei.', UNKNOWN_NUMBER],
    ],
  ])('says so for %s, and shares it all the same', async (_case, missing, lines) => {
    const { calls } = await renderFailed({
      writeSupportData: () => Promise.resolve(writtenFile(missing)),
    });

    await press(SHARE);

    expect(screen.getByText(INCOMPLETE)).toBeOnTheScreen();
    for (const line of lines) expect(screen.getByText(line)).toBeOnTheScreen();
    // And no line about anything that is not missing.
    const shown = [DATABASE, STORED_FILES, UNKNOWN_NUMBER].flatMap((line) =>
      screen.queryAllByText(line),
    );
    expect(shown).toHaveLength(lines.length);
    expect(screen.getByText(/Die Datei hilft dem Support trotzdem/)).toBeOnTheScreen();
    expect(calls.at(-1)).toBe(`share ${FILE}`);

    await blur();
    expect(screen.queryByText(INCOMPLETE)).toBeNull();
  });

  it('says so before the share dialog closes', async () => {
    const dialog = deferred<void>();
    await renderFailed({
      writeSupportData: () => Promise.resolve(writtenFile({ folders: 1 })),
      shareSupportData: () => dialog.promise,
    });

    await press(SHARE);

    expect(screen.getByText(INCOMPLETE)).toBeOnTheScreen();
    dialog.resolve();
    await settle();
    expect(screen.getByText(INCOMPLETE)).toBeOnTheScreen();
  });

  it('says nothing for a complete file', async () => {
    await renderFailed();

    await press(SHARE);

    expect(screen.queryByText(INCOMPLETE)).toBeNull();
  });
});

describe('support data that could not be written', () => {
  const STORAGE_FULL: SupportDataFailure = {
    code: 'insufficient-storage',
    bytesNeeded: 512_000_001,
    bytesAvailable: 1,
  };

  it('offers the storage settings only, never to delete a backup', async () => {
    const openStorageSettings = jest.fn(() => Promise.resolve(true));
    const { calls } = await renderFailed({
      writeSupportData: notWritten(STORAGE_FULL),
      openStorageSettings,
    });

    await press(SHARE);

    expect(screen.getByText(/mindestens 513 MB frei/)).toBeOnTheScreen();
    // Only the list has a delete, for its one entry (#513); this message offers none.
    expect(screen.getAllByRole('button', { name: /löschen/i })).toHaveLength(1);
    expect(screen.getByRole('button', { name: /^Backup vom .* löschen$/ })).toBeOnTheScreen();
    await press('Speicher verwalten');
    expect(openStorageSettings).toHaveBeenCalledTimes(1);
    expect(calls).toEqual(['write snapshot-damaged', 'discard']);
  });

  it('leaves out the storage button where the platform cannot open the settings', async () => {
    await renderFailed({ writeSupportData: notWritten(STORAGE_FULL), openStorageSettings: null });

    await press(SHARE);

    expect(screen.getByText(/mindestens 513 MB frei/)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Speicher verwalten' })).toBeNull();
  });

  it.each([
    [
      'a changed file',
      notWritten({ code: 'support-data-failed', reason: 'file-changed' }),
      /^Eine Datei hat sich geändert/,
    ],
    [
      'an error',
      notWritten({ code: 'support-data-failed', reason: 'error' }),
      /ein unerwarteter Fehler/,
    ],
    [
      'an error nobody expected',
      () => Promise.reject(new Error('test: a bug')),
      /ein unerwarteter Fehler/,
    ],
  ])('explains %s and can be tried again', async (_case, writeSupportData, text) => {
    await renderFailed({ writeSupportData });

    await press(SHARE);

    expect(screen.getByText(FAILED_TITLE)).toBeOnTheScreen();
    expect(screen.getByText(text)).toBeOnTheScreen();
    expect(screen.queryByText(/a bug/)).toBeNull();
    expect(isDisabled(SHARE)).toBe(false);
  });
});

it('ends the wait if a backup or restore hangs, and offers no share again (#709)', async () => {
  let hang = (): void => undefined;
  const { calls } = await renderFailed({
    writeSupportData: () =>
      new Promise((_resolve, reject) => {
        hang = () => reject(new CheckStuckError());
      }),
  });
  await press(SHARE);
  expect(screen.getByText(WRITING)).toBeOnTheScreen();

  hang();
  await settle();

  expect(screen.queryByText(WRITING)).toBeNull();
  expect(screen.queryByText(FAILED_TITLE)).toBeNull();
  expect(
    screen.getByText(/reagiert nicht mehr.*Daten für den Support.*ganz schließen/),
  ).toBeOnTheScreen();
  expect(screen.queryByRole('button', { name: SHARE })).toBeNull();
  expect(calls).toEqual(['write snapshot-damaged']);
});

describe('a new backup while the shared file is still there', () => {
  const CREATED: CreateBackupOutcome = {
    status: 'created',
    backup: {
      zipPath: PREVIOUS_ZIP,
      takenAt: 1000,
      size: 1,
      endIntact: true,
      missingFiles: 0,
      protectedBackups: null,
      otherDataBackups: null,
      unprotectedBackups: null,
    },
  };
  const NO_SPACE: CreateBackupOutcome = {
    status: 'failed',
    failure: { code: 'insufficient-storage', bytesNeeded: 512_000_001, bytesAvailable: 1 },
  };
  const NO_SPACE_SNAPSHOT: CreateBackupOutcome = {
    status: 'failed',
    failure: {
      code: 'snapshot-failed',
      step: 'B2',
      reason: 'storage-full',
      bytesNeeded: 512_000_001,
    },
  };
  const TIMEOUT = {
    status: 'failed',
    failure: { code: 'snapshot-failed', step: 'B3', reason: 'timeout' },
  } as CreateBackupOutcome;
  const TAKES_STORAGE = /^Auch die Datei für den Support belegt noch Speicher/;
  const MAY_TAKE_STORAGE = /^Vielleicht belegt auch die Datei für den Support noch Speicher/;

  /** A service whose first backup fails with ways out and whose second ends with `second`. */
  const thenEnding = (second: Promise<CreateBackupOutcome>) =>
    jest.fn<BackupService['create']>().mockResolvedValueOnce(DAMAGED).mockReturnValueOnce(second);

  it('keeps saying to stay, during the backup and after it, until the user leaves', async () => {
    const second = deferred<CreateBackupOutcome>();
    const { calls } = await renderFailed({ create: thenEnding(second.promise) });
    await press(SHARE);

    await press('Erneut versuchen');
    expect(screen.getByText(/^Das Backup wird erstellt und geprüft/)).toBeOnTheScreen();
    expect(screen.getByText(LEAVE_LATER)).toBeOnTheScreen();
    second.resolve(CREATED);
    await settle();
    expect(screen.getByText('Backup erstellt und geprüft')).toBeOnTheScreen();
    expect(screen.getByText(LEAVE_LATER)).toBeOnTheScreen();
    expect(calls).not.toContain('discard');

    await blur();
    expect(screen.queryByText(LEAVE_LATER)).toBeNull();
  });

  it.each([
    ['the archive', NO_SPACE],
    ['the snapshot', NO_SPACE_SNAPSHOT],
  ])('says how to free its storage when there is too little for %s', async (_case, outcome) => {
    const { calls } = await renderFailed({ create: thenEnding(Promise.resolve(outcome)) });
    await press(SHARE);

    await press('Erneut versuchen');

    expect(screen.getByText(/mindestens 513 MB frei/)).toBeOnTheScreen();
    expect(screen.getByText(TAKES_STORAGE)).toBeOnTheScreen();
    expect(screen.queryByText(MAY_TAKE_STORAGE)).toBeNull();
    // Never on its own: the target may still be reading the file.
    expect(calls).not.toContain('discard');
    await blur();
    expect(calls.at(-1)).toBe('discard');
    expect(screen.queryByText(TAKES_STORAGE)).toBeNull();
  });

  // Only the copies from before a restore can be shared next to this failure.
  it('says so for a written file too, while its share dialog is open', async () => {
    await renderFailed({
      create: () => Promise.resolve(NO_SPACE),
      copiesBeforeRestore: () => Promise.resolve(copiesBeforeRestoreOf([1000])),
      shareSupportData: () => new Promise(() => undefined),
    });
    expect(screen.queryByText(TAKES_STORAGE)).toBeNull();

    await press('Kopie für den Support teilen, aus der Zeit vor einer Wiederherstellung');

    expect(screen.getByText(TAKES_STORAGE)).toBeOnTheScreen();
    expect(screen.queryByText(MAY_TAKE_STORAGE)).toBeNull();
  });

  it.each([
    ['says only that a file may take storage if it could be neither shared nor deleted', false],
    ['says nothing about storage once the file whose share failed is deleted', true],
  ])('%s, without asking to wait for it', async (_case, isDeleted) => {
    await renderFailed({
      create: thenEnding(Promise.resolve(NO_SPACE)),
      shareSupportData: () => Promise.reject(new Error('test: no dialog')),
      discardSupportData: () => Promise.resolve(isDeleted),
    });
    await press(SHARE);
    expect(screen.queryByText(LEAVE_LATER)).toBeNull();

    await press('Erneut versuchen');

    expect(screen.queryAllByText(MAY_TAKE_STORAGE)).toHaveLength(isDeleted ? 0 : 1);
    expect(screen.queryByText(TAKES_STORAGE)).toBeNull();
    expect(screen.queryByText(LEAVE_LATER)).toBeNull();
  });

  it('says nothing about storage without a file', async () => {
    const { calls } = await renderFailed({ create: thenEnding(Promise.resolve(NO_SPACE)) });
    await press('Erneut versuchen');
    expect(screen.queryByText(TAKES_STORAGE)).toBeNull();
    expect(screen.queryByText(MAY_TAKE_STORAGE)).toBeNull();
    expect(calls).toEqual([]);
  });

  it('says nothing about storage after a timeout', async () => {
    await renderFailed({ create: thenEnding(Promise.resolve(TIMEOUT)) });
    await press(SHARE);

    await press('Erneut versuchen');

    expect(screen.queryByText(TAKES_STORAGE)).toBeNull();
    expect(screen.getByText(LEAVE_LATER)).toBeOnTheScreen();
  });
});

describe('leaving the screen', () => {
  it('deletes the file when the screen closes', async () => {
    const { calls, unmount } = await renderFailed();
    await press(SHARE);

    await unmount();

    expect(calls.at(-1)).toBe('discard');
  });

  it('deletes the file for another tab too, and writes a new one after coming back', async () => {
    const { calls } = await renderFailed();
    await press(SHARE);

    await blur();
    expect(calls.at(-1)).toBe('discard');
    expect(screen.queryByText(LEAVE_LATER)).toBeNull();
    await refocus();
    await press(SHARE);

    expect(calls.slice(-3)).toEqual(['discard', 'write snapshot-damaged', `share ${FILE}`]);
  });

  it('never shares a file whose write ends later, and deletes it', async () => {
    const written = deferred<WrittenSupportData>();
    const { calls } = await renderFailed({ writeSupportData: () => written.promise });
    await press(SHARE);

    await blur();
    written.resolve(writtenFile());
    await settle();
    await refocus();

    // The discard waits for the write under the data lock (`discardSupportData`).
    expect(calls).toEqual(['write snapshot-damaged', 'discard']);
    expect(screen.queryByText(WRITING)).toBeNull();
    expect(isDisabled(SHARE)).toBe(false);
  });

  it('aborts the signal of a share that has not opened the dialog yet', async () => {
    let signal: CancelSignal = { aborted: false };
    const { unmount } = await renderFailed({
      shareSupportData: (_zipPath, given) => {
        signal = given;
        return new Promise(() => undefined);
      },
    });
    await press(SHARE);
    expect(signal.aborted).toBe(false);

    await unmount();

    expect(signal.aborted).toBe(true);
  });

  it('writes nothing if the user left after the yes and before the first step', async () => {
    const { calls } = await renderFailed();
    const frame = deferred<void>();
    mockFrame.pending = frame.promise;
    await press(SHARE);
    expect(screen.getByText(WRITING)).toBeOnTheScreen();

    await blur();
    frame.resolve();
    await settle();

    expect(calls).toEqual(['discard']);
  });

  it('writes nothing if the user left before the answer', async () => {
    const answer = deferred<void>();
    const ask = (async (dialog: Dialog<string>) => {
      await answer.promise;
      return dialog.buttons.at(-1)?.choice ?? dialog.dismissChoice;
    }) as AskDialog;
    const { calls } = await renderFailed({}, ask);
    await press(SHARE);

    await blur();
    answer.resolve();
    await settle();

    expect(calls).toEqual(['discard']);
  });

  it('deletes on every leave, in case deleting the file of an earlier visit failed', async () => {
    const { calls } = await renderFailed();
    await press(SHARE);
    await blur();
    await refocus();
    expect(calls.filter((call) => call === 'discard')).toHaveLength(1);

    await blur();

    expect(calls.filter((call) => call === 'discard')).toHaveLength(2);
  });

  it.each([
    ['with a shared file', true],
    ['without one', false],
  ])('cancels a running backup, which the deletion waits for, %s', async (_case, shares) => {
    const signals: CancelSignal[] = [];
    const { calls } = await renderFailed({
      create: (request) => {
        signals.push(request.signal);
        return signals.length === 1 ? Promise.resolve(DAMAGED) : new Promise(() => undefined);
      },
    });
    if (shares) await press(SHARE);
    await press('Erneut versuchen');
    expect(signals.at(-1)?.aborted).toBe(false);

    await blur();

    expect(signals).toHaveLength(2);
    expect(signals.at(-1)?.aborted).toBe(true);
    expect(calls.at(-1)).toBe('discard');
  });
});
