// Sharing a safety backup from the backup screen (#284, ADR-0044), with a fake service: which ones are
// offered, the order of copying and sharing, the errors, and that the copy is deleted and never shared
// once the user left. `safety-backups.test.tsx` covers the list itself. Synthetic data only.
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

import { BackupScreen } from '../../../features/backup/backup-screen';
import type { BackupService } from '../../../features/backup/use-backup';
import type { CancelSignal } from '../../../services/backup/backup-service';
import type { CreateBackupOutcome } from '../../../services/backup/manual-backup';
import { SafetyBackupCopyError } from '../../../services/backup/safety-backup-copy';
import { blur, refocus } from '../../../test-support/fake-focus';
import { keptBackupsOf } from '../../../test-support/kept-backups';
import { NO_RESTORE } from '../../../test-support/no-restore-service';
import {
  safetyBackupsOf,
  safetyListOf,
  type SafetyBackupInput,
} from '../../../test-support/safety-backups';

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

const SHARE = 'Sicherheits-Backup, Datum unbekannt teilen';
const SHARE_PENDING = 'Sicherheits-Backup der unterbrochenen Wiederherstellung teilen';
const RETRY = 'Erneut versuchen';
const FAILED_TITLE = 'Sicherheits-Backup nicht geteilt';
const COPYING = /^Eine Kopie des Sicherheits-Backups wird erstellt/;
const LEAVE_LATER = /^Heimro löscht die Kopie des Sicherheits-Backups, sobald/;
const TAKES_STORAGE = /^Auch die Kopie des Sicherheits-Backups belegt noch Speicher/;
/** The start of every title, name, button and intro; the privacy text names them always (#292). */
const NAMES_SAFETY_BACKUP = /^(Sicherheits-Backup|Vor dem Wiederherstellen)/;
const PREVIOUS_ZIP = '/documents/backups/manual/1000/Heimro-Backup.zip';
const COPY = '/cache/shared-backup/a/copy.zip';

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
const NO_SPACE: CreateBackupOutcome = {
  status: 'failed',
  failure: { code: 'insufficient-storage', bytesNeeded: 512_000_001, bytesAvailable: 1 },
};
const NOT_WRITTEN: CreateBackupOutcome = {
  status: 'failed',
  failure: { code: 'archive-failed', step: 'B8', reason: 'error' },
};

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

/**
 * The screen after a failed backup, or with `create` null as it opens; the service records its safety
 * backup calls in `calls`. Unless `overrides` says so, the list has the same ZIPs as the ways out.
 */
async function renderFailed(
  overrides: Partial<BackupService> = {},
  create: string | null = 'Backup erstellen',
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
    finishedSafetyBackups: () => ['safety'],
    safetyBackups: () =>
      Promise.resolve(safetyListOf(overrides.finishedSafetyBackups?.() ?? ['safety'])),
    deleteSafetyBackup: () => Promise.reject(new Error('test: no delete expected')),
    dataFoldersAside: () => Promise.resolve({ status: 'read', folders: [] }),
    deleteDataFolderAside: () => Promise.reject(new Error('test: no delete expected')),
    repairProblem: () => null,
    contactSupport: () => Promise.resolve(),
    openStorageSettings: () => Promise.resolve(true),
    writeSupportData: () =>
      Promise.resolve({
        path: '/cache/support/a/support.zip',
        size: 1,
        missing: { databaseFiles: 0, walFiles: 0, storedFiles: 0, folders: 0 },
      }),
    shareSupportData: () => Promise.resolve(),
    discardSupportData: () => Promise.resolve(true),
    ...NO_RESTORE,
    discardSafetyBackupCopy: () => {
      calls.push('discard');
      return Promise.resolve();
    },
    ...overrides,
    copySafetyBackup: (kind, signal, shown) => {
      calls.push(`copy ${JSON.stringify(kind).replaceAll('"', '')}`);
      return overrides.copySafetyBackup?.(kind, signal, shown) ?? Promise.resolve(COPY);
    },
    shareSafetyBackupCopy: (zipPath, signal) => {
      calls.push(`share ${zipPath}`);
      return overrides.shareSafetyBackupCopy?.(zipPath, signal) ?? Promise.resolve();
    },
  };
  const { unmount } = await render(<BackupScreen service={service} />);
  if (create !== null) await press(create);
  await settle();
  return { calls, unmount };
}

