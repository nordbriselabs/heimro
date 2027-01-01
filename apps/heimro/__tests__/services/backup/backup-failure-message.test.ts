import { describe, expect, it } from '@jest/globals';
import type { DatabaseErrorDetail } from '@nordbrise/home-core';

import { i18n } from '../../../i18n';
import { createFormatters } from '../../../i18n/format';
import {
  backupFailureMessage,
  type BackupFailure,
} from '../../../services/backup/backup-failure-message';
import type {
  BackupStepsFailure,
  SnapshotStepFailure,
} from '../../../services/backup/backup-service';

/** German texts with the numbers of `de-DE`, as the screen shows them. */
const DEPS = { t: i18n.t, formatNumber: createFormatters('de-DE').number };

const WITH_PREVIOUS_BACKUP = { hasPreviousBackup: true };
const WITHOUT_PREVIOUS_BACKUP = { hasPreviousBackup: false };

const messageOf = (failure: BackupFailure, context = WITH_PREVIOUS_BACKUP) =>
  backupFailureMessage(failure, context, DEPS);

const STORAGE_FULL: BackupFailure = {
  code: 'snapshot-failed',
  reason: 'storage-full',
  bytesNeeded: 1_234_567_890,
};

const INSUFFICIENT_STORAGE: BackupFailure = {
  code: 'insufficient-storage',
  bytesNeeded: 1_234_567_890,
  bytesAvailable: 1_000,
};

const labelsOf = (failure: BackupFailure, context = WITH_PREVIOUS_BACKUP) =>
  messageOf(failure, context).actions.map(({ action, label }) => [action, label]);

