import { describe, expect, it } from '@jest/globals';
import type { BackupCorruptedReason } from '@nordbrise/home-core';

import { i18n } from '../../../i18n';
import { format } from '../../../i18n/format';
import { MARKER_NOT_WRITTEN } from '../../../services/backup/restore-commit';
import {
  countRestoreFailure,
  restoreFailureMessage,
  type FailedRestore,
  type RestoreFailureAction,
} from '../../../services/backup/restore-failure-message';
import type { RestorePreparationFailure } from '../../../services/backup/restore-preparation';
import type { RestoreStagingSource } from '../../../services/backup/restore-staging';
import type { RestoreFailure } from '../../../services/backup/restore-to-marker';
import { SUPPORT_DATA_STATES } from '../../../services/backup/support-data';

const UNTOUCHED =
  'An den Daten in Heimro und an der gewählten Datei hat dieser Versuch nichts geändert.';
const CLOSE_APP = 'Heimro ganz schließen';
const NO_PROMISE = 'kann ein Neustart von Heimro helfen, sicher ist das aber nicht';
const FREE_STORAGE = 'zuerst Speicher freigeben';
const WAYS_OUT: readonly RestoreFailureAction[] = [
  'share-backups',
  'share-support-data',
  'contact-support',
];

type Code = RestoreFailure['failure']['code'];
type SafetyFailed = Extract<RestoreFailure, { readonly step: 'R8' }>;

const before = (failure: RestorePreparationFailure): RestoreFailure => ({
  step: 'R1-R7',
  failure,
});
const safety = (
  failure: SafetyFailed['failure'],
  change: Partial<SafetyFailed> = {},
): RestoreFailure => ({ step: 'R8', failure, unreadable: null, restartFirst: false, ...change });

const staging = (source: RestoreStagingSource): RestoreFailure =>
  before({ code: 'restore-staging-failed', step: 'R2', source });
const check = (resultCode: 'SQLITE_IOERR' | 'SQLITE_CANTOPEN' | 'SQLITE_BUSY' | null) =>
  before({ code: 'restore-check-failed', step: 'R4', reason: 'error', resultCode });
const snapshotError = (
  resultCode: 'SQLITE_IOERR' | 'SQLITE_CANTOPEN' | 'SQLITE_BUSY' | null,
  change?: Partial<SafetyFailed>,
) => safety({ code: 'snapshot-failed', step: 'B2', reason: 'error', resultCode }, change);
const corrupted = (reason: BackupCorruptedReason) => before({ code: 'backup-corrupted', reason });
const newer = (appVersion: string | null) =>
  before({ code: 'backup-newer', formatVersion: 2, schemaVersion: null, appVersion });
const tooLarge = (cap: 'entries' | 'missing-files' | 'manifest-bytes') =>
  safety({ code: 'backup-too-large', cap, actual: 100_002, limit: 100_000 });
const storage = (bytesAvailable: number | null) =>
  before({ code: 'insufficient-storage', bytesNeeded: 1_234_000_001, bytesAvailable });

const MIGRATION = before({
  code: 'backup-migration-failed',
  schemaVersion: 3,
  failedVersion: null,
});
const NOT_RECOGNIZED = before({ code: 'backup-not-recognized' });
const MARKER: RestoreFailure = {
  step: 'R9',
  failure: MARKER_NOT_WRITTEN,
  protection: { missingFiles: 0, protectedFolders: ['/documents/backups/manual/1'], warnings: [] },
};
const DAMAGED = safety({
  code: 'snapshot-damaged',
  check: 'integrity',
  table: 'photo',
  column: 'room_id',
  count: 1,
});
const TIMEOUT = safety({ code: 'snapshot-failed', step: 'B3', reason: 'timeout' });
const REOPEN_FULL = safety({
  code: 'snapshot-failed',
  step: 'B2',
  reason: 'storage-full',
  bytesNeeded: 200_000_000,
});
const B5_FULL = safety({
  code: 'insufficient-storage',
  bytesNeeded: 300_000_000,
  bytesAvailable: 250_000_000,
});
const RESTART_FIRST = snapshotError(null, {
  unreadable: { kind: 'open', bytesAvailable: 1e9 },
  restartFirst: true,
});

const REASONS: Readonly<Record<BackupCorruptedReason, true>> = {
  container: true,
  manifest: true,
  path: true,
  size: true,
  hash: true,
  header: true,
  schema: true,
  integrity: true,
  history: true,
  'storage-type': true,
  'foreign-key': true,
  enum: true,
  json: true,
  'file-reference': true,
  timeout: true,
  open: true,
  setup: true,
};
const CORRUPTED = (Object.keys(REASONS) as BackupCorruptedReason[]).map(corrupted);