afterEach(() => {
  mockFrame.pending = null;
  jest.restoreAllMocks();
});

describe('which safety backups are offered', () => {
  it('offers none when there is none', async () => {
    await renderFailed({ finishedSafetyBackups: () => [] });

    expect(screen.queryByText(NAMES_SAFETY_BACKUP)).toBeNull();
  });

  it('shares the one the user chose', async () => {
    const { calls } = await renderFailed({ finishedSafetyBackups: () => ['pending', 'safety'] });

    expect(screen.getByText(/inzwischen endgültig gelöscht sind\. Heimro teilt/)).toBeOnTheScreen();
    // No start is promised for the deletion, as for the support data.
    expect(
      screen.getByText(/versucht Heimro es bei einem späteren Start noch einmal/),
    ).toBeOnTheScreen();
    await press(SHARE_PENDING);
    await press(SHARE);

    expect(calls).toEqual(['copy pending', `share ${COPY}`, 'copy safety', `share ${COPY}`]);
  });

  it('offers it too when the new backup could not be written', async () => {
    const { calls } = await renderFailed({ create: () => Promise.resolve(NOT_WRITTEN) });

    await press(SHARE);

    expect(calls).toEqual(['copy safety', `share ${COPY}`]);
  });

  it('offers that of an unfinished restore only with the ways out, the others always', async () => {
    await renderFailed({
      create: () => Promise.resolve(NO_SPACE),
      finishedSafetyBackups: () => ['pending', 'safety'],
    });

    expect(screen.queryByRole('button', { name: SHARE_PENDING })).toBeNull();
    expect(button(SHARE)).toBeOnTheScreen();
  });

  it('passes on what the list showed, so no other backup is shared, and nothing for the rest', async () => {
    const copySafetyBackup = jest.fn<BackupService['copySafetyBackup']>().mockResolvedValue(COPY);
    await renderFailed({
      copySafetyBackup,
      finishedSafetyBackups: () => ['pending', 'safety'],
    });
    await press(SHARE);
    await press(SHARE_PENDING);

    const shown = copySafetyBackup.mock.calls.map((call) => call[2]);
    expect(shown).toEqual([
      expect.objectContaining({ sizeInBytes: 12_300_000, fingerprint: 'safety' }),
      undefined,
    ]);
  });
});

