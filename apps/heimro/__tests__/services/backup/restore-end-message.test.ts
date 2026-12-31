import { describe, expect, it } from '@jest/globals';

import { i18n } from '../../../i18n';
import { format } from '../../../i18n/format';
import type { BackupWarning } from '../../../services/backup/backup-service';
import { restoreEndMessage, type RestoreEnd } from '../../../services/backup/restore-end-message';
import type { RestoreCheckFailure } from '../../../services/backup/restore-swap';
import type { RestoreProtection } from '../../../services/backup/restore-to-marker';
import type { RestoreStopCause } from '../../../services/backup/run-restore';
import type {
  StartedDatabase,
  StartFailureReason,
} from '../../../services/database/start-database';

const FOLDER = '/documents/backups/manual/1700000000000';
const CLOSE_APP =
  'Heimro ganz schließen: die App-Übersicht öffnen und Heimro nach oben wegwischen.';
const NO_SAFETY_BACKUP = 'kein Sicherheits-Backup';
const FORMS =
  'Eingaben in offenen Formularen bleiben stehen, lassen sich aber nicht mehr speichern';
const OTHER_BACKUP = 'ein anderes Backup';

const ZIP: RestoreProtection = { missingFiles: 0, protectedFolders: [], warnings: [] };
const BY_FOLDER: RestoreProtection = { ...ZIP, missingFiles: null, protectedFolders: [FOLDER] };

/** The mapping reads only `status` of a start. */
const READY = { status: { kind: 'ready' } } as unknown as StartedDatabase;
const failedStart = (
  restartRequired: boolean,
  reason: StartFailureReason = 'unexpected',
): StartedDatabase => ({
  status: {
    kind: 'failed',
    reason,
    restartRequired,
    storageFull: false,
    bytesNeeded: null,
  },
  connection: null,
  dataFolder: 'ready',
});

type Restored = Extract<RestoreEnd, { readonly status: 'restored' }>;
type Undone = Extract<RestoreEnd, { readonly status: 'undone' }>;
type RestartRequired = Extract<RestoreEnd, { readonly status: 'restart-required' }>;

const restored = (change: Partial<Restored> = {}): Restored => ({
  status: 'restored',
  missingFiles: 0,
  started: READY,
  protection: ZIP,
  ...change,
});
const undone = (change: Partial<Undone> = {}): Undone => ({
  status: 'undone',
  check: null,
  started: READY,
  protection: ZIP,
  ...change,
});
const restart = (change: Partial<RestartRequired> = {}): RestartRequired => ({
  status: 'restart-required',
  cause: 'live-connection',
  restored: false,
  repairCanGoOn: false,
  protection: ZIP,
  ...change,
});
const DECLINED: RestoreEnd = {
  status: 'folder-fallback-declined',
  offer: { status: 'folder-fallback-offered', reason: 'no-handle' },
};

function show(end: RestoreEnd | null) {
  const { title, lines, actions } = restoreEndMessage(end, {
    t: i18n.t,
    formatNumber: format.number,
    formatMoment: (ms) => `Zeit ${ms}`,
  });
  return { title, text: lines.join('\n'), actions: actions.map(({ action }) => action) };
}

const count = (text: string, part: string): number => text.split(part).length - 1;

/** What the next start does after each cause; one without an entry fails the type check. */
const AFTER_RESTART: Readonly<Record<RestoreStopCause, string>> = {
  'check-connection': 'unchanged',
  'safety-backup-connection': 'unchanged',
  'earlier-restore': 'unchanged',
  'marker-may-exist': 'unchanged',
  unexpected: 'unclear',
  'live-connection': 'earlier-data',
  'R11-previous': 'earlier-data',
  'R11-staging': 'earlier-data',
  'R12-number': 'unclear',
  P1: 'unclear',
  P2: 'unclear',
  P3: 'unclear',
  'rollback-marker': 'earlier-data',
  'rollback-close': 'earlier-data',
  'rollback-failed': 'earlier-data',
  'rollback-previous': 'earlier-data',
  'rollback-cleanup': 'earlier-data',
  'undo-previous': 'earlier-data',
  'undo-marker': 'earlier-data',
  'undo-pending-zip': 'earlier-data',
  'undo-delete-staging': 'earlier-data',
  'start-refused': 'earlier-data',
};
const CAUSES = Object.keys(AFTER_RESTART) as RestoreStopCause[];

