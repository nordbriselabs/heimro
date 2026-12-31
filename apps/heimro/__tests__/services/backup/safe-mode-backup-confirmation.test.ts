import { describe, expect, it, jest } from '@jest/globals';

import { i18n } from '../../../i18n';
import { createFormatters } from '../../../i18n/format';
import type { BackupReport } from '../../../services/backup/backup-service';
import {
  findPreviousManualBackup,
  type PreviousManualBackup,
} from '../../../services/backup/previous-manual-backup';
import {
  afterShareConfirmation,
  runConfirmedSafeModeBackup,
  safeModeBackupConfirmation,
  type ConfirmationChoice,
  type ConfirmedSafeModeBackupOptions,
} from '../../../services/backup/safe-mode-backup-confirmation';
import type { AskDialog, Dialog } from '../../../services/dialog';
import {
  createFakeLeftoverFiles,
  FAKE_DOCUMENT_DIRECTORY,
  type FakeLeftoverFiles,
} from '../../../test-support/fake-leftover-files';
import { storedZip } from '../../../test-support/stored-zip';

// Synthetic data only. The backup itself is a spy here: `runManualBackup` has its own tests
// (backup-service.test.ts). These tests cover when the confirmation comes, what it says and that
// only creating the backup starts it (#355).

// Noon UTC, so the date is 1 December 2026 in every time zone the tests may run in.
const TAKEN_AT = 1_796_126_400_000;
const PREVIOUS_ZIP = `${FAKE_DOCUMENT_DIRECTORY}/backups/manual/${TAKEN_AT}/Heimro-Backup-2026-12-01.zip`;
const LIVE_DATABASE = `${FAKE_DOCUMENT_DIRECTORY}/data/home.db`;
const BACKUP_RESULT = Object.freeze({ status: 'done' });

const CONFIRMATION_TITLE = 'Vorheriges Backup ersetzen?';
const AFTER_SHARE_TITLE = 'Vorheriges Backup sicher abgelegt?';
const SHARE_FAILED_TITLE = 'Backup nicht geteilt';
/** The app's concrete step for "try again later" (the other safe-mode texts use it too). */
const CLOSE_HEIMRO =
  'Heimro ganz schließen: die App-Übersicht öffnen und Heimro nach oben wegwischen. Dann Heimro wieder öffnen';

/** German texts with the dates of `de-DE`, as the screen shows them. */
const TEXTS = { t: i18n.t, formatDate: createFormatters('de-DE').dateLong };

const SHAREABLE: PreviousManualBackup = {
  kind: 'found',
  takenAt: TAKEN_AT,
  shareablePath: PREVIOUS_ZIP,
};
const NOT_SHAREABLE: PreviousManualBackup = {
  kind: 'found',
  takenAt: TAKEN_AT,
  shareablePath: null,
};
// Noon UTC on 1 November 2026: an older backup that goes too and whose ZIP ends intact (#124).
const OLDER_TAKEN_AT = 1_793_534_400_000;
const OLDER_ZIP = `${FAKE_DOCUMENT_DIRECTORY}/backups/manual/${OLDER_TAKEN_AT}/Heimro-Backup-2026-11-01.zip`;
const OLDER_SHAREABLE: PreviousManualBackup = {
  kind: 'found',
  takenAt: TAKEN_AT,
  shareablePath: null,
  olderShareable: { takenAt: OLDER_TAKEN_AT, shareablePath: OLDER_ZIP },
};

// The first ms no `Date` can hold: a folder can have this name, but no date can show it (#686).
const NO_DATE_MS = 8.64e15 + 1;
const NO_DATE_ZIP = `${FAKE_DOCUMENT_DIRECTORY}/backups/manual/${NO_DATE_MS}/Heimro-Backup.zip`;

/** An `ask` that answers with `choices` in order and records every dialog it was shown. */
function scriptedAsk(...choices: string[]) {
  const shown: Dialog<string>[] = [];
  const ask: AskDialog = <Choice extends string>(dialog: Dialog<Choice>) => {
    shown.push(dialog);
    const choice = choices.shift();
    if (choice === undefined) throw new Error('test: no answer left');
    return Promise.resolve(choice as Choice);
  };
  return { ask, shown };
}