describe('while the list of the safety backups cannot be read', () => {
  const KEPT_AT = new Date(2026, 11, 1, 9, 5).getTime();
  const ASIDE = 'beiseitegelegt am Dienstag, 1. Dezember 2026, 09:05 Uhr';
  const UNKNOWN = 'beiseitegelegt, Zeitpunkt unbekannt';
  const SAYS_WHEN = /Bei ihnen steht, wann das war/;
  const NOW = new Date(2026, 11, 3).getTime();
  beforeEach(() => {
    jest.spyOn(Date, 'now').mockReturnValue(NOW);
  });
  const unreadable: Partial<BackupService> = {
    safetyBackups: () => Promise.resolve({ status: 'unreadable' }),
    finishedSafetyBackups: () => ['pending', 'safety', { keptAt: KEPT_AT }],
  };

  it('still offers with the ways out what was found', async () => {
    const { calls } = await renderFailed(unreadable);

    expect(screen.getByText(/nicht der Zeitpunkt, von dem die Daten darin sind/)).toBeOnTheScreen();
    expect(screen.getByText(/Heimro teilt davon eine Kopie/)).toBeOnTheScreen();
    await press(SHARE_PENDING);
    await press('Sicherheits-Backup teilen');
    await press(`Sicherheits-Backup teilen, ${ASIDE}`);

    expect(calls.filter((call) => call.startsWith('copy'))).toEqual([
      'copy pending',
      'copy safety',
      `copy {keptAt:${KEPT_AT}}`,
    ]);
    expect(screen.getByText(LEAVE_LATER)).toBeOnTheScreen();
  });

  it('numbers those set aside in the same minute', async () => {
    await renderFailed({
      ...unreadable,
      finishedSafetyBackups: () => [{ keptAt: KEPT_AT + 1 }, { keptAt: KEPT_AT }],
    });

    expect(button(`Sicherheits-Backup Nr. 1 teilen, ${ASIDE}`)).toBeOnTheScreen();
    expect(button(`Sicherheits-Backup Nr. 2 teilen, ${ASIDE}`)).toBeOnTheScreen();
  });

  it('names no date the clock got wrong, as the list does not (#702)', async () => {
    const copied: unknown[] = [];
    // Before the first version of the app, and in the future.
    const wrong = [{ keptAt: NOW + 1 }, { keptAt: 1 }];
    const { unmount } = await renderFailed({
      ...unreadable,
      finishedSafetyBackups: () => [...wrong, { keptAt: KEPT_AT }],
      copySafetyBackup: (backup) => {
        copied.push(backup);
        return Promise.resolve(COPY);
      },
    });

    expect(screen.queryByRole('button', { name: /beiseitegelegt am .* 1970/ })).toBeNull();
    expect(button(`Sicherheits-Backup teilen, ${ASIDE}`)).toBeOnTheScreen();
    expect(screen.getByText(SAYS_WHEN)).toBeOnTheScreen();
    await press(`Sicherheits-Backup Nr. 1 teilen, ${UNKNOWN}`);
    await press(`Sicherheits-Backup Nr. 2 teilen, ${UNKNOWN}`);
    expect(copied).toEqual(wrong);
    await unmount();

    await renderFailed({ ...unreadable, finishedSafetyBackups: () => [{ keptAt: 1 }] });
    expect(button(`Sicherheits-Backup teilen, ${UNKNOWN}`)).toBeOnTheScreen();
    // No button says when that was.
    expect(screen.queryByText(SAYS_WHEN)).toBeNull();
  });
});

describe('one the list cannot read for a moment (#702)', () => {
  const NOT_READABLE = { canShareAndRestore: false, fingerprint: null } as const;
  const SHARE_FOUND = 'Sicherheits-Backup teilen';
  const listOf =
    (...entries: readonly SafetyBackupInput[]): BackupService['safetyBackups'] =>
    () =>
      Promise.resolve(safetyBackupsOf(entries));

  it('stays with the ways out if it was intact when the backup failed', async () => {
    const { calls } = await renderFailed({
      finishedSafetyBackups: () => ['safety', { keptAt: 2 }],
      safetyBackups: listOf(
        { backup: 'safety', ...NOT_READABLE },
        { backup: { keptAt: 2 }, date: null },
      ),
    });

    // Each once: the list shares the other one.
    expect(screen.getAllByRole('button', { name: /^Sicherheits-Backup.*teilen/ })).toHaveLength(2);
    await press(SHARE_FOUND);

    expect(calls).toEqual(['copy safety', `share ${COPY}`]);
    expect(screen.getByText(LEAVE_LATER)).toBeOnTheScreen();
  });

  it('moves back to the list once that can read it', async () => {
    const safetyBackups = jest
      .fn<BackupService['safetyBackups']>()
      .mockImplementationOnce(listOf({ backup: 'safety', ...NOT_READABLE }))
      .mockImplementationOnce(listOf({ backup: 'safety', ...NOT_READABLE }))
      .mockImplementation(listOf({ backup: 'safety' }));
    await renderFailed({ safetyBackups });
    expect(button(SHARE_FOUND)).toBeOnTheScreen();

    await press('Sicherheits-Backup, Datum unbekannt erneut lesen');

    expect(screen.queryByRole('button', { name: SHARE_FOUND })).toBeNull();
    expect(button(SHARE)).toBeOnTheScreen();
  });

  it.each<[string, BackupService['safetyBackups']]>([
    ['is gone', listOf()],
    ['is cut short', listOf({ backup: 'safety', canShareAndRestore: false })],
  ])('is not offered if it %s by then', async (_case, safetyBackups) => {
    await renderFailed({ safetyBackups });
    expect(screen.queryByRole('button', { name: /^Sicherheits-Backup.*teilen/ })).toBeNull();
  });

  it('is not offered if it was not intact at the failure', async () => {
    await renderFailed({
      finishedSafetyBackups: () => [],
      safetyBackups: listOf({ backup: 'safety', ...NOT_READABLE }),
    });
    expect(screen.queryByRole('button', { name: /^Sicherheits-Backup.*teilen/ })).toBeNull();
  });
});

