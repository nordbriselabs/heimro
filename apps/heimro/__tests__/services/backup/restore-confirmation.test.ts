import { describe, expect, it, jest } from '@jest/globals';

import { momentOf } from '../../../features/backup/moment';
import { i18n } from '../../../i18n';
import { format } from '../../../i18n/format';
import type { BackupReport } from '../../../services/backup/backup-service';
import type { KeptManualBackups } from '../../../services/backup/kept-manual-backups';
import type { ListedBackup } from '../../../services/backup/listed-backup';
import {
  confirmRestore,
  type ConfirmRestoreOptions,
  type ListedToConfirm,
} from '../../../services/backup/restore-confirmation';
import { SafetyBackupCopyError } from '../../../services/backup/safety-backup-copy';
import type {
  SafetyBackupEntry,
  SafetyBackupList,
} from '../../../services/backup/safety-backup-list';
import { CheckStuckError } from '../../../services/backup/stuck-check';
import type { AskDialog, Dialog } from '../../../services/dialog';
import { keptBackupsOf } from '../../../test-support/kept-backups';

// The confirmation before a restore (#511). Synthetic data only.

// Noon UTC, so the date is 1 December 2026 in every time zone the tests may run in.
const MADE_AT = 1_796_126_400_000;
const MAY_HOLD_MISSING = 'Es kann Fotos oder Dokumente enthalten, die auf dem Gerät jetzt fehlen.';
const DELETED = 'ist dann gelöscht';
const DATE = '1. Dezember 2026';
const NO_DATE = 'Heimro kann nicht lesen, von wann es ist';
const RESTART = 'Heimro ganz schließen';

const ENTRY: SafetyBackupEntry = {
  backup: 'safety',
  date: { kind: 'data-from', at: MADE_AT },
  canShareAndRestore: true,
  sizeInBytes: 10,
  fingerprint: 'abc',
};
/** One that was set aside; a restore never deletes it. */
const KEPT: SafetyBackupEntry = {
  ...ENTRY,
  backup: { keptAt: MADE_AT },
  date: { kind: 'set-aside', at: MADE_AT },
};
const NOT_READABLE: SafetyBackupEntry = {
  ...ENTRY,
  date: null,
  canShareAndRestore: false,
  fingerprint: null,
};
const read = (...entries: SafetyBackupEntry[]): SafetyBackupList => ({ status: 'read', entries });

/** Confirms over `list`, answering the dialogs with `choices` in order. */
async function run(
  list: SafetyBackupList,
  choices: readonly string[],
  overrides: Partial<ConfirmRestoreOptions> = {},
) {
  const answers = [...choices];
  const shown: Dialog<string>[] = [];
  const ask: AskDialog = <Choice extends string>(dialog: Dialog<Choice>) => {
    shown.push(dialog);
    const answer = answers.shift();
    if (answer === undefined) throw new Error('test: no answer left');
    // Closing the dialog.
    if (answer === 'dismiss') return Promise.resolve(dialog.dismissChoice);
    const button = dialog.buttons.find(({ choice }) => choice === answer);
    if (button === undefined) throw new Error(`test: no button ${answer}`);
    return Promise.resolve(button.choice);
  };
  const share = jest.fn(() => Promise.resolve());
  const reports: BackupReport[] = [];
  const confirmed = await confirmRestore({
    source: 'other',
    listed: null,
    readSafetyBackups: () => Promise.resolve(list),
    ask,
    shareSafetyBackup: share,
    signal: { aborted: false },
    texts: {
      t: i18n.t,
      formatNumber: format.number,
      formatMoment: (ms) => momentOf(ms, i18n.t),
    },
    report: (entry) => reports.push(entry),
    ...overrides,
  });
  expect(answers).toEqual([]);
  return { confirmed, shown, share, reports };
}

const buttonsOf = (dialog: Dialog<string> | undefined) =>
  dialog?.buttons.map(({ label, style }) => [label, style]);
const textOf = (dialog: Dialog<string> | undefined): string => dialog?.message ?? '';