/** Options with a spy as the backup, answering the dialogs with `choices`. */
function optionsFor(previous: PreviousManualBackup, ...choices: string[]) {
  const { ask, shown } = scriptedAsk(...choices);
  const startBackup = jest.fn(() => Promise.resolve(BACKUP_RESULT));
  const share = jest.fn((_zipPath: string) => Promise.resolve());
  const reports: BackupReport[] = [];
  const options: ConfirmedSafeModeBackupOptions<typeof BACKUP_RESULT> = {
    findPrevious: () => previous,
    ask,
    share,
    startBackup,
    texts: TEXTS,
    report: (report) => reports.push(report),
  };
  return { options, shown, startBackup, share, reports };
}

/** A device with live data and one finished manual backup. */
function deviceWithPreviousBackup(): FakeLeftoverFiles {
  const files = createFakeLeftoverFiles();
  files.addFile(LIVE_DATABASE, new Uint8Array([1, 2, 3]));
  files.addFile(PREVIOUS_ZIP, storedZip());
  return files;
}

const labelsOf = (dialog: Dialog<ConfirmationChoice> | null) =>
  dialog?.buttons.map(({ choice, label, style }) => [choice, label, style]);

describe('safeModeBackupConfirmation', () => {
  it('asks nothing without a previous backup', () => {
    expect(safeModeBackupConfirmation({ kind: 'none' }, TEXTS)).toBeNull();
  });

  it('names the date, says the new backup replaces it and offers to share it first', () => {
    const dialog = safeModeBackupConfirmation(SHAREABLE, TEXTS);

    expect(dialog?.title).toBe(CONFIRMATION_TITLE);
    expect(dialog?.message).toBe(
      'Auf diesem Gerät liegt ein Backup vom Dienstag, 1. Dezember 2026. Ein neues Backup löscht es, außer es enthält vielleicht Fotos oder Dokumente, die auf dem Gerät fehlen, oder stammt vielleicht aus anderen Daten. Diese Version von Heimro kann das neue Backup vielleicht nicht wiederherstellen, das vorherige vielleicht schon. Das vorherige deshalb zuerst teilen und sicher ablegen, zum Beispiel auf einem Computer.',
    );
    // Android's order: neutral, negative, positive.
    expect(labelsOf(dialog)).toEqual([
      ['share-previous', 'Vorheriges teilen', 'default'],
      ['cancel', 'Abbrechen', 'cancel'],
      ['create-backup', 'Neues Backup erstellen', 'destructive'],
    ]);
    expect(dialog?.dismissChoice).toBe('cancel');
  });

  it('names the date but offers no share for a backup that could not be read', () => {
    const dialog = safeModeBackupConfirmation(NOT_SHAREABLE, TEXTS);

    expect(dialog?.message).toContain('Backup vom Dienstag, 1. Dezember 2026.');
    expect(dialog?.message).toContain('oder stammt vielleicht aus anderen Daten.');
    expect(dialog?.message).toContain('nicht zum Teilen anbieten');
    expect(dialog?.message).toContain(
      `abbrechen und ${CLOSE_HEIMRO} und das Backup erneut starten.`,
    );
    expect(labelsOf(dialog)).toEqual([
      ['cancel', 'Abbrechen', 'cancel'],
      ['create-backup', 'Neues Backup erstellen', 'destructive'],
    ]);
    expect(dialog?.dismissChoice).toBe('cancel');
  });

  it('names both dates and offers the older intact backup when the newest cannot be read', () => {
    const dialog = safeModeBackupConfirmation(OLDER_SHAREABLE, TEXTS);

    expect(dialog?.title).toBe(CONFIRMATION_TITLE);
    expect(dialog?.message).toBe(
      `Auf diesem Gerät liegen ein Backup vom Dienstag, 1. Dezember 2026 und ein älteres vom Sonntag, 1. November 2026. Ein neues Backup löscht die vorherigen Backups, außer sie enthalten vielleicht Fotos oder Dokumente, die auf dem Gerät fehlen, oder stammen vielleicht aus anderen Daten. Diese Version von Heimro kann das neue Backup vielleicht nicht wiederherstellen, die vorherigen vielleicht schon. Heimro kann das Backup vom Dienstag, 1. Dezember 2026 gerade nicht lesen und deshalb nicht zum Teilen anbieten. Das ältere vom Sonntag, 1. November 2026 deshalb zuerst teilen und sicher ablegen, zum Beispiel auf einem Computer. Um auch das Backup vom Dienstag, 1. Dezember 2026 zu behalten, abbrechen und ${CLOSE_HEIMRO} und das Backup erneut starten.`,
    );
    expect(labelsOf(dialog)).toEqual([
      ['share-previous', 'Älteres teilen', 'default'],
      ['cancel', 'Abbrechen', 'cancel'],
      ['create-backup', 'Neues Backup erstellen', 'destructive'],
    ]);
    expect(dialog?.dismissChoice).toBe('cancel');
  });

  it('asks without a date when it could not check for a previous backup', () => {
    const dialog = safeModeBackupConfirmation({ kind: 'unknown' }, TEXTS);

    expect(dialog?.message).toBe(
      `Heimro konnte nicht prüfen, ob auf diesem Gerät schon ein Backup liegt. Ein neues Backup löscht ein vorheriges, außer es enthält vielleicht Fotos oder Dokumente, die auf dem Gerät fehlen, oder stammt vielleicht aus anderen Daten. Diese Version von Heimro kann das neue Backup vielleicht nicht wiederherstellen. Um ein vorheriges Backup zu behalten, abbrechen und ${CLOSE_HEIMRO} und das Backup erneut starten.`,
    );
    expect(labelsOf(dialog)?.map(([choice]) => choice)).toEqual(['cancel', 'create-backup']);
  });

  it.each([
    ['one to share', NO_DATE_ZIP],
    ['one that cannot be read', null],
  ])('says that the date is unknown for a time no date can show: %s', (_case, shareablePath) => {
    const dialog = safeModeBackupConfirmation(
      { kind: 'found', takenAt: NO_DATE_MS, shareablePath },
      TEXTS,
    );

    expect(dialog?.message).toContain(
      'Auf diesem Gerät liegt ein Backup (Datum unbekannt). Ein neues Backup löscht es,',
    );
  });

  it('says that the newest date is unknown next to an older one with a date', () => {
    const dialog = safeModeBackupConfirmation({ ...OLDER_SHAREABLE, takenAt: NO_DATE_MS }, TEXTS);

    expect(dialog?.message).toContain(
      'liegen ein Backup (Datum unbekannt) und ein älteres vom Sonntag, 1. November 2026.',
    );
    expect(dialog?.message).toContain('Heimro kann das Backup (Datum unbekannt) gerade nicht');
    expect(dialog?.message).toContain('Um auch das Backup (Datum unbekannt) zu behalten');
  });

  it('says that the older date is unknown too', () => {
    const dialog = safeModeBackupConfirmation(
      {
        kind: 'found',
        takenAt: NO_DATE_MS + 1,
        shareablePath: null,
        olderShareable: { takenAt: NO_DATE_MS, shareablePath: NO_DATE_ZIP },
      },
      TEXTS,
    );

    expect(dialog?.message).toContain('und ein älteres (Datum unbekannt).');
    expect(dialog?.message).toContain('Das ältere (Datum unbekannt) deshalb zuerst teilen');
  });

  it('formats the date with the formatter it is given', () => {
    const formatDate = jest.fn((_takenAt: number) => '1.12.2026');

    const dialog = safeModeBackupConfirmation(SHAREABLE, { t: i18n.t, formatDate });

    expect(formatDate).toHaveBeenCalledWith(TAKEN_AT);
    expect(dialog?.message).toContain('Backup vom 1.12.2026.');
  });
});