describe('that of an unfinished restore while no backup is possible (#702)', () => {
  it.each<[string, Partial<BackupService>, string | null]>([
    ['not-opened', { noBackupReason: () => 'not-opened' }, null],
    ['restart-required', { noBackupReason: () => 'restart-required' }, null],
    ['storage-full', { noBackupReason: () => 'storage-full' }, null],
    [
      'restart-required after the tap',
      { create: () => Promise.resolve({ status: 'restart-required' }) },
      'Backup erstellen',
    ],
    [
      // Also if `data/` lost its database meanwhile: then this is the only copy (ADR-0012, #393).
      'cleanup-failed after the tap',
      {
        create: () =>
          Promise.resolve({
            status: 'cleanup-failed',
            code: 'leftoverCleanupFailed',
            failedSteps: ['restore-staging'],
          }),
      },
      'Backup erstellen',
    ],
  ])('is offered to share, never to delete: %s', async (_case, overrides, create) => {
    const { calls } = await renderFailed(
      { finishedSafetyBackups: () => ['pending', 'safety'], ...overrides },
      create,
    );

    expect(screen.getAllByRole('button', { name: /^Sicherheits-Backup.*teilen$/ })).toHaveLength(2);
    expect(screen.queryByRole('button', { name: /unterbrochenen.*löschen/ })).toBeNull();
    // Only that of the list.
    expect(screen.getAllByRole('button', { name: /^Sicherheits-Backup.*löschen$/ })).toHaveLength(
      1,
    );
    await press(SHARE_PENDING);

    expect(calls).toEqual(['copy pending', `share ${COPY}`]);
    expect(screen.getByText(LEAVE_LATER)).toBeOnTheScreen();
  });

  // The copy would wait for ever for the data lock, and the hanging restore may still write the ZIP.
  it('is not offered while an operation hangs', async () => {
    await renderFailed(
      { noBackupReason: () => 'check-stuck', finishedSafetyBackups: () => ['pending', 'safety'] },
      null,
    );
    expect(screen.queryByRole('button', { name: SHARE_PENDING })).toBeNull();
  });

  it('shows nothing about one if there is none', async () => {
    await renderFailed(
      { noBackupReason: () => 'not-opened', finishedSafetyBackups: () => [] },
      null,
    );
    expect(screen.queryByText(NAMES_SAFETY_BACKUP)).toBeNull();
  });
});