/** Whether another backup can help after each failed check. */
const CHECKS: Readonly<Record<RestoreCheckFailure, boolean>> = {
  'check-crashed': false,
  started: false,
  number: false,
  database: true,
  open: true,
  'quick-check': true,
  files: true,
};

const EVERY_END: readonly (readonly [string, RestoreEnd | null])[] = [
  ['restored', restored()],
  ['restored, not open', restored({ started: failedStart(false) })],
  ['restored by folder', restored({ protection: BY_FOLDER, missingFiles: 1 })],
  ['undone', undone()],
  ['undone, not open', undone({ started: failedStart(true), protection: BY_FOLDER })],
  ...(Object.keys(CHECKS) as RestoreCheckFailure[]).map(
    (check) => [`undone after ${check}`, undone({ check })] as const,
  ),
  ['cancelled', { status: 'cancelled' }],
  ['declined', DECLINED],
  ...CAUSES.flatMap((cause) => [
    [`${cause}`, restart({ cause, protection: BY_FOLDER })] as const,
    [`${cause}, final`, restart({ cause, restored: true, protection: BY_FOLDER })] as const,
  ]),
  ['unexpected before the marker', restart({ cause: 'unexpected', protection: null })],
  ['no result', null],
];

describe('restoreEndMessage', () => {
  it.each(EVERY_END)('has a title, a text and a button for: %s', (_, end) => {
    const { title, text, actions } = show(end);

    expect(title).not.toBe('');
    expect(text).not.toBe('');
    expect(actions.at(-1)).toBe('continue');
    expect(`${title}\n${text}`).not.toMatch(/[/{}]|restoreEnd|beschädigt|data\.|1700000000000/);
  });

  it('labels every button', () => {
    const { actions } = restoreEndMessage(null, {
      t: i18n.t,
      formatNumber: format.number,
      formatMoment: String,
    });

    expect(actions).toEqual([
      { action: 'retry', label: 'Erneut versuchen' },
      { action: 'contact-support', label: 'Support kontaktieren' },
      { action: 'continue', label: 'Weiter' },
    ]);
  });
});

describe('after "restored"', () => {
  it('says that the restored data is open, and what became of the data before', () => {
    const { title, text, actions } = show(restored());

    expect(title).toBe('Backup wiederhergestellt');
    expect(text).toContain('Heimro zeigt jetzt die Daten aus dem Backup.');
    expect(text).toContain('bleiben in einem Ordner auf diesem Gerät');
    expect(text).toContain('auf dem Backup-Bildschirm gelöscht');
    expect(text).toContain('endgültig gelöscht wurden');
    expect(text).not.toContain('fehl');
    expect(text).not.toContain(NO_SAFETY_BACKUP);
    expect(actions).toEqual(['continue']);
  });

  it('never says that data is shown that could not be opened', () => {
    const { title, text } = show(restored({ started: failedStart(false) }));

    expect(title).toBe('Backup wiederhergestellt, aber nicht geöffnet');
    expect(text).not.toContain('Heimro zeigt jetzt');
    expect(text).toContain('konnte sie nicht öffnen');
    expect(text).toContain('App nicht neu installieren');
  });

  it.each([
    [1, '1 Foto oder Dokument fehlt'],
    [1234, '1.234 Fotos oder Dokumente fehlen'],
  ])('names the files the backup missed: %d', (missingFiles, expected) => {
    expect(show(restored({ missingFiles })).text).toContain(expected);
  });

  it.each([
    [1, 'Im Sicherheits-Backup dieser bisherigen Daten fehlt 1 Foto oder Dokument'],
    [2, 'Im Sicherheits-Backup dieser bisherigen Daten fehlen 2 Fotos oder Dokumente'],
  ])('names the files the safety backup misses: %d', (missingFiles, expected) => {
    expect(show(restored({ protection: { ...ZIP, missingFiles } })).text).toContain(expected);
  });

  it('says exactly once after the folder fallback that there is no safety backup', () => {
    expect(count(show(restored({ protection: BY_FOLDER })).text, NO_SAFETY_BACKUP)).toBe(1);
  });
});

