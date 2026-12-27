import { describe, expect, it } from '@jest/globals';

import { i18n } from '../../../i18n';
import { de } from '../../../i18n/de';
import { format } from '../../../i18n/format';
import {
  retryCanHelp,
  safeModeFailureOf,
  safeModeMessageKeys,
  type FailedStartStatus,
  type SafeModeMessageKeys,
} from '../../../services/database/safe-mode-message';
import type {
  DatabaseStatus,
  OpenedDatabase,
  StartFailureReason,
} from '../../../services/database/start-database';

function failedStatus(
  reason: StartFailureReason,
  flags: { restartRequired?: boolean; storageFull?: boolean; bytesNeeded?: number } = {},
): FailedStartStatus {
  return {
    kind: 'failed',
    reason,
    restartRequired: flags.restartRequired ?? false,
    storageFull: flags.storageFull ?? false,
    bytesNeeded: flags.bytesNeeded ?? null,
  };
}

/** The German texts of `keys`, as the screen shows them. */
function textsOf(keys: SafeModeMessageKeys) {
  return {
    title: i18n.t(keys.title),
    message:
      'megabytesToFree' in keys
        ? i18n.t(keys.message, { megabytes: format.number(keys.megabytesToFree) })
        : i18n.t(keys.message),
    actions: keys.actions.map((action) => i18n.t(action.label)),
  };
}

const BACKUP_AND_RESTORE: SafeModeMessageKeys['actions'] = [
  { kind: 'create-backup', label: 'safeMode.action.createBackup' },
  { kind: 'restore-backup', label: 'safeMode.action.restoreBackup' },
];

const RESTORE_ONLY: SafeModeMessageKeys['actions'] = [
  { kind: 'restore-backup', label: 'safeMode.action.restoreBackup' },
];

const RETRY: SafeModeMessageKeys['actions'][number] = {
  kind: 'retry',
  label: 'safeMode.action.retry',
};

const MANAGE_STORAGE: SafeModeMessageKeys['actions'][number] = {
  kind: 'manage-storage',
  label: 'safeMode.action.manageStorage',
};

/** What every message that offers the backup must say (ADR-0012 B8); only "kann" (ADR-0048 §5). */
const BACKUP_REPLACES = 'kann ein früheres Backup auf diesem Gerät ersetzen';

/** Every reason of a failed start; a `Record` so a new code fails the type check until listed. */
const ALL_REASONS = Object.keys({
  'database-newer-than-app': true,
  'migration-history-mismatch': true,
  'migration-failed': true,
  'snapshot-failed': true,
  'data-folder-unexpected': true,
  'restore-recovery-failed': true,
  'connection-setup-failed': true,
  unexpected: true,
  'snapshot-damaged': true,
  'unknown-enum-value': true,
  'invalid-stored-value': true,
  'device-id-invalid': true,
  'write-failed': true,
  'entity-not-found': true,
  'entity-deleted': true,
  'entity-exists': true,
  'order-mismatch': true,
  'assignment-mismatch': true,
  'read-failed': true,
  'rollback-failed': true,
  'purge-blocked': true,
  'restore-blocked': true,
  'checkpoint-failed': true,
  'restore-number-failed': true,
} satisfies Record<StartFailureReason, true>) as StartFailureReason[];

/** The full restart, spelled out wherever a message asks for it. */
const HOW_TO_RESTART = 'die App-Übersicht öffnen und Heimro nach oben wegwischen';