describe('safety backups that were set aside (#443)', () => {
  const KEPT_AT = new Date(2026, 11, 1, 9, 5).getTime();
  const LATER = new Date(2026, 11, 2, 18, 30).getTime();
  const ASIDE = 'beiseitegelegt am Dienstag, 1. Dezember 2026, 09:05 Uhr';
  const SHARE_KEPT = `Sicherheits-Backup, ${ASIDE} teilen`;
  const SHARE_LATER =
    'Sicherheits-Backup, beiseitegelegt am Mittwoch, 2. Dezember 2026, 18:30 Uhr teilen';
  const NOT_THE_DATE = /^Das ist der Zeitpunkt, zu dem Heimro es beiseitegelegt hat/;
  const HOLDS_DELETED = /Einträge enthalten, die inzwischen endgültig gelöscht sind\. Heimro teilt/;

  it('says nothing about them without one', async () => {
    await renderFailed({ finishedSafetyBackups: () => ['pending', 'safety'] });

    expect(screen.queryByText(NOT_THE_DATE)).toBeNull();
    expect(screen.queryByRole('button', { name: /beiseitegelegt/ })).toBeNull();
  });

  it('shares the one the user chose, and says what its date is and is not', async () => {
    const copied: unknown[] = [];
    await renderFailed({
      finishedSafetyBackups: () => ['safety', { keptAt: LATER }, { keptAt: KEPT_AT }],
      copySafetyBackup: (backup) => {
        copied.push(backup);
        return Promise.resolve(COPY);
      },
    });

    expect(screen.getAllByText(NOT_THE_DATE)).toHaveLength(2);
    expect(screen.getByText(HOLDS_DELETED)).toBeOnTheScreen();
    await press(SHARE_KEPT);
    await press(SHARE_LATER);
    await press(SHARE);

    expect(copied).toEqual([{ keptAt: KEPT_AT }, { keptAt: LATER }, 'safety']);
  });

  it('numbers those set aside in the same minute, so each has its own button', async () => {
    const copied: unknown[] = [];
    await renderFailed({
      finishedSafetyBackups: () => [
        { keptAt: LATER },
        { keptAt: KEPT_AT + 1 },
        { keptAt: KEPT_AT },
      ],
      copySafetyBackup: (backup) => {
        copied.push(backup);
        return Promise.resolve(COPY);
      },
    });

    expect(button(SHARE_LATER)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: SHARE_KEPT })).toBeNull();
    await press(`Sicherheits-Backup, ${ASIDE} (Nr. 1) teilen`);
    await press(`Sicherheits-Backup, ${ASIDE} (Nr. 2) teilen`);

    expect(copied).toEqual([{ keptAt: KEPT_AT + 1 }, { keptAt: KEPT_AT }]);
  });

  it.each(['restore-recovery-failed', 'data-folder-unexpected'] as const)(
    'offers the only backup left after the start ended as %s',
    async (reason) => {
      await renderFailed(
        {
          noBackupReason: () => reason,
          keptBackups: () => Promise.resolve(keptBackupsOf([])),
          finishedSafetyBackups: () => [{ keptAt: KEPT_AT }],
        },
        null,
      );

      expect(button(SHARE_KEPT)).toBeOnTheScreen();
      expect(screen.getByText(HOLDS_DELETED)).toBeOnTheScreen();
      expect(screen.queryByText(/kein Backup gefunden/)).toBeNull();
    },
  );
});