describe('the folder with the data before, while the restored data is not open', () => {
  const KEEP = 'Den Ordner erst löschen, wenn Heimro die Daten aus dem Backup geöffnet hat';
  const KEEP_ONLY_COPY =
    'Den Ordner deshalb erst löschen, wenn Heimro die Daten aus dem Backup geöffnet hat und die bisherigen Daten sicher nicht mehr gebraucht werden';
  const NOT_OPEN: readonly (readonly [string, (protection: RestoreProtection) => RestoreEnd])[] = [
    ['restored, not open', (protection) => restored({ started: failedStart(false), protection })],
    [
      'restored, restart needed',
      (protection) => restart({ cause: 'P1', restored: true, protection }),
    ],
  ];

  it.each(NOT_OPEN)('is kept until the data was opened: %s', (_, end) => {
    const { text } = show(end(ZIP));

    expect(text).toContain(KEEP);
    expect(count(text, 'erst löschen')).toBe(1);
  });

  it.each(NOT_OPEN)('is kept as well if the safety backup lacks files: %s', (_, end) => {
    const { text } = show(end({ ...ZIP, missingFiles: 2 }));

    expect(text).toContain(KEEP);
    expect(text).toContain('fehlen 2 Fotos oder Dokumente');
  });

  it.each(NOT_OPEN)('gets one advice only after the folder fallback: %s', (_, end) => {
    const { text } = show(end(BY_FOLDER));

    expect(count(text, NO_SAFETY_BACKUP)).toBe(1);
    expect(text).toContain(KEEP_ONLY_COPY);
    expect(count(text, 'erst löschen')).toBe(1);
  });

  it('is kept if nothing is known of a safety backup', () => {
    const end = restart({ cause: 'P1', restored: true, protection: null });

    expect(show(end).text).toContain(KEEP);
  });

  it.each([ZIP, BY_FOLDER])('is not tied to the opening once the data is open', (protection) => {
    expect(show(restored({ protection })).text).not.toContain('geöffnet hat');
  });
});

describe('warnings of the protection', () => {
  const notProtected = (takenAt: number | null): BackupWarning => ({
    step: 'protect-backups',
    code: 'error',
    takenAt,
  });
  const textOf = (...warnings: BackupWarning[]): string =>
    show(restored({ protection: { ...ZIP, warnings } })).text;

  it('names one backup that is not protected by its time', () => {
    expect(textOf(notProtected(5))).toContain('das selbst erstellte Backup vom Zeit 5 nicht');
  });

  it('counts several and names the newest', () => {
    const text = textOf(notProtected(5), notProtected(9), notProtected(7));

    expect(text).toContain('3 selbst erstellte Backups');
    expect(text).toContain('Das neueste davon ist vom Zeit 9.');
  });

  it('says once that none could be checked', () => {
    const text = textOf(notProtected(null));

    expect(text).toContain('nicht prüfen, welche selbst erstellten Backups');
    expect(text).not.toContain('Zeit');
  });

  it.each<BackupWarning>([
    { step: 'B9', code: 'error' },
    { step: 'sync-live-data', code: 'error' },
  ])('says nothing about $step (ADR-0020 §3)', (warning) => {
    expect(textOf(warning)).toBe(textOf());
  });

  it.each([
    ['undone', undone({ protection: { ...ZIP, warnings: [notProtected(5)] } })],
    ['restart-required', restart({ protection: { ...ZIP, warnings: [notProtected(5)] } })],
  ])('is told after %s as well', (_, end) => {
    expect(show(end).text).toContain('Zeit 5');
  });
});

describe('after "undone"', () => {
  it('says that the data before is back and offers to try again', () => {
    const { text, actions } = show(undone());

    expect(text).toContain('Es gilt der Stand von vor der Wiederherstellung');
    expect(text).not.toContain('Ordner');
    expect(actions).toEqual(['retry', 'contact-support', 'continue']);
  });

  it('never suggests another backup if a folder could not be renamed', () => {
    expect(show(undone({ check: null })).text).not.toContain(OTHER_BACKUP);
  });

  it.each(Object.entries(CHECKS) as [RestoreCheckFailure, boolean][])(
    'suggests another backup only if that can help: %s',
    (check, helps) => {
      expect(show(undone({ check })).text.includes(OTHER_BACKUP)).toBe(helps);
    },
  );

  it('says that the data did not open, and offers to try again where that can start', () => {
    const { text, actions } = show(undone({ started: failedStart(false) }));

    expect(text).toContain('konnte sie danach nicht öffnen');
    expect(actions).toEqual(['retry', 'contact-support', 'continue']);
  });

  // `beginRestore` refuses a new restore after each of these starts.
  describe.each([
    ['a restart is needed', failedStart(true)],
    ['the data folder looks unexpected', failedStart(false, 'data-folder-unexpected')],
    ['the repair has to run', failedStart(false, 'restore-recovery-failed')],
  ])('if %s', (_, started) => {
    it.each([null, ...(Object.keys(CHECKS) as RestoreCheckFailure[])])(
      'names the restart before a new restore, and no other backup: %s',
      (check) => {
        const { text, actions } = show(undone({ check, started }));

        expect(text).toContain('konnte sie danach nicht öffnen');
        expect(text).toContain(CLOSE_APP);
        expect(count(text, 'erneut starten')).toBe(1);
        expect(text.indexOf('erneut starten')).toBeGreaterThan(text.indexOf(CLOSE_APP));
        expect(text).not.toContain(OTHER_BACKUP);
        expect(actions).toEqual(['contact-support', 'continue']);
      },
    );
  });
});