/** Every code; one without an entry fails the type check. */
const BY_CODE: Readonly<Record<Code, readonly RestoreFailure[]>> = {
  'backup-not-recognized': [NOT_RECOGNIZED],
  'backup-corrupted': CORRUPTED,
  'backup-newer': [newer('1.4.0'), newer(null)],
  'backup-migration-failed': [MIGRATION],
  'insufficient-storage': [storage(1), storage(null), B5_FULL],
  'restore-check-failed': [
    check(null),
    check('SQLITE_IOERR'),
    before({ code: 'restore-check-failed', step: 'R7', reason: 'not-closed', resultCode: null }),
  ],
  'restore-staging-failed': [
    staging('picked-file'),
    staging('staging'),
    staging('free-storage'),
    staging('internal'),
  ],
  'backup-too-large': [
    tooLarge('entries'),
    tooLarge('missing-files'),
    tooLarge('manifest-bytes'),
    before({ code: 'backup-too-large', cap: 'entries', actual: 2, limit: 1 }),
  ],
  'snapshot-damaged': [DAMAGED],
  'snapshot-failed': [
    snapshotError(null),
    snapshotError('SQLITE_CANTOPEN'),
    snapshotError(null, { unreadable: { kind: 'stored-files', bytesAvailable: null } }),
    RESTART_FIRST,
    TIMEOUT,
    REOPEN_FULL,
    safety({ code: 'snapshot-failed', step: 'B2', reason: 'target-exists' }),
    safety({ code: 'snapshot-failed', step: 'B4', reason: 'not-closed' }),
  ],
  'archive-failed': [
    safety({ code: 'archive-failed', step: 'B7', reason: 'error' }),
    safety({ code: 'archive-failed', step: 'B6', reason: 'file-changed' }),
  ],
  restoreMarkerWriteFailed: [MARKER],
};
const ALL = Object.values(BY_CODE).flat();
const EVERY_MESSAGE = ALL.flatMap((failure) =>
  [1, 2].flatMap((times) =>
    [true, false].map((isDataOpen) => {
      const { code } = failure.failure;
      const name = `${JSON.stringify(failure)}, ${times}, ${isDataOpen}`;
      return [name, { code, ...show(failure, times, isDataOpen) }] as const;
    }),
  ),
);

function show(
  failed: RestoreFailure,
  times = 1,
  isDataOpen = true,
  isListed = false,
  withoutData = false,
) {
  const { title, lines, actions } = restoreFailureMessage(
    failed,
    { count: { code: failed.failure.code, times }, isDataOpen, isListed, withoutData },
    { t: i18n.t, formatNumber: format.number },
  );
  return { title, text: lines.join('\n'), actions: actions.map(({ action }) => action) };
}