describe('the confirmation before a restore', () => {
  it.each([
    ['no safety backup', read()],
    ['only one that was set aside', read(KEPT)],
    ['an earlier safety backup', read(ENTRY, KEPT)],
    ['one that cannot be read', read(NOT_READABLE)],
    ['a folder that cannot be read', { status: 'unreadable' } as const],
  ])('says what is replaced and lost, and never preselects it: %s', async (_, list) => {
    const { shown } = await run(list, ['cancel']);

    const text = textOf(shown[0]);
    expect(text).toContain('Das Backup ersetzt die Daten, die jetzt in Heimro sind');
    expect(text).toContain('Vorher legt Heimro ein Sicherheits-Backup der jetzigen Daten an');
    expect(text).toContain(
      'Nicht gespeicherte Eingaben auf anderen Seiten gehen beim Ersetzen verloren',
    );
    expect(shown[0]?.dismissChoice).toBe('cancel');
    expect(buttonsOf(shown[0])?.slice(-2)).toEqual([
      ['Abbrechen', 'cancel'],
      ['Ersetzen', 'destructive'],
    ]);
  });

  it.each([
    ['cancel', false],
    ['dismiss', false],
    ['replace', true],
  ])('takes only "Ersetzen" for a yes: %s', async (choice, expected) => {
    expect((await run(read(), [choice])).confirmed).toBe(expected);
    expect((await run(read(ENTRY), [choice])).confirmed).toBe(expected);
  });

  it('names the earlier safety backup, that it goes and what it may hold, and offers it', async () => {
    const { shown } = await run(read(KEPT, ENTRY), ['cancel']);

    const text = textOf(shown[0]);
    expect(text).toContain(DATE);
    expect(text).toContain(DELETED);
    expect(text).toContain(MAY_HOLD_MISSING);
    expect(text).toContain('zuerst teilen und sicher ablegen');
    expect(text).toContain('Es ist nicht verschlüsselt: Wer die Datei hat, kann alles lesen.');
    expect(buttonsOf(shown[0])?.[0]).toEqual(['Sicherheits-Backup teilen', 'default']);
  });

  it.each([
    ['none', read()],
    ['only one that was set aside, which stays', read(KEPT)],
  ])('says nothing of an earlier one without one: %s', async (_, list) => {
    const { shown } = await run(list, ['cancel']);

    expect(textOf(shown[0])).not.toContain(MAY_HOLD_MISSING);
    expect(textOf(shown[0])).not.toContain(DELETED);
    expect(shown[0]?.buttons).toHaveLength(2);
  });

  it('says that the date cannot be read, and still offers to share an intact one', async () => {
    const { shown } = await run(read({ ...ENTRY, date: null }), ['cancel']);

    expect(textOf(shown[0])).toContain(NO_DATE);
    expect(textOf(shown[0])).not.toContain('2026');
    expect(shown[0]?.buttons).toHaveLength(3);
  });

  it('names a way to keep one that cannot be shared', async () => {
    const { shown } = await run(read(NOT_READABLE), ['cancel']);

    const text = textOf(shown[0]);
    expect(text).toContain(NO_DATE);
    expect(text).toContain(MAY_HOLD_MISSING);
    expect(text).toContain('Um es zu behalten, abbrechen');
    expect(text).toContain(RESTART);
    expect(shown[0]?.buttons).toHaveLength(2);
  });

  it('claims neither that there is one nor that there is none if it cannot be known', async () => {
    const { shown } = await run({ status: 'unreadable' }, ['cancel']);

    const text = textOf(shown[0]);
    expect(text).toContain('konnte nicht prüfen, ob');
    expect(text).toContain(DELETED);
    expect(text).toContain(MAY_HOLD_MISSING);
    expect(text).toContain(RESTART);
    expect(shown[0]?.buttons).toHaveLength(2);
  });

  // The question comes over a form in another tab, and here the user is asked to close the app (#766).
  it.each([
    ['cannot be shared', read(NOT_READABLE)],
    ['cannot be known', { status: 'unreadable' } as const],
  ])('warns of what closing the app loses before it asks for that: %s', async (_, list) => {
    const { shown } = await run(list, ['cancel']);

    const text = textOf(shown[0]);
    const warning = text.indexOf(i18n.t('restoreStart.unsavedInput'));
    expect(warning).toBeGreaterThan(-1);
    expect(text.indexOf(RESTART)).toBeGreaterThan(warning);
  });

  it.each([read(), read(ENTRY)])('says nothing of closing the app otherwise', async (list) => {
    const { shown } = await run(list, ['cancel']);

    expect(textOf(shown[0])).not.toContain('beim Schließen von Heimro');
    expect(textOf(shown[0])).not.toContain(RESTART);
  });

  it.each([
    ['listed', read(ENTRY), true],
    ['not listed', { status: 'unreadable' } as const, false],
  ])('says that the safety backup stays if it is the one restored: %s', async (_, list, dated) => {
    const { shown } = await run(list, ['replace'], { source: 'safety-zip' });

    const text = textOf(shown[0]);
    expect(text.includes(DATE)).toBe(dated);
    expect(text).toContain('Es bleibt danach auf diesem Gerät');
    expect(text).not.toContain(DELETED);
    expect(shown[0]?.buttons).toHaveLength(2);
  });
});