describe('without any change', () => {
  it('says after a cancel that the data is unchanged', () => {
    const { title, text, actions } = show({ status: 'cancelled' });

    expect(title).toBe('Wiederherstellung abgebrochen');
    expect(text).toContain('Die Daten sind unverändert');
    expect(actions).toEqual(['continue']);
  });

  it('says without a "yes" to the folder why it ended and how to go on', () => {
    const { text, actions } = show(DECLINED);

    expect(text).toContain('Die Daten sind unverändert');
    expect(text).toContain(NO_SAFETY_BACKUP);
    expect(actions).toEqual(['retry', 'continue']);
  });

  it('has a way on if the restore ended without a result', () => {
    const { text } = show(null);

    expect(text).toContain('Die Daten sind unverändert');
    expect(text).toContain(CLOSE_APP);
  });
});

describe('after "restart-required"', () => {
  it.each(CAUSES)('says what is true after %s, and how to restart', (cause) => {
    const { text, actions } = show(restart({ cause }));
    const expected = AFTER_RESTART[cause];

    expect(text).toContain(CLOSE_APP);
    expect(text).toContain('Wiederherstellung erneut starten');
    expect(text.includes('bevor sich an den Daten etwas geändert hat')).toBe(
      expected === 'unchanged',
    );
    expect(text.includes(FORMS)).toBe(expected === 'unchanged');
    expect(text.includes('Die bisherigen Daten bleiben erhalten')).toBe(
      expected === 'earlier-data',
    );
    expect(text.includes('noch nicht sagen')).toBe(expected === 'unclear');
    expect(actions).toEqual(['continue']);
  });

  it('says for an unexpected error before the marker that nothing was changed', () => {
    const { text } = show(restart({ cause: 'unexpected', protection: null }));

    expect(text).toContain('bevor sich an den Daten etwas geändert hat');
    expect(text.indexOf(FORMS)).toBeLessThan(text.indexOf(CLOSE_APP));
  });

  it.each(CAUSES)('says after %s that the restored data is final once it is', (cause) => {
    const { title, text } = show(restart({ cause, restored: true, protection: BY_FOLDER }));

    expect(title).toBe('Backup wiederhergestellt: bitte Heimro neu starten');
    expect(text).toContain('Die Daten aus dem Backup gelten jetzt');
    expect(text).toContain(CLOSE_APP);
    expect(text).toContain('bleiben in einem Ordner auf diesem Gerät');
    expect(count(text, NO_SAFETY_BACKUP)).toBe(1);
    expect(text).not.toContain('erneut starten');
    expect(text).not.toContain(FORMS);
  });

  it('claims nothing about a safety backup it knows nothing of', () => {
    const { text } = show(restart({ cause: 'P1', restored: true, protection: null }));

    expect(text).not.toContain('Sicherheits-Backup');
  });
});

describe('a hanging check, on the backup screen', () => {
  it('also fits a restore that hangs after the data was exchanged', () => {
    const text = i18n.t('backup.unavailable.checkStuck');

    expect(text).toContain('Ein Backup oder eine Wiederherstellung reagiert nicht mehr');
    expect(text).not.toContain('unverändert');
    expect(text).toContain(CLOSE_APP);
  });

  // The next start decides by the number of the restore and checks no data (ADR-0055 §3).
  it.each(['backup.unavailable.checkStuck', 'shownRestore.stuck.message'] as const)(
    'claims no check of the data at the next start: %s',
    (key) => {
      expect(i18n.t(key)).toContain('dabei fest, welche Daten gelten');
      expect(i18n.t(key)).not.toContain('vollständig');
    },
  );
});