describe('restoreFailureMessage', () => {
  it.each(EVERY_MESSAGE)('is complete and holds no internals: %s', (_, message) => {
    const { title, text, actions } = message;

    expect(title).toBe('Nicht wiederhergestellt');
    expect(text).toContain(UNTOUCHED);
    expect(actions.at(-1)).toBe('continue');
    expect(actions.length).toBeGreaterThan(1);
    expect(new Set(actions).size).toBe(actions.length);
    expect(text).not.toMatch(/[/{}]|restoreFailure|restoreStart|restoreEnd|SQLITE|room_id/);
  });

  it.each(EVERY_MESSAGE)('names a step exactly if it has the button: %s', (_, message) => {
    const { text, actions } = message;
    const has = (action: RestoreFailureAction) => actions.includes(action);

    expect(/erneut versuchen/i.test(text)).toBe(has('retry'));
    expect(/den Support kontaktieren/i.test(text)).toBe(has('contact-support'));
    expect(text.includes('Papierkorb leeren')).toBe(has('empty-trash'));
    expect(/Fotos in der Galerie/.test(text)).toBe(has('manage-storage'));
    expect(/Heimro aktualisieren|ein Update für Heimro/.test(text)).toBe(has('update-app'));
    expect(/Datei erneut wählen/.test(text)).toBe(has('pick-again'));
    expect(/andere Datei wählen/i.test(text)).toBe(has('pick-other-file'));
    if (has('pick-other-copy')) expect(text).toMatch(/eine andere Kopie des Backups/i);
  });

  it.each(EVERY_MESSAGE)('calls no backup damaged for sure: %s', (_, { code, text }) => {
    if (code === 'backup-corrupted') {
      expect(text).toMatch(/Vielleicht ist es beschädigt|vielleicht ist das Backup beschädigt/);
      expect(text).toContain('Die Datei auf jeden Fall behalten');
    } else {
      expect(text).not.toMatch(/beschädigt|defekt/);
    }
  });

  it.each(EVERY_MESSAGE)('never advises to delete the file or the app: %s', (_, { text }) => {
    const advice = text
      .replaceAll('Die App nicht löschen und nicht neu installieren', '')
      .replaceAll('auch nicht ihre Daten in den Einstellungen des Geräts löschen', '')
      .replaceAll('Apps löschen', '')
      .replaceAll('Heimro nicht löschen', '')
      .replaceAll('beiseitegelegte Daten und Backups löschen, aber nur, was sicher nicht', '');

    expect(advice).not.toMatch(/löschen|deinstallieren/);
  });

  it('offers support data only for a state it may carry', () => {
    const codes = EVERY_MESSAGE.flatMap(([, { code, actions }]) =>
      actions.includes('share-support-data') ? [code] : [],
    );

    expect(SUPPORT_DATA_STATES).toEqual(expect.arrayContaining(codes));
  });

  it('labels every button', () => {
    const { actions } = restoreFailureMessage(
      staging('picked-file'),
      {
        count: { code: 'restore-staging-failed', times: 2 },
        isDataOpen: true,
        isListed: false,
        withoutData: false,
      },
      { t: i18n.t, formatNumber: format.number },
    );

    expect(actions.map(({ label }) => label)).toEqual([
      'Andere Kopie wählen',
      'Erneut versuchen',
      'Backups teilen',
      'Daten für den Support teilen',
      'Support kontaktieren',
      'Weiter',
    ]);
  });
});

describe('the order of the buttons at the first and at a later failure', () => {
  const COPY_FIRST = ['pick-other-copy', 'retry', ...WAYS_OUT];
  const DEVICE_AGAIN = ['retry', ...WAYS_OUT, 'pick-other-copy'];
  const NEWER = ['update-app', 'pick-other-file', 'contact-support'];

  it.each<[string, RestoreFailure, readonly string[], readonly string[]]>([
    ['picked-file', staging('picked-file'), ['pick-again', 'retry'], COPY_FIRST],
    ['staging', staging('staging'), ['retry'], DEVICE_AGAIN],
    ['free-storage', staging('free-storage'), ['retry'], DEVICE_AGAIN],
    ['internal', staging('internal'), ['retry'], DEVICE_AGAIN],
    ['check', check(null), ['retry'], COPY_FIRST],
    [
      'corrupted',
      corrupted('hash'),
      ['retry', 'pick-other-copy'],
      ['pick-other-copy', 'retry', 'contact-support'],
    ],
    [
      'migration',
      MIGRATION,
      ['update-app', 'retry', 'contact-support'],
      ['pick-other-copy', 'update-app', 'retry', 'contact-support'],
    ],
    ['not recognized', NOT_RECOGNIZED, ['pick-other-file'], ['pick-other-file']],
    ['newer', newer(null), NEWER, NEWER],
    ['marker', MARKER, ['retry'], ['retry', 'contact-support']],
  ])('%s', (_, failure, first, again) => {
    expect(show(failure, 1).actions).toEqual([...first, 'continue']);
    expect(show(failure, 2).actions).toEqual([...again, 'continue']);
    expect(show(failure, 3)).toEqual(show(failure, 2));
  });

  // The file dialog does not show the lists (#723).
  it('leads back to the list if a backup of the lists could not be read', () => {
    const first = show(staging('picked-file'), 1, true, true);
    const again = show(staging('picked-file'), 2, true, true);

    expect(first.actions).toEqual(['pick-from-list', 'retry', 'continue']);
    expect(again.actions).toEqual(['pick-from-list', 'retry', ...WAYS_OUT, 'continue']);
    for (const { text } of [first, again]) {
      expect(text).toContain('Heimro konnte das gewählte Backup nicht lesen.');
      expect(text).toMatch(/In der Liste nachsehen.*erneut versuchen/is);
      expect(text).not.toMatch(/Datei erneut wählen|konnte die gewählte Datei/);
    }
  });

  it('is the same for a backup of the lists after every other failure', () => {
    for (const failure of ALL.filter((other) => other !== BY_CODE['restore-staging-failed'][0])) {
      for (const times of [1, 2]) {
        expect(show(failure, times, true, true)).toEqual(show(failure, times));
      }
    }
  });

  it('names the version of a newer app only if it is known', () => {
    expect(show(newer('1.4.0')).text).toContain('Version von Heimro (1.4.0)');
    expect(show(newer(null)).text).not.toContain('(');
  });
});

