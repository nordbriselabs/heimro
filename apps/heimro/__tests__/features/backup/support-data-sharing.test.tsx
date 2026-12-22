// "Daten für den Support teilen" on the backup screen (#284, ADR-0012 §6, §7, §9), with a fake
// service: the note before it, the order of writing and sharing, the errors, and that the file is
// deleted and never shared once the user left. Synthetic data only.
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

import { BackupScreen } from '../../../features/backup/backup-screen';
import type { BackupService } from '../../../features/backup/use-backup';
import type { CancelSignal } from '../../../services/backup/backup-service';
import type { CreateBackupOutcome } from '../../../services/backup/manual-backup';
import { SupportDataError, type SupportDataFailure } from '../../../services/backup/support-data';
import type { AskDialog, Dialog } from '../../../services/dialog';
import { blur, refocus } from '../../../test-support/fake-focus';

jest.mock('expo-router', () => ({
  router: { push: jest.fn() },
  useFocusEffect: jest.requireActual<typeof import('../../../test-support/fake-focus')>(
    '../../../test-support/fake-focus',
  ).fakeUseFocusEffect,
}));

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
    finishedBackups: () => [{ takenAt: 1000, shareablePath: PREVIOUS_ZIP }],
    contactSupport: () => Promise.resolve(),
    openStorageSettings: () => Promise.resolve(true),
    discardSupportData: () => {
      calls.push('discard');
      return Promise.resolve();
    },
    ...overrides,
    writeSupportData: (state) => {
      calls.push(`write ${state}`);
      return overrides.writeSupportData?.(state) ?? Promise.resolve(FILE);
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

    // Nothing was written, so leaving has nothing to delete either.
    expect(calls).toEqual([]);
  });

  it('starts no backup, share or second file while it writes and shares', async () => {
    const written = deferred<string>();
    const dialog = deferred<void>();
    const { calls } = await renderFailed({
      writeSupportData: () => written.promise,
      shareSupportData: () => dialog.promise,
    });

    await press(SHARE);
    expect(screen.getByText(WRITING)).toBeOnTheScreen();
    const others = [SHARE, 'Erneut versuchen', /^Backup vom .* teilen$/];
    expect(others.map(isDisabled)).toEqual([true, true, true]);

    written.resolve(FILE);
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

    expect(calls.filter((call) => call.startsWith('write'))).toHaveLength(2);
    expect(screen.queryByText(FAILED_TITLE)).toBeNull();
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
    expect(screen.queryByRole('button', { name: /löschen/ })).toBeNull();
    await press('Speicher verwalten');
    expect(openStorageSettings).toHaveBeenCalledTimes(1);
    expect(calls).toEqual(['write snapshot-damaged']);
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
    const written = deferred<string>();
    const { calls } = await renderFailed({ writeSupportData: () => written.promise });
    await press(SHARE);

    await blur();
    written.resolve(FILE);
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

  it('writes nothing if the user left before the answer or before the first step', async () => {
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

    expect(calls).toEqual([]);
  });
});