describe('before restoring a backup of the lists (#517)', () => {
  const DAY = 86_400_000;
  const LATER =
    /ein Backup mit einem späteren Datum[.] Änderungen nach dem .*1[.] Dezember 2026.* fehlen/;
  const UNKNOWN = /nicht sicher sagen, von wann die Daten in diesem Backup sind/;
  const manual = (...times: number[]) =>
    keptBackupsOf(times.map((takenAt) => ({ takenAt, shareablePath: `/${takenAt}.zip` })));
  const MANUAL: ListedBackup = { kind: 'manual', takenAt: MADE_AT, zipPath: '/secret/1.zip' };
  const SAFETY: ListedBackup = { kind: 'safety', entry: ENTRY };
  const SET_ASIDE: ListedBackup = { kind: 'safety', entry: KEPT };
  const UNDATED: ListedBackup = { kind: 'safety', entry: { ...ENTRY, date: null } };
  const later = (entry: SafetyBackupEntry): SafetyBackupEntry => ({
    ...entry,
    date: { kind: entry.date?.kind ?? 'data-from', at: MADE_AT + DAY },
  });

  it.each<[string, ListedBackup, KeptManualBackups, SafetyBackupList, RegExp | null]>([
    ['a later manual one', MANUAL, manual(MADE_AT + DAY, MADE_AT), read(), LATER],
    ['a later safety backup', MANUAL, manual(MADE_AT), read(later(ENTRY)), LATER],
    ['one set aside later', MANUAL, manual(MADE_AT), read(later(KEPT)), LATER],
    ['only earlier ones', MANUAL, manual(MADE_AT, MADE_AT - DAY), read(ENTRY), null],
    ['one without a date', MANUAL, manual(MADE_AT), read(NOT_READABLE), null],
    ['only itself', MANUAL, manual(MADE_AT), read(), null],
    ['lists that cannot be read', MANUAL, { status: 'unreadable' }, { status: 'unreadable' }, null],
    ['safety.zip and a later manual one', SAFETY, manual(MADE_AT + DAY), read(ENTRY), LATER],
    ['only safety.zip itself', SAFETY, manual(), read(ENTRY), null],
    // The date in its name is not that of its data.
    ['one set aside and an earlier one', SET_ASIDE, manual(MADE_AT - DAY), read(KEPT), UNKNOWN],
    ['only the one set aside', SET_ASIDE, manual(), read(KEPT), null],
    ['safety.zip without a date', UNDATED, manual(MADE_AT - DAY), read(ENTRY), UNKNOWN],
    [
      'a manual one with an impossible date',
      { kind: 'manual', takenAt: Number.MAX_SAFE_INTEGER, zipPath: '/x.zip' },
      manual(Number.MAX_SAFE_INTEGER, MADE_AT),
      read(),
      UNKNOWN,
    ],
  ])('says whether the lists have a later one: %s', async (_, backup, kept, list, expected) => {
    const { shown } = await run(list, ['cancel'], {
      listed: { backup, nameIn: () => 'Name', readKeptBackups: () => Promise.resolve(kept) },
    });

    const text = textOf(shown[0]);
    expect([LATER, UNKNOWN].filter((hint) => hint.test(text))).toEqual(
      expected === null ? [] : [expected],
    );
    expect(text).toContain('Das Backup ersetzt die Daten, die jetzt in Heimro sind');
    expect(text).not.toContain('secret');
  });

  // Who tapped the wrong one sees it, also without a later one (#723).
  it.each<[string, ListedBackup, boolean]>([
    ['a manual one', MANUAL, false],
    ['safety.zip', SAFETY, false],
    ['safety.zip without a date', UNDATED, false],
    ['one set aside, whose date is not that of its data', SET_ASIDE, true],
  ])('names the chosen one in every question with "Ersetzen": %s', async (_, backup, hasNote) => {
    const list = read(ENTRY, KEPT);
    const nameIn = jest.fn<ListedToConfirm['nameIn']>(() => 'Name in der Liste');
    const { shown } = await run(list, ['share', 'cancel'], {
      listed: { backup, nameIn, readKeptBackups: () => Promise.resolve(manual()) },
    });

    expect(nameIn).toHaveBeenCalledWith(list);
    expect(shown).toHaveLength(2);
    for (const dialog of shown) {
      expect(textOf(dialog)).toContain('Ausgewählt ist: Name in der Liste.');
      expect(textOf(dialog).includes('Die Daten darin können älter sein.')).toBe(hasNote);
    }
  });

  it('names none for a picked file', async () => {
    const { shown } = await run(read(), ['cancel']);

    expect(textOf(shown[0])).not.toContain('Ausgewählt ist');
  });
});

