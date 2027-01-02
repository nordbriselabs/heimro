import { describe, expect, it } from '@jest/globals';
import { DatabaseError, type DatabaseErrorDetail } from '@nordbrise/home-core';

import { de } from '../../../i18n/de';
import { EntryDeletedError, ParentDeletedError } from '../../../services/data-access/entry-deleted';
import {
  DataReplacedError,
  RestartRequiredError,
  WritesBlockedError,
} from '../../../services/data-access/guarded-repositories';
import {
  repositoryErrorKeys,
  type RepositoryErrorKeys,
} from '../../../services/data-access/repository-error-message';
import { i18n } from '../../../i18n';

const ID = '019a0000-0000-7000-8000-000000000001';

const keysOf = (detail: DatabaseErrorDetail) => repositoryErrorKeys(new DatabaseError(detail));

/** The German texts of `keys`, as the screen shows them. */
function textsOf(keys: RepositoryErrorKeys) {
  return {
    title: i18n.t(keys.title),
    message: i18n.t(keys.message),
    action: keys.action === null ? null : i18n.t(keys.action.label),
  };
}

const UNEXPECTED: RepositoryErrorKeys = {
  title: 'dataAccess.error.unexpectedTitle',
  message: 'dataAccess.error.unexpected',
  action: { kind: 'retry', label: 'dataAccess.error.action.retry' },
};