describe('too little storage', () => {
  it.each<[string, RestoreFailure, string]>([
    ['at R1', storage(1), '1.235 MB'],
    ['during the check', storage(null), '1.235 MB'],
    ['in the safety backup', B5_FULL, '300 MB'],
    ['at the reopening, with the reserve only', REOPEN_FULL, '200 MB'],
  ])('says "at least" and names the backup screen: %s', (_, failure, megabytes) => {
    for (const times of [1, 2]) {
      const { text, actions } = show(failure, times);

      expect(text).toMatch(new RegExp(`mindestens ${megabytes}`, 'i'));
      expect(text).toContain('auf dem Backup-Bildschirm beiseitegelegte Daten und Backups löschen');
      expect(text).toContain('nur, was sicher nicht mehr gebraucht wird');
      expect(text).toContain('Das gewählte Backup behalten');
      expect(text).toContain('Die App nicht löschen und nicht neu installieren');
      expect(actions).toEqual(['manage-storage', 'delete-previous-backup', 'retry', 'continue']);
    }
  });

  // #726: each backup and each folder set aside may hold the last copy of the data.
  it.each([storage(1), storage(null)])(
    'never advises to delete one without data: %j',
    (failure) => {
      for (const times of [1, 2]) {
        const { text, actions } = show(failure, times, false, false, true);

        expect(text).toMatch(/mindestens 1[.]235 MB/i);
        expect(text).toContain('Fotos in der Galerie oder nicht mehr benötigte Apps löschen');
        expect(text).toMatch(/Die beiseitegelegten Daten und die Backups .* nicht löschen/);
        expect(text).not.toMatch(/Daten und Backups löschen|nicht mehr gebraucht/);
        expect(text).toContain('Die App nicht löschen und nicht neu installieren');
        expect(actions).toEqual(['manage-storage', 'retry', 'continue']);
      }
    },
  );

  it('is the only failure with another message without data', () => {
    for (const failure of ALL.filter(({ failure: { code } }) => code !== 'insufficient-storage')) {
      expect(show(failure, 1, false, false, true)).toEqual(show(failure, 1, false));
    }
  });

  it('says that storage ran out if enough was free at first', () => {
    const ranOut = 'Während der Wiederherstellung wurde der Speicher auf dem Gerät knapp';

    expect(show(storage(1)).text).not.toContain(ranOut);
    for (const failure of [storage(null), B5_FULL, REOPEN_FULL]) {
      expect(show(failure).text).toContain(ranOut);
    }
  });

  it.each<[string, RestoreFailure]>([
    ['check, SQLITE_IOERR', check('SQLITE_IOERR')],
    ['check, SQLITE_CANTOPEN', check('SQLITE_CANTOPEN')],
    ['safety backup, SQLITE_IOERR', snapshotError('SQLITE_IOERR')],
    ['safety backup, SQLITE_CANTOPEN', snapshotError('SQLITE_CANTOPEN')],
    [
      'before a restart',
      snapshotError('SQLITE_IOERR', {
        unreadable: { kind: 'setup:SQLITE_IOERR', bytesAvailable: 1e9 },
        restartFirst: true,
      }),
    ],
  ])('names freeing storage as one thing to try: %s', (_, failure) => {
    const { text, actions } = show(failure);

    expect(text).toContain(FREE_STORAGE);
    expect(actions).toContain('manage-storage');
  });

  it('does not for another code', () => {
    expect(show(check('SQLITE_BUSY')).text).not.toContain(FREE_STORAGE);
    expect(show(snapshotError('SQLITE_BUSY')).text).not.toContain(FREE_STORAGE);
  });
});