describe('afterShareConfirmation', () => {
  it('asks whether the backup is stored safely before the new one is created', () => {
    const dialog = afterShareConfirmation(TAKEN_AT, TEXTS);

    expect(dialog.title).toBe(AFTER_SHARE_TITLE);
    expect(dialog.message).toBe(
      'Ist das Backup vom Dienstag, 1. Dezember 2026 sicher abgelegt, zum Beispiel auf einem Computer? Erst dann das neue Backup erstellen. Es löscht das vorherige auf diesem Gerät, außer es enthält vielleicht Fotos oder Dokumente, die auf dem Gerät fehlen, oder stammt vielleicht aus anderen Daten.',
    );
    expect(labelsOf(dialog)).toEqual([
      ['share-previous', 'Erneut teilen', 'default'],
      ['cancel', 'Abbrechen', 'cancel'],
      ['create-backup', 'Neues Backup erstellen', 'destructive'],
    ]);
    expect(dialog.dismissChoice).toBe('cancel');
  });

  it.each([false, true])(
    'says that the date is unknown for a time no date can show (older: %s)',
    (older) => {
      expect(afterShareConfirmation(NO_DATE_MS, TEXTS, older).message).toContain(
        'Ist das Backup (Datum unbekannt) sicher abgelegt,',
      );
    },
  );

  it('says that the new backup deletes more than one after sharing the older backup', () => {
    const dialog = afterShareConfirmation(OLDER_TAKEN_AT, TEXTS, true);

    expect(dialog.title).toBe(AFTER_SHARE_TITLE);
    expect(dialog.message).toBe(
      'Ist das Backup vom Sonntag, 1. November 2026 sicher abgelegt, zum Beispiel auf einem Computer? Erst dann das neue Backup erstellen. Es löscht die vorherigen Backups auf diesem Gerät, außer sie enthalten vielleicht Fotos oder Dokumente, die auf dem Gerät fehlen, oder stammen vielleicht aus anderen Daten.',
    );
    expect(labelsOf(dialog)?.map(([choice]) => choice)).toEqual([
      'share-previous',
      'cancel',
      'create-backup',
    ]);
  });
});