describe('sharing one', () => {
  it('starts nothing else while it copies and shares, then says to stay', async () => {
    const copied = deferred<string | null>();
    const dialog = deferred<void>();
    const { calls } = await renderFailed({
      copySafetyBackup: () => copied.promise,
      shareSafetyBackupCopy: () => dialog.promise,
    });
    const others = [SHARE, RETRY, /^Backup vom .* teilen$/, 'Daten für den Support teilen'];

    await press(SHARE);
    expect(screen.getByText(COPYING)).toBeOnTheScreen();
    expect(others.map(isDisabled)).toEqual([true, true, true, true]);

    copied.resolve(COPY);
    await settle();
    expect(screen.queryByText(COPYING)).toBeNull();
    expect(others.map(isDisabled)).toEqual([true, true, true, true]);
    expect(screen.queryByText(LEAVE_LATER)).toBeNull();

    dialog.resolve();
    await settle();
    expect(others.map(isDisabled)).toEqual([false, false, false, false]);
    expect(screen.getByText(LEAVE_LATER)).toBeOnTheScreen();
    expect(calls).toEqual(['copy safety', `share ${COPY}`]);
  });

  it('is locked while another backup is being shared', async () => {
    await renderFailed({ share: () => new Promise(() => undefined) });

    await fireEvent.press(button(/^Backup vom .* teilen$/));
    await settle();

    expect(isDisabled(SHARE)).toBe(true);
  });

  it('copies once for two taps at the same time', async () => {
    const { calls } = await renderFailed();
    const shareButton = button(SHARE);

    await act(() => {
      shareButton.props.onClick?.();
      shareButton.props.onClick?.();
    });
    await settle();

    expect(calls).toHaveLength(2);
  });

  it('explains a failed share and tries again with a new copy', async () => {
    const share = jest
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error('test: /secret/path'))
      .mockResolvedValue(undefined);
    const { calls } = await renderFailed({ shareSafetyBackupCopy: share });

    await press(SHARE);
    expect(screen.getByText(FAILED_TITLE)).toBeOnTheScreen();
    expect(
      screen.getByText(/das Teilen nicht öffnen oder die Kopie nicht lesen/),
    ).toBeOnTheScreen();
    expect(screen.queryByText(/secret/)).toBeNull();
    await press(SHARE);

    expect(calls.filter((call) => call.startsWith('copy'))).toHaveLength(2);
    expect(screen.queryByText(FAILED_TITLE)).toBeNull();
  });

  it.each([
    ['a known failure', new SafetyBackupCopyError({ code: 'copy-failed' })],
    ['an error nobody expected', new Error('test: a bug')],
  ])('explains %s of the copy', async (_case, error) => {
    const { calls } = await renderFailed({ copySafetyBackup: () => Promise.reject(error) });

    await press(SHARE);

    expect(screen.getByText(FAILED_TITLE)).toBeOnTheScreen();
    expect(screen.getByText(/nicht lesen oder keine vollständige Kopie/)).toBeOnTheScreen();
    expect(isDisabled(SHARE)).toBe(false);
    expect(calls).toEqual(['copy safety']);
  });

  it.each<[string, Partial<BackupService>]>([
    ['share', { shareSafetyBackupCopy: () => Promise.reject(new Error('test: no dialog')) }],
    ['copy', { copySafetyBackup: () => Promise.reject(new Error('test: a bug')) }],
  ])(
    'forgets a failed %s when a new backup starts, also if that fails too',
    async (_case, service) => {
      await renderFailed(service);
      await press(SHARE);
      expect(screen.getByText(FAILED_TITLE)).toBeOnTheScreen();

      await press(RETRY);

      expect(button(SHARE)).toBeOnTheScreen();
      expect(screen.queryByText(FAILED_TITLE)).toBeNull();
    },
  );
});

describe('a failed share after a failed repair (#442)', () => {
  it.each<[string, Partial<BackupService>]>([
    ['share', { shareSafetyBackupCopy: () => Promise.reject(new Error('test: no dialog')) }],
    [
      'copy',
      {
        copySafetyBackup: () => Promise.reject(new SafetyBackupCopyError({ code: 'copy-failed' })),
      },
    ],
  ])('never calls the data unchanged or damaged after a failed %s', async (_case, service) => {
    await renderFailed({ noBackupReason: () => 'restore-recovery-failed', ...service }, null);

    await press(SHARE);

    expect(screen.getByText(FAILED_TITLE)).toBeOnTheScreen();
    expect(screen.queryByText(/unverändert|beschädigt/)).toBeNull();
  });
});