describe('a safety backup that failed (R8)', () => {
  const SAFETY = ALL.filter(({ step }) => step === 'R8').map(
    (failure) => [JSON.stringify(failure), failure] as const,
  );

  it.each(SAFETY)('says what failed, clears the backup and warns: %s', (_, failure) => {
    for (const isOpen of [true, false]) {
      const { text, actions } = show(failure, 2, isOpen);

      expect(text).toContain('sichert Heimro die jetzigen Daten. Das hat nicht geklappt');
      expect(text).toContain('Mit dem Backup selbst hat das nichts zu tun');
      expect(text).toContain('Die App nicht löschen und nicht neu installieren');
      expect(actions).not.toContain('pick-other-copy');
    }
  });

  it('asks for a restart at once if that leads to the offer', () => {
    const { text, actions } = show(RESTART_FIRST);

    expect(text).toContain('Die jetzigen Daten ließen sich auf diesem Gerät nicht öffnen');
    const warning = text.indexOf('gehen beim Schließen von Heimro verloren, vielleicht auch ein');
    expect(warning).toBeGreaterThan(-1);
    expect(warning).toBeLessThan(text.indexOf(CLOSE_APP));
    expect(text.indexOf(CLOSE_APP)).toBeLessThan(
      text.indexOf('mit demselben Backup erneut starten'),
    );
    expect(text).not.toContain(NO_PROMISE);
    expect(actions).toEqual([...WAYS_OUT, 'continue']);
  });

  it('promises nothing of a restart if it leads to no offer', () => {
    const { text, actions } = show(
      snapshotError(null, { unreadable: { kind: 'stored-files', bytesAvailable: 1 } }),
    );

    expect(text).toContain('Mindestens ein Foto oder Dokument');
    expect(text).toContain(NO_PROMISE);
    expect(text).toContain(FREE_STORAGE);
    expect(text).not.toContain('als Ordner');
    expect(actions).toEqual(['retry', 'manage-storage', ...WAYS_OUT, 'continue']);
  });

  it('offers the ways out at once, but not after a timeout', () => {
    expect(show(DAMAGED).actions).toEqual(['retry', ...WAYS_OUT, 'continue']);
    expect(show(TIMEOUT).actions).toEqual(['retry', 'continue']);
  });

  it('leads to the trash only while the data is open', () => {
    const open = show(tooLarge('entries'));
    const closed = show(tooLarge('entries'), 1, false);

    expect(open.text).toContain('Heimro hat 100.001 Fotos und Dokumente gespeichert');
    expect(open.actions).toEqual(['empty-trash', 'retry', ...WAYS_OUT, 'continue']);
    expect(closed.text).toContain('zu umfangreich für ein Backup');
    expect(closed.actions).toEqual([...WAYS_OUT, 'continue']);
  });

  it.each([
    ['entries', 'zu umfangreich für ein Backup', 'fehlen'],
    ['manifest-bytes', 'zu umfangreich für ein Backup', 'fehlen'],
    ['missing-files', 'fehlen auf diesem Gerät zu viele Dateien', 'umfangreich'],
  ] as const)('names the true reason without open data: %s', (cap, reason, otherReason) => {
    const { text, actions } = show(tooLarge(cap), 1, false);

    expect(text).toContain(reason);
    expect(text).not.toContain(otherReason);
    expect(actions).toEqual([...WAYS_OUT, 'continue']);
  });
});

describe('what the user must not give up', () => {
  const KEEP_APP = 'Die App nicht löschen und nicht neu installieren';

  it('asks to keep a file that was not recognized', () => {
    for (const times of [1, 2]) {
      expect(show(NOT_RECOGNIZED, times).text).toContain(
        'Die bisher gewählte Datei behalten, falls sie doch ein Backup ist',
      );
    }
  });

  it.each<[string, RestoreFailure]>([
    ['staging', staging('staging')],
    ['free-storage', staging('free-storage')],
    ['internal', staging('internal')],
    ['check', check(null)],
    ['check with the hint on storage', check('SQLITE_IOERR')],
    ['marker', MARKER],
  ])('warns against deleting the app from the second failure on: %s', (_, failure) => {
    expect(show(failure, 1).text).not.toContain(KEEP_APP);
    for (const times of [2, 3]) {
      expect(show(failure, times).text.split('\n').at(-1)).toContain(KEEP_APP);
    }
  });
});

describe('countRestoreFailure', () => {
  const failed = (failure: RestoreFailure): FailedRestore => ({ status: 'failed', ...failure });

  it('counts the same code in a row, whatever its step and source', () => {
    const first = countRestoreFailure(null, failed(staging('staging')));
    const second = countRestoreFailure(first, failed(staging('picked-file')));
    const third = countRestoreFailure(second, failed(staging('internal')));

    expect([first?.times, second?.times, third?.times]).toEqual([1, 2, 3]);
  });

  it('starts anew after another code', () => {
    const first = countRestoreFailure(null, failed(staging('staging')));

    expect(countRestoreFailure(first, failed(check(null)))).toEqual({
      code: 'restore-check-failed',
      times: 1,
    });
  });

  it('starts anew after every other end', () => {
    const first = countRestoreFailure(null, failed(check(null)));

    expect(countRestoreFailure(first, { status: 'cancelled' })).toBeNull();
    expect(countRestoreFailure(first, null)).toBeNull();
  });
});