describe('backupFailureMessage', () => {
  describe('too little storage', () => {
    it.each([WITH_PREVIOUS_BACKUP, WITHOUT_PREVIOUS_BACKUP])(
      'shows the same screen for storage-full (B2) and insufficient-storage (B5) with %o',
      (context) => {
        expect(messageOf(STORAGE_FULL, context)).toStrictEqual(
          messageOf(INSUFFICIENT_STORAGE, context),
        );
      },
    );

    it.each([STORAGE_FULL, INSUFFICIENT_STORAGE])(
      'says "mindestens", rounds the megabytes up and offers to delete the previous backup for $code',
      (failure) => {
        const message = messageOf(failure, WITH_PREVIOUS_BACKUP);

        expect(message.title).toBe('Backup nicht erstellt');
        expect(message.message).toContain('mindestens 1.235 MB frei');
        expect(message.message).toContain('Fotos in der Galerie oder nicht mehr benötigte Apps');
        expect(message.message).toContain('die Daten von Heimro dabei nicht löschen');
        expect(message.message).toContain('ein altes Backup löschen, das sicher nicht mehr');
        expect(labelsOf(failure, WITH_PREVIOUS_BACKUP)).toEqual([
          ['manage-storage', 'Speicher verwalten'],
          ['delete-previous-backup', 'Vorgeschlagenes Backup löschen'],
          ['retry', 'Erneut versuchen'],
        ]);
        expect(message.waysOut).toBe(false);
      },
    );

    it.each([STORAGE_FULL, INSUFFICIENT_STORAGE])(
      'neither names nor offers deleting a previous backup when there is none for $code',
      (failure) => {
        const message = messageOf(failure, WITHOUT_PREVIOUS_BACKUP);

        expect(message.title).toBe('Backup nicht erstellt');
        expect(message.message).toContain('mindestens 1.235 MB frei');
        expect(message.message).toContain('Fotos in der Galerie oder nicht mehr benötigte Apps');
        expect(message.message).toContain('die Daten von Heimro dabei nicht löschen');
        expect(message.message).not.toContain('Backup löschen');
        expect(labelsOf(failure, WITHOUT_PREVIOUS_BACKUP)).toEqual([
          ['manage-storage', 'Speicher verwalten'],
          ['retry', 'Erneut versuchen'],
        ]);
        expect(message.waysOut).toBe(false);
      },
    );
  });

  describe('backup-too-large, by cap and without byte counts', () => {
    it('counts files for the entries cap: the database entry is left out of both numbers', () => {
      const { message } = messageOf({
        code: 'backup-too-large',
        cap: 'entries',
        actual: 100_001,
        limit: 100_000,
      });

      expect(message).toContain('100.000 Fotos und Dokumente gespeichert');
      expect(message).toContain('höchstens 99.999');
    });

    it('names the missing files and their limit', () => {
      const { message } = messageOf({
        code: 'backup-too-large',
        cap: 'missing-files',
        actual: 100_001,
        limit: 100_000,
      });

      expect(message).toContain('100.001 Fotos und Dokumente fehlen');
      expect(message).toContain('höchstens 100.000 fehlende');
    });

    it('names no number for the size of the manifest', () => {
      const { message } = messageOf({
        code: 'backup-too-large',
        cap: 'manifest-bytes',
        actual: 16_777_217,
        limit: 16_777_216,
      });

      expect(message).toContain('zu viele Fotos und Dokumente');
      expect(message).not.toMatch(/[0-9]/);
    });

    it.each(['entries', 'missing-files', 'manifest-bytes'] as const)(
      'offers to empty the trash, to retry and the ways out for %s',
      (cap) => {
        const failure: BackupFailure = { code: 'backup-too-large', cap, actual: 2, limit: 1 };
        const message = messageOf(failure);

        expect(message.title).toBe('Backup nicht erstellt');
        expect(labelsOf(failure)).toEqual([
          ['empty-trash', 'Papierkorb leeren'],
          ['retry', 'Erneut versuchen'],
        ]);
        expect(message.waysOut).toBe(true);
        expect(message.message).toContain('Den Papierkorb leeren');
        expect(message.message).toContain('den Support kontaktieren');
      },
    );

    it.each(
      (['entries', 'missing-files', 'manifest-bytes'] as const).flatMap((cap) => [
        { cap, context: WITH_PREVIOUS_BACKUP },
        { cap, context: WITHOUT_PREVIOUS_BACKUP },
      ]),
    )(
      'is a dead end with the ways out for $cap with $context (ADR-0019 §1)',
      ({ cap, context }) => {
        const failure: BackupFailure = { code: 'backup-too-large', cap, actual: 2, limit: 1 };
        const message = messageOf(failure, context);

        expect(message.waysOut).toBe(true);
        expect(message.actions.map(({ action }) => action)).toEqual(['empty-trash', 'retry']);
      },
    );
  });

  describe('archive-failed', () => {
    it('tells the user a file changed and to retry, as the button says', () => {
      const failure: BackupFailure = { code: 'archive-failed', step: 'B7', reason: 'file-changed' };
      const message = messageOf(failure);

      expect(message.title).toBe('Backup nicht erstellt');
      expect(message.message).toContain('Eine Datei hat sich während des Backups geändert.');
      expect(message.message).toContain('Erneut versuchen.');
      expect(labelsOf(failure)).toEqual([['retry', 'Erneut versuchen']]);
      expect(message.waysOut).toBe(true);
    });

    it.each(['B5', 'B6', 'B7', 'B8'] as const)(
      'says "Backup fehlgeschlagen, kein Backup gespeichert" for any other failure in %s',
      (step) => {
        const failure: BackupFailure = { code: 'archive-failed', step, reason: 'error' };
        const message = messageOf(failure);

        expect(message.title).toBe('Backup fehlgeschlagen');
        expect(message.message).toContain('Beim Erstellen des Backups');
        expect(message.message).toContain('Es wurde kein Backup gespeichert');
        expect(labelsOf(failure)).toEqual([['retry', 'Erneut versuchen']]);
        expect(message.waysOut).toBe(true);
      },
    );
  });

  describe('snapshot-failed with reason error (B2–B4)', () => {
    type SnapshotError = Extract<
      DatabaseErrorDetail,
      { readonly code: 'snapshot-failed'; readonly reason: 'error'; readonly step: unknown }
    >;
    /** As `runManualBackup` passes it on: with its step and result code (ADR-0013 §1). */
    const B2_ERROR: SnapshotError = {
      code: 'snapshot-failed',
      step: 'B2',
      reason: 'error',
      resultCode: null,
    };
    const B3_IO_ERROR: SnapshotError = {
      code: 'snapshot-failed',
      step: 'B3',
      reason: 'error',
      resultCode: 'SQLITE_IOERR',
    };
    const B4_ERROR: SnapshotError = { ...B2_ERROR, step: 'B4' };
    const SNAPSHOT_ERRORS = [B2_ERROR, B3_IO_ERROR, B4_ERROR];

    it.each(SNAPSHOT_ERRORS)(
      'says what happened, why and to retry, and offers retry and the ways out in $step',
      (failure) => {
        const message = messageOf(failure);

        expect(message.title).toBe('Backup fehlgeschlagen');
        expect(message.message).toContain(
          'Heimro konnte die Daten für das Backup nicht vorbereiten',
        );
        expect(message.message).toContain('das Gerät oder die App einen Fehler gemeldet');
        expect(message.message).toContain('Es wurde kein Backup gespeichert');
        expect(message.message).toContain('die Daten sind unverändert');
        expect(message.message).toContain('Erneut versuchen.');
        expect(message.message).toContain('Klappt es wieder nicht, den Support kontaktieren');
        expect(labelsOf(failure)).toEqual([['retry', 'Erneut versuchen']]);
        expect(message.waysOut).toBe(true);
      },
    );

    it.each([WITH_PREVIOUS_BACKUP, WITHOUT_PREVIOUS_BACKUP])(
      'is the same with %o and offers no storage actions',
      (context) => {
        const message = messageOf(B2_ERROR, context);

        expect(message).toStrictEqual(messageOf(B2_ERROR, WITH_PREVIOUS_BACKUP));
        expect(message.actions.map(({ action }) => action)).toEqual(['retry']);
      },
    );

    it('names no result code, step or number', () => {
      const { message } = messageOf(B3_IO_ERROR);

      expect(message).not.toContain('SQLITE');
      expect(message).not.toContain('B3');
      expect(message).not.toMatch(/[0-9]/);
    });
  });

  describe('snapshot-failed with reason target-exists, not-closed or timeout (B2–B4)', () => {
    /** As `runManualBackup` passes them on: with their step (ADR-0013 §1). */
    const B2_TARGET_EXISTS: SnapshotStepFailure = {
      code: 'snapshot-failed',
      step: 'B2',
      reason: 'target-exists',
    };
    const B3_NOT_CLOSED: SnapshotStepFailure = {
      code: 'snapshot-failed',
      step: 'B3',
      reason: 'not-closed',
    };
    const B4_NOT_CLOSED: SnapshotStepFailure = { ...B3_NOT_CLOSED, step: 'B4' };
    const B3_TIMEOUT: SnapshotStepFailure = {
      code: 'snapshot-failed',
      step: 'B3',
      reason: 'timeout',
    };

    it('takes every failure of the backup service as it is, without a cast', () => {
      const serviceFailures: readonly BackupStepsFailure[] = [
        B2_TARGET_EXISTS,
        B3_NOT_CLOSED,
        B3_TIMEOUT,
        { code: 'snapshot-failed', step: 'B2', reason: 'storage-full', bytesNeeded: 1 },
        { code: 'snapshot-failed', step: 'B2', reason: 'error', resultCode: null },
        { code: 'snapshot-damaged', check: 'snapshot', table: null, column: null, count: null },
        { code: 'archive-failed', step: 'B5', reason: 'error' },
      ];

      for (const failure of serviceFailures) {
        const message = backupFailureMessage(failure, WITH_PREVIOUS_BACKUP, DEPS);

        expect(message.title).not.toBe('');
        expect(message.message).not.toBe('');
        expect(message.actions.map(({ action }) => action)).toContain('retry');
      }
    });

    it('target-exists says something was left in the way, and offers retry and the ways out', () => {
      const message = messageOf(B2_TARGET_EXISTS);

      expect(message.title).toBe('Backup fehlgeschlagen');
      expect(message.message).toContain('Heimro konnte die Daten für das Backup nicht vorbereiten');
      expect(message.message).toContain('von einem früheren Backup noch Reste übrig');
      expect(message.message).toContain('Es wurde kein Backup gespeichert');
      expect(message.message).toContain('die Daten sind unverändert');
      expect(message.message).toContain('Erneut versuchen.');
      expect(message.message).toContain('Klappt es wieder nicht, den Support kontaktieren');
      expect(labelsOf(B2_TARGET_EXISTS)).toEqual([['retry', 'Erneut versuchen']]);
      expect(message.waysOut).toBe(true);
    });

    it.each([B3_NOT_CLOSED, B4_NOT_CLOSED])(
      'not-closed says the prepared copy was not finished, and offers retry and the ways out in $step',
      (failure) => {
        const message = messageOf(failure);

        expect(message.title).toBe('Backup fehlgeschlagen');
        expect(message.message).toContain(
          'Heimro konnte die vorbereitete Kopie der Daten nicht abschließen',
        );
        expect(message.message).toContain('Es wurde kein Backup gespeichert');
        expect(message.message).toContain('die Daten sind unverändert');
        expect(message.message).toContain('Erneut versuchen.');
        expect(message.message).toContain('Klappt es wieder nicht, den Support kontaktieren');
        expect(labelsOf(failure)).toEqual([['retry', 'Erneut versuchen']]);
        expect(message.waysOut).toBe(true);
      },
    );

    it('timeout says the check took too long, and offers a retry without the ways out', () => {
      const message = messageOf(B3_TIMEOUT);

      expect(message.title).toBe('Backup nicht erstellt');
      expect(message.message).toContain(
        'Das Prüfen der Daten für das Backup hat zu lange gedauert',
      );
      expect(message.message).toContain('Es wurde kein Backup gespeichert');
      expect(message.message).toContain('die Daten sind unverändert');
      expect(message.message).toContain('Erneut versuchen.');
      expect(message.message).not.toContain('Support');
      expect(labelsOf(B3_TIMEOUT)).toEqual([['retry', 'Erneut versuchen']]);
      expect(message.waysOut).toBe(false);
    });

    it('gives each reason its own text', () => {
      const texts = [B2_TARGET_EXISTS, B3_NOT_CLOSED, B3_TIMEOUT].map(
        (failure) => messageOf(failure).message,
      );

      expect(new Set(texts).size).toBe(texts.length);
      expect(texts).not.toContain(messageOf({ code: 'snapshot-failed', reason: 'error' }).message);
    });

    it.each([B2_TARGET_EXISTS, B3_NOT_CLOSED, B3_TIMEOUT])(
      'is the same with or without a previous backup and offers no storage actions for $reason',
      (failure) => {
        const message = messageOf(failure, WITHOUT_PREVIOUS_BACKUP);

        expect(message).toStrictEqual(messageOf(failure, WITH_PREVIOUS_BACKUP));
        expect(message.actions.map(({ action }) => action)).toEqual(['retry']);
      },
    );

    it.each([B2_TARGET_EXISTS, B3_NOT_CLOSED, B4_NOT_CLOSED, B3_TIMEOUT])(
      'names no step, reason, file or number for $reason in $step',
      (failure) => {
        const { message } = messageOf(failure);

        expect(message).not.toMatch(/B[0-9]/);
        expect(message).not.toMatch(/target|closed|timeout/i);
        expect(message).not.toMatch(/-wal|-shm|-journal|\.db|\//);
        expect(message).not.toMatch(/[0-9]/);
      },
    );

    it.each([B2_TARGET_EXISTS, B3_NOT_CLOSED, B3_TIMEOUT])(
      'never tells the user to delete or reinstall the app for $reason',
      (failure) => {
        const { message } = messageOf(failure);

        expect(message).not.toMatch(/löschen|neu installieren/);
      },
    );
  });

  describe('snapshot-damaged', () => {
    type SnapshotDamaged = Extract<DatabaseErrorDetail, { readonly code: 'snapshot-damaged' }>;
    /** As `runManualBackup` passes it on (ADR-0013 §1): B2's result code, or a check of B3. */
    const B2_DAMAGED: SnapshotDamaged = {
      code: 'snapshot-damaged',
      check: 'snapshot',
      table: null,
      column: null,
      count: null,
    };
    const B3_DAMAGED: SnapshotDamaged = {
      code: 'snapshot-damaged',
      check: 'foreign-key',
      table: 'item_photo',
      column: 'item_id',
      count: 3,
    };
    const DAMAGED = [B2_DAMAGED, B3_DAMAGED];

    it.each(DAMAGED)(
      'says the data may be damaged or misread, and offers retry and the ways out for $check',
      (failure) => {
        const message = messageOf(failure);

        expect(message.title).toBe('Backup nicht erstellt');
        expect(message.message).toContain('Bei der Prüfung der Daten für das Backup');
        expect(message.message).toContain('könnten beschädigt sein');
        expect(message.message).toContain('kurzzeitig falsch gelesen');
        expect(message.message).toContain('Es wurde kein Backup gespeichert');
        expect(message.message).toContain('Heimro hat an den Daten nichts verändert');
        expect(message.message).not.toContain('die Daten sind unverändert');
        expect(message.message).toContain('Erneut versuchen.');
        expect(message.message).toContain('Klappt es wieder nicht, den Support kontaktieren');
        expect(labelsOf(failure)).toEqual([['retry', 'Erneut versuchen']]);
        expect(message.waysOut).toBe(true);
      },
    );

    it.each(DAMAGED)(
      'warns against deleting or reinstalling the app, which deletes the data, for $check',
      (failure) => {
        const { message } = messageOf(failure);

        expect(message).toContain(
          'Die App nicht löschen und nicht neu installieren, sonst gehen die Daten verloren.',
        );
      },
    );

    it.each([WITH_PREVIOUS_BACKUP, WITHOUT_PREVIOUS_BACKUP])(
      'is the same with %o and offers no storage actions',
      (context) => {
        const message = messageOf(B2_DAMAGED, context);

        expect(message).toStrictEqual(messageOf(B2_DAMAGED, WITH_PREVIOUS_BACKUP));
        expect(message.actions.map(({ action }) => action)).toEqual(['retry']);
      },
    );

    it('names no check, table, column or count', () => {
      const { message } = messageOf(B3_DAMAGED);

      expect(message).not.toContain('foreign');
      expect(message).not.toContain('item_photo');
      expect(message).not.toContain('item_id');
      expect(message).not.toMatch(/[0-9]/);
    });
  });
});