describe('safeModeMessageKeys', () => {
  it('asks to update the app for a newer database, as text only, and offers backup and restore', () => {
    const keys = safeModeMessageKeys({
      status: failedStatus('database-newer-than-app'),
      hasConnection: true,
    });

    expect(keys).toEqual({
      title: 'safeMode.title.updateApp',
      message: 'safeMode.message.databaseNewerThanApp',
      actions: BACKUP_AND_RESTORE,
    });
    expect(textsOf(keys)).toEqual({
      title: 'Bitte Heimro aktualisieren',
      message: de.safeMode.message.databaseNewerThanApp,
      actions: ['Backup erstellen', 'Backup wiederherstellen'],
    });
    expect(textsOf(keys).message).toContain('neueren Version von Heimro');
    expect(textsOf(keys).message).toContain('nicht verändert');
    expect(textsOf(keys).message).toContain('Heimro aktualisieren');
    expect(textsOf(keys).message).toContain('erst nach dem Update wiederherstellen');
    expect(textsOf(keys).message).toContain(BACKUP_REPLACES);
    expect(textsOf(keys).message).toContain(
      'Ein älteres Backup wiederherzustellen ersetzt die neueren Daten auf diesem Gerät.',
    );
    expect(textsOf(keys).message).toContain('nicht neu installieren');
  });

  it('says a backup of a mismatching history cannot be restored by this version', () => {
    const keys = safeModeMessageKeys({
      status: failedStatus('migration-history-mismatch'),
      hasConnection: true,
    });

    expect(keys).toEqual({
      title: 'safeMode.title.cannotOpen',
      message: 'safeMode.message.migrationHistoryMismatch',
      actions: BACKUP_AND_RESTORE,
    });
    expect(textsOf(keys).title).toBe('Daten können nicht geöffnet werden');
    expect(textsOf(keys).message).toContain('nicht verändert');
    expect(textsOf(keys).message).toContain('mit dieser Version nicht wiederherstellen');
    expect(textsOf(keys).message).toContain(BACKUP_REPLACES);
    expect(textsOf(keys).message).toContain('nicht neu installieren');
    expect(textsOf(keys).message).not.toContain('Erneut versuchen');
  });

  it('offers to retry after a failed migration, then a full restart, then an update', () => {
    const keys = safeModeMessageKeys({
      status: failedStatus('migration-failed'),
      hasConnection: true,
    });

    expect(keys).toEqual({
      title: 'safeMode.title.cannotOpen',
      message: 'safeMode.message.migrationFailed',
      actions: [RETRY, ...BACKUP_AND_RESTORE],
    });
    expect(textsOf(keys).actions).toEqual([
      'Erneut versuchen',
      'Backup erstellen',
      'Backup wiederherstellen',
    ]);
    expect(textsOf(keys).message).toContain('Die Daten sind sicher');
    expect(textsOf(keys).message).toContain('Erneut versuchen.');
    expect(textsOf(keys).message).toContain(HOW_TO_RESTART);
    expect(textsOf(keys).message).toContain('Heimro aktualisieren');
    expect(textsOf(keys).message).toContain('vielleicht nicht wiederherstellen');
    expect(textsOf(keys).message).toContain(BACKUP_REPLACES);
    expect(textsOf(keys).message).toContain('nicht neu installieren');
  });

  it('says the data is unchanged when the copy before migrating failed', () => {
    const keys = safeModeMessageKeys({
      status: failedStatus('snapshot-failed'),
      hasConnection: true,
    });

    expect(keys).toEqual({
      title: 'safeMode.title.cannotOpen',
      message: 'safeMode.message.snapshotFailed',
      actions: [RETRY, ...BACKUP_AND_RESTORE],
    });
    expect(textsOf(keys).message).toContain('eine Kopie der Daten');
    expect(textsOf(keys).message).not.toContain('Sicherheitskopie');
    expect(textsOf(keys).message).toContain('nicht verändert');
    expect(textsOf(keys).message).toContain(HOW_TO_RESTART);
    expect(textsOf(keys).message).toContain(BACKUP_REPLACES);
    expect(textsOf(keys).message).toContain('nicht neu installieren');
  });

  it.each<StartFailureReason>([
    'snapshot-failed',
    'migration-failed',
    'write-failed',
    'database-newer-than-app',
  ])(
    'offers "Speicher verwalten", "Erneut versuchen" and restore, but no backup, when %s ran out of storage',
    (reason) => {
      const keys = safeModeMessageKeys({
        status: failedStatus(reason, { storageFull: true }),
        hasConnection: true,
      });

      expect(keys).toEqual({
        title: 'safeMode.title.storageFull',
        message: 'safeMode.message.storageFull',
        actions: [MANAGE_STORAGE, RETRY, ...RESTORE_ONLY],
      });
      expect(textsOf(keys)).toEqual({
        title: 'Zu wenig Speicher frei',
        message: de.safeMode.message.storageFull,
        actions: ['Speicher verwalten', 'Erneut versuchen', 'Backup wiederherstellen'],
      });
      expect(textsOf(keys).message).toContain(
        'Nicht mehr benötigte Dateien oder Apps löschen und erneut versuchen.',
      );
      expect(textsOf(keys).message).toContain(
        'Heimro selbst und die Daten von Heimro dabei nicht löschen, sonst gehen die Daten verloren.',
      );
      expect(textsOf(keys).message).not.toMatch(/Fotos|Galerie/);
    },
  );

  it('names no megabytes when the start does not know how much storage it needs', () => {
    const keys = safeModeMessageKeys({
      status: failedStatus('write-failed', { storageFull: true }),
      hasConnection: true,
    });

    expect(keys).not.toHaveProperty('megabytesToFree');
    expect(textsOf(keys).message).not.toMatch(/MB|mindestens/);
  });

  it.each<[StartFailureReason, number, number, string]>([
    ['snapshot-failed', 1_234_500_001, 1235, 'mindestens 1.235 MB frei'],
    ['migration-failed', 1_000_000, 1, 'mindestens 1 MB frei'],
    ['migration-failed', 1, 1, 'mindestens 1 MB frei'],
  ])(
    'names the megabytes to free, rounded up, when %s ran out of storage and needs %d bytes',
    (reason, bytesNeeded, megabytesToFree, sentence) => {
      const keys = safeModeMessageKeys({
        status: failedStatus(reason, { storageFull: true, bytesNeeded }),
        hasConnection: true,
      });

      expect(keys).toEqual({
        title: 'safeMode.title.storageFull',
        message: 'safeMode.message.storageFullAtLeast',
        megabytesToFree,
        actions: [MANAGE_STORAGE, RETRY, ...RESTORE_ONLY],
      });
      const { message } = textsOf(keys);
      expect(message).toContain(`Zum Öffnen müssen ${sentence} sein.`);
      expect(message).toContain(
        'Nicht mehr benötigte Dateien oder Apps löschen und erneut versuchen.',
      );
      expect(message).toContain(
        'Heimro selbst und die Daten von Heimro dabei nicht löschen, sonst gehen die Daten verloren.',
      );
      expect(message).not.toContain('{{');
    },
  );

  it('names no megabytes when a ROLLBACK failed, even if the start knows them', () => {
    const keys = safeModeMessageKeys({
      status: failedStatus('migration-failed', {
        restartRequired: true,
        storageFull: true,
        bytesNeeded: 5_000_000,
      }),
      hasConnection: false,
    });

    expect(keys).toEqual({
      title: 'safeMode.title.restartRequired',
      message: 'safeMode.message.restartRequired',
      actions: [],
    });
  });

  it.each<StartFailureReason>(['migration-failed', 'rollback-failed', 'unexpected'])(
    'asks only for a full restart when %s needs one, even without storage',
    (reason) => {
      for (const storageFull of [false, true]) {
        for (const hasConnection of [false, true]) {
          const keys = safeModeMessageKeys({
            status: failedStatus(reason, { restartRequired: true, storageFull }),
            hasConnection,
          });

          expect(keys).toEqual({
            title: 'safeMode.title.restartRequired',
            message: 'safeMode.message.restartRequired',
            actions: [],
          });
        }
      }
    },
  );

  it('names how to restart the app completely', () => {
    const keys = safeModeMessageKeys({
      status: failedStatus('migration-failed', { restartRequired: true }),
      hasConnection: false,
    });

    expect(textsOf(keys).title).toBe('Bitte Heimro neu starten');
    expect(textsOf(keys).message).toContain('Die Daten sind sicher.');
    expect(textsOf(keys).message).toContain(HOW_TO_RESTART);
  });

  it('offers no button for a data folder only the start-up recovery may touch', () => {
    const keys = safeModeMessageKeys({
      status: failedStatus('data-folder-unexpected'),
      hasConnection: false,
    });

    expect(keys).toEqual({
      title: 'safeMode.title.cannotOpen',
      message: 'safeMode.message.dataFolderUnexpected',
      actions: [],
    });
    expect(textsOf(keys).message).toContain('weder geöffnet noch verändert');
    expect(textsOf(keys).message).toContain('nicht so, wie Heimro sie erwartet');
    expect(textsOf(keys).message).not.toContain('unvollständig');
    expect(textsOf(keys).message).toContain(HOW_TO_RESTART);
    expect(textsOf(keys).message).toContain(
      'Erscheint diese Meldung nach dem Neustart wieder, Heimro aktualisieren.',
    );
    expect(textsOf(keys).message).toContain('nicht neu installieren');
  });

  it('offers no button for that data folder even with a connection and lack of storage', () => {
    const keys = safeModeMessageKeys({
      status: failedStatus('data-folder-unexpected', { storageFull: true }),
      hasConnection: true,
    });

    expect(keys.actions).toEqual([]);
  });

  it('has texts of its own for a failed repair that claim nothing about it that may be wrong', () => {
    for (const restartRequired of [false, true]) {
      const status = failedStatus('restore-recovery-failed', { restartRequired });
      const { message } = textsOf(safeModeMessageKeys({ status, hasConnection: false }));

      // The repair may have renamed folders and opened the restored data.
      expect(message).not.toMatch(/unverändert|weder geöffnet|verändert/);
      expect(message).toContain('Heimro hat die Daten nicht gelöscht');
      expect(message).toContain(HOW_TO_RESTART);
      expect(message).toContain('Die App und ihre Daten nicht löschen');
      // ADR-0046 §5: Android can keep the process. ADR-0056: it can also end a failed rename.
      expect(message).toContain('das Telefon neu starten');
      // A restart is also needed for reasons other than a failed restore.
      expect(message.includes('Wiederherstellung')).toBe(!restartRequired);
      // Only a restart helps then, so nothing else is suggested.
      expect(message.includes('Speicher freigeben')).toBe(!restartRequired);
    }
  });

  it('names every step the user can try after a failed repair, the support last (#442)', () => {
    const message = de.safeMode.message.repairFailed;
    const steps = [
      'Erneut versuchen.',
      HOW_TO_RESTART,
      'das Telefon neu starten',
      'Speicher freigeben',
      'Heimro aktualisieren',
      'vorhandene Backups teilen und den Support kontaktieren',
      'die App nicht neu installieren',
    ];

    const places = steps.map((step) => message.indexOf(step));

    expect(places).not.toContain(-1);
    expect(places).toEqual([...places].sort((a, b) => a - b));
  });

  it('suggests to free storage without calling it the cause, and never deletes Heimro or a backup', () => {
    const message = de.safeMode.message.repairFailed;

    expect(message).toContain(
      'Heimro selbst und die Daten von Heimro dabei nicht löschen, sonst gehen die Daten verloren.',
    );
    // A shared backup is a file as well, so "Dateien löschen" could be read to include it.
    expect(message).toContain('Auch keine Backups löschen.');
    expect(message).not.toMatch(/zu wenig|Speicher (ist )?voll|weil|MB/i);
  });

  it('never calls the data damaged or unchanged after a failed repair', () => {
    const { repairFailed, repairFailedWaysOut, repairRestartRequired } = de.safeMode.message;
    const { repairRestartRequiredWaysOut } = de.safeMode.message;
    for (const text of [
      repairFailed,
      repairFailedWaysOut,
      repairRestartRequired,
      repairRestartRequiredWaysOut,
      de.backup.mayLackNewest,
    ]) {
      expect(text).not.toMatch(/beschädigt|unverändert/i);
    }
  });

  it('shows no button of safe mode for a failed repair', () => {
    for (const restartRequired of [false, true]) {
      for (const storageFull of [false, true]) {
        for (const hasConnection of [false, true]) {
          const status = failedStatus('restore-recovery-failed', { restartRequired, storageFull });

          expect(safeModeMessageKeys({ status, hasConnection })).toEqual({
            title: restartRequired
              ? 'safeMode.title.restartRequired'
              : 'safeMode.title.repairFailed',
            message: restartRequired
              ? 'safeMode.message.repairRestartRequired'
              : 'safeMode.message.repairFailed',
            actions: [],
          });
          expect(retryCanHelp(status)).toBe(false);
        }
      }
    }
  });

  it('offers retry and restore, but no backup, when opening failed without a connection', () => {
    const keys = safeModeMessageKeys({
      status: failedStatus('unexpected'),
      hasConnection: false,
    });

    expect(keys).toEqual({
      title: 'safeMode.title.cannotOpen',
      message: 'safeMode.message.unexpected',
      actions: [RETRY, ...RESTORE_ONLY],
    });
    expect(textsOf(keys).message).toContain('unerwarteter Fehler');
    expect(textsOf(keys).message).toContain('Erneut versuchen.');
    expect(textsOf(keys).message).toContain(HOW_TO_RESTART);
    expect(textsOf(keys).message).toContain('Heimro aktualisieren');
  });

  it.each<StartFailureReason>(['database-newer-than-app', 'migration-history-mismatch'])(
    'offers no retry for %s, where only an update helps',
    (reason) => {
      for (const hasConnection of [false, true]) {
        const keys = safeModeMessageKeys({ status: failedStatus(reason), hasConnection });

        expect(keys.actions.map((action) => action.kind)).not.toContain('retry');
        expect(keys.actions).toEqual(hasConnection ? BACKUP_AND_RESTORE : RESTORE_ONLY);
      }
    },
  );

  it('offers no backup when storage ran out, with or without a connection', () => {
    for (const hasConnection of [false, true]) {
      const keys = safeModeMessageKeys({
        status: failedStatus('migration-failed', { storageFull: true }),
        hasConnection,
      });

      expect(keys.actions).toEqual([MANAGE_STORAGE, RETRY, ...RESTORE_ONLY]);
    }
  });

  it('warns wherever it offers the backup that it replaces an earlier one', () => {
    let offered = 0;
    for (const reason of ALL_REASONS) {
      for (const storageFull of [false, true]) {
        const keys = safeModeMessageKeys({
          status: failedStatus(reason, { storageFull }),
          hasConnection: true,
        });
        if (!keys.actions.some((action) => action.kind === 'create-backup')) continue;

        offered += 1;
        expect(textsOf(keys).message).toContain(BACKUP_REPLACES);
      }
    }
    // All but `data-folder-unexpected` and `restore-recovery-failed`.
    expect(offered).toBe(ALL_REASONS.length - 2);
  });

  it.each<StartFailureReason>([
    'connection-setup-failed',
    'unexpected',
    'snapshot-damaged',
    'unknown-enum-value',
    'invalid-stored-value',
    'device-id-invalid',
    'write-failed',
    'entity-not-found',
    'entity-deleted',
    'entity-exists',
    'order-mismatch',
    'assignment-mismatch',
    'read-failed',
    'rollback-failed',
  ])('gives %s the general message and offers to retry', (reason) => {
    expect(safeModeMessageKeys({ status: failedStatus(reason), hasConnection: true })).toEqual({
      title: 'safeMode.title.cannotOpen',
      message: 'safeMode.message.unexpected',
      actions: [RETRY, ...BACKUP_AND_RESTORE],
    });
  });

  it('never recommends the backup as the fix', () => {
    for (const text of Object.values(de.safeMode.message)) {
      expect(text).not.toMatch(/Backup erstellen/);
      expect(text).not.toContain('bewahrt die Daten auf');
      expect(text).not.toContain('Sicherheitskopie');
    }
  });

  it('spells out the full restart wherever a message asks for it', () => {
    for (const text of Object.values(de.safeMode.message)) {
      if (text.includes('ganz schließen')) expect(text).toContain(HOW_TO_RESTART);
    }
  });

  it('never shows a key, a code or an empty text', () => {
    const messages = Object.values(de.safeMode.message);
    for (const text of [...messages, ...Object.values(de.safeMode.title)]) {
      expect(text.length).toBeGreaterThan(0);
      expect(text).not.toMatch(/safeMode\.|[a-z]+-[a-z]+-[a-z]+/);
    }
    // Only `storageFullAtLeast` takes a value, and the screen always passes it (`textsOf`).
    const { storageFullAtLeast, ...withoutValues } = de.safeMode.message;
    for (const text of Object.values(withoutValues)) {
      expect(text).not.toMatch(/\{\{/);
    }
    expect(storageFullAtLeast.match(/\{\{[^}]*\}\}/g)).toEqual(['{{megabytes}}']);
    expect(i18n.t('safeMode.message.storageFullAtLeast', { megabytes: '3' })).not.toMatch(/\{\{/);
  });
});

describe('retryCanHelp', () => {
  // The retry service refuses exactly where the screen offers no retry button.
  it('agrees with the retry button for every reason and flag', () => {
    for (const reason of ALL_REASONS) {
      for (const restartRequired of [false, true]) {
        for (const storageFull of [false, true]) {
          const status = failedStatus(reason, { restartRequired, storageFull });
          const offersRetry = safeModeMessageKeys({ status, hasConnection: true }).actions.some(
            (action) => action.kind === 'retry',
          );

          expect(retryCanHelp(status)).toBe(offersRetry);
        }
      }
    }
  });

  it('never helps with restartRequired, even when storage ran out', () => {
    expect(
      retryCanHelp(failedStatus('snapshot-failed', { restartRequired: true, storageFull: true })),
    ).toBe(false);
  });
});

describe('safeModeFailureOf', () => {
  const openConnection = { close: () => undefined } as unknown as OpenedDatabase;

  it('is null for a ready start: safe mode is left', () => {
    const ready = { kind: 'ready' } as unknown as DatabaseStatus;

    expect(
      safeModeFailureOf({ status: ready, connection: openConnection, dataFolder: 'ready' }),
    ).toBe(null);
  });

  it.each([
    ['with', openConnection, true],
    ['without', null, false],
  ] as const)('takes the failed status %s a connection', (_label, connection, hasConnection) => {
    const status = failedStatus('migration-failed');

    expect(safeModeFailureOf({ status, connection, dataFolder: 'ready' })).toEqual({
      status,
      hasConnection,
    });
  });
});