describe('runConfirmedSafeModeBackup', () => {
  it('starts the backup at once without a previous backup: no extra step', async () => {
    const { options, shown, startBackup } = optionsFor({ kind: 'none' });

    await expect(runConfirmedSafeModeBackup(options)).resolves.toEqual({
      kind: 'ran',
      result: BACKUP_RESULT,
    });
    expect(shown).toEqual([]);
    expect(startBackup).toHaveBeenCalledTimes(1);
  });

  it('asks first and starts the backup only once the user creates it', async () => {
    const { options, shown, startBackup, share } = optionsFor(SHAREABLE, 'create-backup');

    await expect(runConfirmedSafeModeBackup(options)).resolves.toEqual({
      kind: 'ran',
      result: BACKUP_RESULT,
    });
    expect(shown).toHaveLength(1);
    expect(shown[0]?.title).toBe(CONFIRMATION_TITLE);
    expect(share).not.toHaveBeenCalled();
    expect(startBackup).toHaveBeenCalledTimes(1);
  });

  // A dismissal resolves with `dismissChoice`, which is `cancel` (dialog.test.ts covers that).
  it('never starts the backup when the user cancels', async () => {
    const { options, startBackup, share } = optionsFor(SHAREABLE, 'cancel');

    await expect(runConfirmedSafeModeBackup(options)).resolves.toEqual({ kind: 'cancelled' });
    expect(startBackup).not.toHaveBeenCalled();
    expect(share).not.toHaveBeenCalled();
  });

  it('shares the previous backup, then asks whether it is stored safely', async () => {
    const { options, shown, startBackup, share } = optionsFor(
      SHAREABLE,
      'share-previous',
      'cancel',
    );

    await expect(runConfirmedSafeModeBackup(options)).resolves.toEqual({ kind: 'cancelled' });
    expect(share).toHaveBeenCalledWith(PREVIOUS_ZIP);
    expect(shown.map((dialog) => dialog.title)).toEqual([CONFIRMATION_TITLE, AFTER_SHARE_TITLE]);
    expect(startBackup).not.toHaveBeenCalled();
  });

  it('shares again from the question after sharing and asks it again', async () => {
    const { options, shown, startBackup, share } = optionsFor(
      SHAREABLE,
      'share-previous',
      'share-previous',
      'cancel',
    );

    await expect(runConfirmedSafeModeBackup(options)).resolves.toEqual({ kind: 'cancelled' });
    expect(share).toHaveBeenCalledTimes(2);
    expect(shown.map((dialog) => dialog.title)).toEqual([
      CONFIRMATION_TITLE,
      AFTER_SHARE_TITLE,
      AFTER_SHARE_TITLE,
    ]);
    expect(startBackup).not.toHaveBeenCalled();
  });

  it('creates the backup after sharing once the user confirms again', async () => {
    const { options, startBackup, share } = optionsFor(
      SHAREABLE,
      'share-previous',
      'create-backup',
    );

    await expect(runConfirmedSafeModeBackup(options)).resolves.toEqual({
      kind: 'ran',
      result: BACKUP_RESULT,
    });
    expect(share).toHaveBeenCalledTimes(1);
    expect(startBackup).toHaveBeenCalledTimes(1);
  });

  it('explains a failed share with its fix as buttons and reports it', async () => {
    const { options, shown, startBackup, share, reports } = optionsFor(
      SHAREABLE,
      'share-previous',
      'back',
      'cancel',
    );
    share.mockRejectedValueOnce(new TypeError('sharing not available'));

    await expect(runConfirmedSafeModeBackup(options)).resolves.toEqual({ kind: 'cancelled' });
    expect(shown[1]).toEqual({
      title: SHARE_FAILED_TITLE,
      message: `Heimro konnte das Teilen auf diesem Gerät nicht öffnen. Das vorherige Backup liegt unverändert auf dem Gerät. Erneut teilen. Klappt es wieder nicht, ${CLOSE_HEIMRO}.`,
      buttons: [
        { choice: 'back', label: 'Zurück', style: 'cancel' },
        { choice: 'share-again', label: 'Erneut teilen', style: 'default' },
      ],
      dismissChoice: 'back',
    });
    expect(reports).toEqual([{ name: 'TypeError', code: 'error', step: 'share-previous-backup' }]);
    expect(startBackup).not.toHaveBeenCalled();
  });

  it('goes back to the first confirmation after a failed share', async () => {
    const { options, shown, share } = optionsFor(SHAREABLE, 'share-previous', 'back', 'cancel');
    share.mockRejectedValueOnce(new TypeError('sharing not available'));

    await runConfirmedSafeModeBackup(options);

    // Nothing was shared, so it does not ask whether the backup is stored safely.
    expect(shown.map((dialog) => dialog.title)).toEqual([
      CONFIRMATION_TITLE,
      SHARE_FAILED_TITLE,
      CONFIRMATION_TITLE,
    ]);
    expect(share).toHaveBeenCalledTimes(1);
  });

  it('shares again at once from the failure, then asks whether it is stored safely', async () => {
    const { options, shown, startBackup, share, reports } = optionsFor(
      SHAREABLE,
      'share-previous',
      'share-again',
      'share-again',
      'create-backup',
    );
    share
      .mockRejectedValueOnce(new TypeError('sharing not available'))
      .mockRejectedValueOnce(new RangeError('still not available'));

    await expect(runConfirmedSafeModeBackup(options)).resolves.toEqual({
      kind: 'ran',
      result: BACKUP_RESULT,
    });
    expect(share).toHaveBeenCalledTimes(3);
    expect(share.mock.calls.every(([zipPath]) => zipPath === PREVIOUS_ZIP)).toBe(true);
    expect(shown.map((dialog) => dialog.title)).toEqual([
      CONFIRMATION_TITLE,
      SHARE_FAILED_TITLE,
      SHARE_FAILED_TITLE,
      AFTER_SHARE_TITLE,
    ]);
    expect(reports.map((report) => report.name)).toEqual(['TypeError', 'RangeError']);
    expect(startBackup).toHaveBeenCalledTimes(1);
  });

  it('never shares a backup that could not be read', async () => {
    const { options, startBackup, share } = optionsFor(NOT_SHAREABLE, 'share-previous');

    await expect(runConfirmedSafeModeBackup(options)).resolves.toEqual({ kind: 'cancelled' });
    expect(share).not.toHaveBeenCalled();
    expect(startBackup).not.toHaveBeenCalled();
  });

  it('shares the older intact backup when the newest cannot be read, then asks again', async () => {
    const { options, shown, startBackup, share } = optionsFor(
      OLDER_SHAREABLE,
      'share-previous',
      'create-backup',
    );

    await expect(runConfirmedSafeModeBackup(options)).resolves.toEqual({
      kind: 'ran',
      result: BACKUP_RESULT,
    });
    expect(share).toHaveBeenCalledWith(OLDER_ZIP);
    expect(share).toHaveBeenCalledTimes(1);
    expect(shown.map((dialog) => dialog.title)).toEqual([CONFIRMATION_TITLE, AFTER_SHARE_TITLE]);
    expect(shown[1]?.message).toContain('Backup vom Sonntag, 1. November 2026 sicher abgelegt');
    expect(startBackup).toHaveBeenCalledTimes(1);
  });

  it('asks when it could not check for a previous backup', async () => {
    const { options, shown, startBackup } = optionsFor({ kind: 'unknown' }, 'create-backup');

    await expect(runConfirmedSafeModeBackup(options)).resolves.toMatchObject({ kind: 'ran' });
    expect(shown).toHaveLength(1);
    expect(startBackup).toHaveBeenCalledTimes(1);
  });

  it('starts nothing when asking fails', async () => {
    const { options, startBackup } = optionsFor(SHAREABLE);
    const failing: typeof options = { ...options, ask: () => Promise.reject(new Error('alert')) };

    await expect(runConfirmedSafeModeBackup(failing)).rejects.toThrow('alert');
    expect(startBackup).not.toHaveBeenCalled();
  });

  describe('on the device', () => {
    /** Options that look for the previous backup on `files`. */
    function deviceOptions(files: FakeLeftoverFiles, ...choices: string[]) {
      const setup = optionsFor({ kind: 'none' }, ...choices);
      const options: typeof setup.options = {
        ...setup.options,
        findPrevious: () => findPreviousManualBackup({ files, report: setup.options.report }),
      };
      return { ...setup, options };
    }

    it('deletes and writes nothing when the user cancels', async () => {
      const files = deviceWithPreviousBackup();
      const before = files.entries();
      const bytes = files.bytesOf(PREVIOUS_ZIP);
      const { options, startBackup } = deviceOptions(files, 'cancel');

      await expect(runConfirmedSafeModeBackup(options)).resolves.toEqual({ kind: 'cancelled' });
      expect(startBackup).not.toHaveBeenCalled();
      expect(files.entries()).toEqual(before);
      expect(files.bytesOf(PREVIOUS_ZIP)).toBe(bytes);
    });

    it('deletes and writes nothing when the user shares and then cancels', async () => {
      const files = deviceWithPreviousBackup();
      const before = files.entries();
      const bytes = files.bytesOf(PREVIOUS_ZIP);
      const { options, startBackup, share } = deviceOptions(files, 'share-previous', 'cancel');

      await expect(runConfirmedSafeModeBackup(options)).resolves.toEqual({ kind: 'cancelled' });
      expect(share).toHaveBeenCalledWith(PREVIOUS_ZIP);
      expect(startBackup).not.toHaveBeenCalled();
      expect(files.entries()).toEqual(before);
      expect(files.bytesOf(PREVIOUS_ZIP)).toBe(bytes);
    });

    // #124: the newest backup that goes cannot be read, an older one that goes too can.
    it('offers the older intact backup when the newest cannot be read', async () => {
      const files = deviceWithPreviousBackup();
      files.addFile(OLDER_ZIP, storedZip());
      files.failOn('readEnd', PREVIOUS_ZIP);
      const before = files.entries();
      const { options, shown, startBackup, share } = deviceOptions(
        files,
        'share-previous',
        'cancel',
      );

      await expect(runConfirmedSafeModeBackup(options)).resolves.toEqual({ kind: 'cancelled' });
      expect(shown[0]?.message).toContain('ein älteres vom Sonntag, 1. November 2026.');
      expect(share).toHaveBeenCalledWith(OLDER_ZIP);
      expect(startBackup).not.toHaveBeenCalled();
      expect(files.entries()).toEqual(before);
    });

    it('asks nothing on a device without a manual backup', async () => {
      const files = createFakeLeftoverFiles();
      files.addFile(LIVE_DATABASE, new Uint8Array([1, 2, 3]));
      const { options, shown, startBackup } = deviceOptions(files);

      await expect(runConfirmedSafeModeBackup(options)).resolves.toMatchObject({ kind: 'ran' });
      expect(shown).toEqual([]);
      expect(startBackup).toHaveBeenCalledTimes(1);
    });

    // The security review of PR #353: with storage full and a connection, safe mode shows only
    // the short storage text, which does not warn that a new backup replaces the previous one.
    // The flow gets no failure reason, so it asks for every reason; this case pins it.
    it('asks when storage is full, a connection exists and a finished manual backup exists', async () => {
      const files = deviceWithPreviousBackup();
      const { options, shown, startBackup } = deviceOptions(files, 'cancel');

      await expect(runConfirmedSafeModeBackup(options)).resolves.toEqual({ kind: 'cancelled' });
      expect(shown[0]?.message).toContain('Backup vom Dienstag, 1. Dezember 2026.');
      expect(startBackup).not.toHaveBeenCalled();
    });
  });
});