describe('repositoryErrorKeys', () => {
  it('tells the user to wait for the restore or support data and save again when writes are blocked', () => {
    const keys = repositoryErrorKeys(new WritesBlockedError());

    expect(keys).toEqual({
      title: 'dataAccess.error.notSavedTitle',
      message: 'dataAccess.error.writesBlocked',
      action: { kind: 'retry', label: 'dataAccess.error.action.retry' },
    });
    expect(textsOf(keys)).toEqual({
      title: 'Nicht gespeichert',
      message: de.dataAccess.error.writesBlocked,
      action: 'Erneut versuchen',
    });
    expect(textsOf(keys).message).toContain('aus einem Backup wieder her');
    expect(textsOf(keys).message).toContain('Daten für den Support');
    expect(textsOf(keys).message).toContain('Vorgang abgeschlossen ist, dann erneut speichern');
  });

  it('asks for a restart, without a button, for every call after a failed ROLLBACK', () => {
    const keys = repositoryErrorKeys(new RestartRequiredError());

    expect(keys).toEqual({
      title: 'dataAccess.error.restartRequiredTitle',
      message: 'dataAccess.error.restartRequired',
      action: null,
    });
    expect(textsOf(keys)).toEqual({
      title: 'Bitte Heimro neu starten',
      message: de.dataAccess.error.restartRequired,
      action: null,
    });
    // Its own text: the screen that shows it may only read, or may never have saved.
    expect(keys.message).not.toBe(keysOf({ code: 'rollback-failed' }).message);
    expect(textsOf(keys).message).toContain('früherer Speichervorgang');
    expect(textsOf(keys).message).toContain('Bisher Gespeichertes bleibt erhalten');
    expect(textsOf(keys).message).toContain(
      'Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren',
    );
    expect(textsOf(keys).message).toContain('Heimro ganz schließen');
    expect(textsOf(keys).message).not.toContain('Beim Speichern ist ein Fehler aufgetreten');
  });

  it('says that nothing was done, without a button, after the data were replaced (#304)', () => {
    const keys = repositoryErrorKeys(new DataReplacedError());

    expect(keys).toEqual({
      title: 'dataAccess.error.dataReplacedTitle',
      message: 'dataAccess.error.dataReplaced',
      action: null,
    });
    expect(textsOf(keys).title).toBe('Daten neu geladen');
    expect(textsOf(keys).message).toContain('wurde nicht ausgeführt');
  });

  it('never says what a save did when "Neu laden" finds the entry deleted (#750)', () => {
    const keys = repositoryErrorKeys(new EntryDeletedError());

    expect(keys).toEqual({
      title: 'dataAccess.error.entryDeletedTitle',
      message: 'dataAccess.error.entryDeleted',
      action: { kind: 'reload', label: 'dataAccess.error.action.reload' },
    });
    expect(Object.values(textsOf(keys)).join(' ')).not.toMatch(/gespeichert|geändert|übernommen/);
    expect(textsOf(keys).message).toMatch(/Papierkorb.*wiederherstellen.*neu anlegen/);
  });

  // The new entry may have landed and gone to the trash with its parent.
  it.each([
    ['property', 'Zuhause gelöscht', /^Das Zuhause,/],
    ['floor', 'Geschoss gelöscht', /^Das Geschoss,/],
    ['room', 'Raum gelöscht', /^Der Raum,/],
  ] as const)(
    'names the deleted %s of a new entry, and never what the save did (#760)',
    (parent, title, start) => {
      const keys = repositoryErrorKeys(new ParentDeletedError(parent));

      expect(keys.action).toEqual({ kind: 'reload', label: 'dataAccess.error.action.reload' });
      expect(textsOf(keys).title).toBe(title);
      expect(textsOf(keys).message).toMatch(start);
      expect(textsOf(keys).message).not.toMatch(/gespeichert|geändert|übernommen/);
      expect(textsOf(keys).message).toMatch(
        /Eingaben bleiben hier stehen.*Papierkorb.*wiederherstellen.*neu laden/,
      );
    },
  );

  it.each<[string, DatabaseErrorDetail, RepositoryErrorKeys]>([
    [
      'a failed statement for lack of storage',
      { code: 'write-failed', step: 'statement', reason: 'storage-full', entity: 'room' },
      {
        title: 'dataAccess.error.notSavedTitle',
        message: 'dataAccess.error.storageFull',
        action: { kind: 'manage-storage', label: 'dataAccess.error.action.manageStorage' },
      },
    ],
    [
      'a failed BEGIN',
      { code: 'write-failed', step: 'begin', reason: 'error', entity: null },
      {
        title: 'dataAccess.error.notSavedTitle',
        message: 'dataAccess.error.writeFailed',
        action: { kind: 'retry', label: 'dataAccess.error.action.retry' },
      },
    ],
    [
      'a failed statement',
      { code: 'write-failed', step: 'statement', reason: 'error', entity: 'property' },
      {
        title: 'dataAccess.error.notSavedTitle',
        message: 'dataAccess.error.writeFailed',
        action: { kind: 'retry', label: 'dataAccess.error.action.retry' },
      },
    ],
    [
      'a failed COMMIT, which WAL may still replay',
      { code: 'write-failed', step: 'commit', reason: 'error', entity: null },
      {
        title: 'dataAccess.error.maybeSavedTitle',
        message: 'dataAccess.error.commitUncertain',
        action: { kind: 'reload', label: 'dataAccess.error.action.reload' },
      },
    ],
    [
      'a failed COMMIT for lack of storage, which WAL may still replay',
      { code: 'write-failed', step: 'commit', reason: 'storage-full', entity: null },
      {
        title: 'dataAccess.error.maybeSavedTitle',
        message: 'dataAccess.error.commitUncertain',
        action: { kind: 'reload', label: 'dataAccess.error.action.reload' },
      },
    ],
    [
      'a missing row',
      { code: 'entity-not-found', entity: 'floor', id: ID },
      {
        title: 'dataAccess.error.notSavedTitle',
        message: 'dataAccess.error.entityNotFound',
        action: { kind: 'reload', label: 'dataAccess.error.action.reload' },
      },
    ],
    [
      'a row in the trash',
      { code: 'entity-deleted', entity: 'property', id: ID },
      {
        title: 'dataAccess.error.notSavedTitle',
        message: 'dataAccess.error.entityDeleted',
        action: { kind: 'reload', label: 'dataAccess.error.action.reload' },
      },
    ],
    [
      'an ID stored by an earlier try',
      { code: 'entity-exists', entity: 'room', id: ID },
      {
        title: 'dataAccess.error.alreadySavedTitle',
        message: 'dataAccess.error.entityExists',
        action: { kind: 'reload', label: 'dataAccess.error.action.reload' },
      },
    ],
    [
      'an out-of-date order',
      { code: 'order-mismatch', entity: 'floor' },
      {
        title: 'dataAccess.error.notSavedTitle',
        message: 'dataAccess.error.orderMismatch',
        action: { kind: 'reload', label: 'dataAccess.error.action.reload' },
      },
    ],
    [
      'a contradicting assignment',
      { code: 'assignment-mismatch', entity: 'photo', column: 'room_id' },
      {
        title: 'dataAccess.error.notSavedTitle',
        message: 'dataAccess.error.assignmentMismatch',
        action: { kind: 'reload', label: 'dataAccess.error.action.reload' },
      },
    ],
    [
      'a failed read',
      { code: 'read-failed', entity: 'wall' },
      {
        title: 'dataAccess.error.notLoadedTitle',
        message: 'dataAccess.error.readFailed',
        action: { kind: 'retry', label: 'dataAccess.error.action.retry' },
      },
    ],
    [
      'a failed read of device_local, which names no entity',
      { code: 'read-failed', entity: null },
      {
        title: 'dataAccess.error.notLoadedTitle',
        message: 'dataAccess.error.readFailed',
        action: { kind: 'retry', label: 'dataAccess.error.action.retry' },
      },
    ],
    [
      'a failed ROLLBACK, after which nothing may retry',
      { code: 'rollback-failed' },
      {
        title: 'dataAccess.error.restartRequiredTitle',
        message: 'dataAccess.error.rollbackFailed',
        action: null,
      },
    ],
    [
      'an unknown stored enum value',
      { code: 'unknown-enum-value', table: 'photo', id: ID, column: 'stage' },
      {
        title: 'dataAccess.error.unreadableTitle',
        message: 'dataAccess.error.storedValueUnreadable',
        action: null,
      },
    ],
    [
      'an invalid stored value',
      { code: 'invalid-stored-value', table: 'change_log', id: 7, column: 'changed_fields' },
      {
        title: 'dataAccess.error.unreadableTitle',
        message: 'dataAccess.error.storedValueUnreadable',
        action: null,
      },
    ],
  ])('maps %s to its keys', (_case, detail, expected) => {
    expect(keysOf(detail)).toEqual(expected);
  });

  it.each<DatabaseErrorDetail>([
    { code: 'connection-setup-failed', reason: 'error', resultCode: 'SQLITE_FULL' },
    { code: 'database-newer-than-app', databaseVersion: 9, appVersion: 3 },
    { code: 'migration-history-mismatch', reason: 'gap', version: 2 },
    { code: 'snapshot-failed', reason: 'target-exists' },
    { code: 'snapshot-damaged', check: 'integrity', table: null, column: null, count: null },
    {
      code: 'migration-failed',
      step: 'begin',
      version: null,
      statementIndex: null,
      reason: 'error',
    },
    { code: 'device-id-invalid' },
    {
      code: 'purge-blocked',
      entity: 'room',
      id: '019a8f3c-5e2b-7d41-9c3a-0000000000a3',
      reference: { entity: 'wall', column: 'room_id' },
      blockedBy: { state: 'trashed', entity: 'wall', id: '019a8f3c-5e2b-7d41-9c3a-0000000000a4' },
    },
    {
      code: 'restore-blocked',
      entity: 'device',
      id: '019a8f3c-5e2b-7d41-9c3a-0000000000c1',
      reference: { entity: 'device', column: 'property_id' },
      blockedBy: {
        state: 'trashed',
        entity: 'property',
        id: '019a8f3c-5e2b-7d41-9c3a-0000000000a1',
      },
    },
    { code: 'checkpoint-failed' },
    { code: 'restore-number-failed', step: 'checkpoint' },
  ])('gives the general message for $code, which no repository call throws', (detail) => {
    expect(keysOf(detail)).toEqual(UNEXPECTED);
  });

  it.each<unknown>([
    new Error('driver says: UNIQUE constraint failed: property.name = "x"'),
    'text',
    null,
  ])(
    'gives the general message with a next step for any other error (%p), never its text',
    (error) => {
      const keys = repositoryErrorKeys(error);

      expect(keys).toEqual(UNEXPECTED);
      expect(Object.values(textsOf(keys)).join(' ')).not.toMatch(/UNIQUE|driver|property/);
    },
  );

  it('has a German text for every key it can return, each with a next step', () => {
    const messages = Object.entries(de.dataAccess.error).filter(
      ([key, value]) => typeof value === 'string' && !key.endsWith('Title'),
    );

    expect(messages.length).toBeGreaterThan(0);
    for (const [, message] of messages) {
      // What now: every message ends with what the user can do, never with the error alone.
      expect(message).toMatch(
        /(erneut versuchen|erneut speichern|sortieren|neu wählen|neu anlegen|zu sehen|wieder öffnen|kontaktieren)\.$/,
      );
    }
  });
});