describe('sharing the earlier safety backup first', () => {
  it('is no yes: it asks whether the backup arrived, and shares again', async () => {
    const { confirmed, shown, share } = await run(read(ENTRY), ['share', 'share', 'replace']);

    expect(confirmed).toBe(true);
    expect(share).toHaveBeenCalledTimes(2);
    expect(shown.map(({ title }) => title)).toEqual([
      'Daten in Heimro ersetzen?',
      'Sicherheits-Backup sicher abgelegt?',
      'Sicherheits-Backup sicher abgelegt?',
    ]);
    expect(textOf(shown[1])).toContain('Nicht gespeicherte Eingaben');
    expect(textOf(shown[1])).toContain('ist das alte auf diesem Gerät gelöscht');
    expect(shown[1]?.dismissChoice).toBe('cancel');
    expect(buttonsOf(shown[1])).toEqual([
      ['Erneut teilen', 'default'],
      ['Abbrechen', 'cancel'],
      ['Ersetzen', 'destructive'],
    ]);
  });

  it.each([
    [
      new SafetyBackupCopyError({
        code: 'insufficient-storage',
        bytesNeeded: 1_234_000_001,
        bytesAvailable: 1,
      }),
      'mindestens 1.235 MB',
    ],
    [new SafetyBackupCopyError({ code: 'copy-failed' }), 'keine vollständige Kopie'],
    [new SafetyBackupCopyError({ code: 'not-as-shown' }), 'vielleicht ein anderes'],
    [new Error('/secret/path'), 'konnte das Teilen nicht öffnen'],
  ])('explains a failure and goes back to the question: %s', async (error, expected) => {
    const share = jest.fn(() => Promise.reject(error));
    const { confirmed, shown, reports } = await run(
      read(ENTRY),
      ['share', 'share-again', 'dismiss', 'dismiss'],
      { shareSafetyBackup: share },
    );

    expect(confirmed).toBe(false);
    expect(share).toHaveBeenCalledTimes(2);
    expect(shown.map(({ title }) => title)).toEqual([
      'Daten in Heimro ersetzen?',
      'Sicherheits-Backup nicht geteilt',
      'Sicherheits-Backup nicht geteilt',
      'Daten in Heimro ersetzen?',
    ]);
    expect(textOf(shown[1])).toContain(expected);
    expect(reports).toHaveLength(2);
    expect(JSON.stringify([shown, reports])).not.toContain('secret');
  });

  // Only closing the app helps then, so never "Erneut teilen" (#709, #516).
  it('only leads back to the question while a backup or restore hangs', async () => {
    const { confirmed, shown, reports } = await run(read(ENTRY), ['share', 'back', 'cancel'], {
      shareSafetyBackup: () => Promise.reject(new CheckStuckError()),
    });

    expect(confirmed).toBe(false);
    expect(textOf(shown[1])).toContain(`${RESTART}: die App-Übersicht öffnen`);
    expect(buttonsOf(shown[1])).toEqual([['Zurück', 'cancel']]);
    expect(shown[1]?.dismissChoice).toBe('back');
    expect(shown[2]?.title).toBe('Daten in Heimro ersetzen?');
    expect(reports).toHaveLength(1);
  });

  it('asks nothing more once the user left the screen', async () => {
    for (const rejects of [false, true]) {
      const signal = { aborted: false };
      const { confirmed, shown } = await run(read(ENTRY), ['share'], {
        signal,
        shareSafetyBackup: () => {
          signal.aborted = true;
          return rejects ? Promise.reject(new Error('test')) : Promise.resolve();
        },
      });

      expect(confirmed).toBe(false);
      expect(shown).toHaveLength(1);
    }
  });

  it.each([read(), read(ENTRY)])('does not ask at all if the user left before', async (list) => {
    const { confirmed, shown } = await run(list, [], { signal: { aborted: true } });

    expect(confirmed).toBe(false);
    expect(shown).toEqual([]);
  });

  it('takes no yes, nor shares again, after the user left the screen', async () => {
    const leaving = (choice: string) => {
      const signal = { aborted: false };
      const ask: AskDialog = (dialog) => {
        const button = dialog.buttons.find((shown) => shown.choice === choice);
        // The message about the failed share comes after the first "share".
        if (choice !== 'share-again' || button !== undefined) signal.aborted = true;
        return Promise.resolve((button ?? dialog.buttons[0])?.choice ?? dialog.dismissChoice);
      };
      return { signal, ask };
    };
    for (const list of [read(), read(ENTRY)]) {
      expect((await run(list, [], leaving('replace'))).confirmed).toBe(false);
    }

    const shareSafetyBackup = jest.fn(() => Promise.reject(new Error('test')));
    const { confirmed } = await run(read(ENTRY), [], {
      ...leaving('share-again'),
      shareSafetyBackup,
    });

    expect(confirmed).toBe(false);
    expect(shareSafetyBackup).toHaveBeenCalledTimes(1);
  });
});