describe('too little storage', () => {
  const full = () =>
    Promise.reject(
      new SafetyBackupCopyError({
        code: 'insufficient-storage',
        bytesNeeded: 512_000_001,
        bytesAvailable: 1,
      }),
    );

  it('offers the storage settings only, never to delete a backup', async () => {
    const openStorageSettings = jest.fn(() => Promise.resolve(true));
    const { calls } = await renderFailed({ copySafetyBackup: full, openStorageSettings });

    await press(SHARE);

    expect(screen.getByText(/mindestens 513 MB frei/)).toBeOnTheScreen();
    // Only the lists have a delete, for their one entry each (#513, #514); this message offers none.
    expect(screen.getAllByRole('button', { name: /löschen/i })).toHaveLength(2);
    expect(button(/^Backup vom .* löschen$/)).toBeOnTheScreen();
    expect(button('Sicherheits-Backup, Datum unbekannt löschen')).toBeOnTheScreen();
    await press('Speicher verwalten');
    expect(openStorageSettings).toHaveBeenCalledTimes(1);
    expect(calls).toEqual(['copy safety']);
  });

  it('leaves out the button where the platform cannot open the settings', async () => {
    await renderFailed({ copySafetyBackup: full, openStorageSettings: null });

    await press(SHARE);

    expect(screen.getByText(/mindestens 513 MB frei/)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Speicher verwalten' })).toBeNull();
  });

  it('says that the copy takes storage when the next backup has too little', async () => {
    const create = jest
      .fn<BackupService['create']>()
      .mockResolvedValueOnce(DAMAGED)
      .mockResolvedValue(NO_SPACE);
    const { calls } = await renderFailed({ create });
    await press(SHARE);

    await press(RETRY);

    expect(screen.getByText(TAKES_STORAGE)).toBeOnTheScreen();
    expect(screen.getByText(LEAVE_LATER)).toBeOnTheScreen();
    // Never on its own: the target may still be reading the copy.
    expect(calls).not.toContain('discard');
    await blur();
    expect(calls.at(-1)).toBe('discard');
    expect(screen.queryByText(TAKES_STORAGE)).toBeNull();
  });
});

describe('leaving the screen', () => {
  it('deletes the copy when the screen closes', async () => {
    const { calls, unmount } = await renderFailed();
    await press(SHARE);
    await unmount();
    expect(calls.at(-1)).toBe('discard');
  });

  it('deletes on every leave, in case deleting the copy of an earlier visit failed', async () => {
    const { calls } = await renderFailed();
    await press(SHARE);
    await blur();
    await refocus();
    expect(calls.filter((call) => call === 'discard')).toHaveLength(1);

    await blur();

    expect(calls.filter((call) => call === 'discard')).toHaveLength(2);
  });

  it('cancels a running backup, which the deletion waits for', async () => {
    const signals: CancelSignal[] = [];
    const { calls } = await renderFailed({
      create: (request) => {
        signals.push(request.signal);
        return signals.length === 1 ? Promise.resolve(DAMAGED) : new Promise(() => undefined);
      },
    });
    await press(SHARE);
    await press(RETRY);
    expect(signals.at(-1)?.aborted).toBe(false);

    await blur();

    expect(signals).toHaveLength(2);
    expect(signals.at(-1)?.aborted).toBe(true);
    expect(calls.at(-1)).toBe('discard');
  });

  it('aborts a running copy, deletes it and never shares it', async () => {
    const copied = deferred<string | null>();
    let signal: CancelSignal = { aborted: false };
    const { calls } = await renderFailed({
      copySafetyBackup: (_kind, given) => {
        signal = given;
        return copied.promise;
      },
    });
    await press(SHARE);
    expect(signal.aborted).toBe(false);

    await blur();
    expect(signal.aborted).toBe(true);
    // The copy was finished just before it saw the signal.
    copied.resolve(COPY);
    await settle();
    await refocus();

    expect(calls).toEqual(['copy safety', 'discard']);
    expect(screen.queryByText(COPYING)).toBeNull();
    expect(isDisabled(SHARE)).toBe(false);
  });

  it('shares nothing when the copy stopped', async () => {
    const { calls } = await renderFailed({ copySafetyBackup: () => Promise.resolve(null) });

    await press(SHARE);

    expect(calls).toEqual(['copy safety']);
  });

  it('aborts the signal of a share that has not opened the dialog yet', async () => {
    let signal: CancelSignal = { aborted: false };
    const { unmount } = await renderFailed({
      shareSafetyBackupCopy: (_zipPath, given) => {
        signal = given;
        return new Promise(() => undefined);
      },
    });
    await press(SHARE);
    expect(signal.aborted).toBe(false);

    await unmount();

    expect(signal.aborted).toBe(true);
  });

  it('copies nothing if the user left before the first step', async () => {
    const { calls } = await renderFailed();
    const frame = deferred<void>();
    mockFrame.pending = frame.promise;
    await press(SHARE);

    await blur();
    frame.resolve();
    await settle();

    expect(calls).toEqual(['discard']);
  });
});
