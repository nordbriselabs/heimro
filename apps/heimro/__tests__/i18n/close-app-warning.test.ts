import { describe, expect, it } from '@jest/globals';

import { de } from '../../i18n/de';

const WARNING =
  'Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen.';

/** Asks to close or restart the app, in one clause. Not "nicht schließen", and not other apps. */
const CLOSE_APP =
  /\b(?:Heimro|App)\b[^.:;]*?(?<!nicht )\b(?:schließen|beenden|neu starten|wegwischen)\b/;
/** Speaks of a restart, so it asks for one or stands next to a text that does. */
const RESTART = /Neustart/;

/** Every text that may ask to close the app without the warning, by the reason why. */
const WITHOUT_WARNING: Readonly<Record<string, readonly string[]>> = {
  'Only a title: the text below it is checked here itself, or named below.': [
    'dataAccess.error.restartRequiredTitle',
    'dataOperation.restartRequired.title',
    'restoreEnd.restart.restoredTitle',
    'restoreEnd.restart.title',
    'safeMode.title.restartRequired',
  ],
  'Only a part of a message. The code that builds it puts the warning before `closeApp`, as the tests of that code check.':
    [
      'restoreConfirmation.previous.notShareable',
      'restoreConfirmation.previous.unknown',
      'restoreStart.reason.check-stuck',
      'restoreStart.reason.data-folder-unexpected',
      'restoreStart.reason.restart-required',
      'restoreStart.retryFirst',
    ],
  // `unchanged` is the end that leaves forms open: `openForms` follows it, and no photo can be unsaved.
  'Only a part of a message at the end or in the middle of a restore: the screens were built anew before, or `openForms` names the loss.':
    [
      'restoreEnd.restart.closeApp',
      'restoreEnd.restart.restored',
      'restoreEnd.restart.unchanged',
      'restoreEnd.restart.unclear',
      'restoreEnd.undone.nextDevice',
    ],
  'Only mentions an earlier restart and advises none.': [
    'folderFallback.cause.database',
    'folderFallback.cause.storedFiles',
  ],
  // `folderFallback.restartFirst` shows only for `no-handle`: SQLite could not open the database.
  'No data is open when it shows, so no form is and no photo can be taken.': [
    'backup.unavailable.notOpened',
    'backup.unavailable.storageFull',
    'folderFallback.restartFirst',
    'restoreWithoutData.end.noResult',
    'restoreWithoutData.end.restart.unchanged',
    'restoreWithoutData.end.restart.unclear',
    'routeEntity.dataUnavailable',
    'safeMode.message.dataFolderUnexpected',
    'safeMode.message.migrationFailed',
    'safeMode.message.repairFailed',
    'safeMode.message.restartRequired',
    'safeMode.message.snapshotFailed',
    'safeMode.message.unexpected',
    'safeModeBackupConfirmation.message.notShareable',
    'safeModeBackupConfirmation.message.olderShareable',
    'safeModeBackupConfirmation.message.unknown',
    'safeModeBackupConfirmation.shareFailed.message',
  ],
  // `restoreConfirmation.unsavedInput` asks to save everything before the restore.
  'It covers every screen and cannot be left, so nobody could still write anything down.': [
    'shownRestore.stuck.message',
  ],
};

type Texts = { readonly [key: string]: string | Texts };

/** Every text of `de.ts` with its key. */
function textsOf(texts: Texts, prefix = ''): readonly (readonly [string, string])[] {
  return Object.entries(texts).flatMap(([key, value]) =>
    typeof value === 'string'
      ? [[`${prefix}${key}`, value] as const]
      : textsOf(value, `${prefix}${key}.`),
  );
}

const asksToClose = (text: string): boolean => CLOSE_APP.test(text) || RESTART.test(text);

function warnsFirst(text: string): boolean {
  const warning = text.indexOf(WARNING);
  const advice = text.search(CLOSE_APP);
  return warning !== -1 && (advice === -1 || warning < advice);
}

// A form or a new photo in another tab can be open while the text shows (#758, #766).
describe('a text that asks to close or restart the app', () => {
  const keysWithoutWarning = textsOf(de)
    .filter(([, text]) => asksToClose(text) && !warnsFirst(text))
    .map(([key]) => key);
  const exceptions = Object.values(WITHOUT_WARNING).flat();

  it('warns first of what is lost, unless it is listed here with a reason', () => {
    expect(keysWithoutWarning.filter((key) => !exceptions.includes(key))).toEqual([]);
  });

  it('is listed only once, and only while it needs to be', () => {
    expect([...exceptions].sort()).toEqual(
      keysWithoutWarning.filter((key) => exceptions.includes(key)).sort(),
    );
  });

  it.each([
    'Heimro ganz schließen und wieder öffnen.',
    'Dann diese Seite verlassen und Heimro ganz schließen: die App-Übersicht öffnen.',
    'Heimro neu starten; bleibt der Hinweis, den Support kontaktieren.',
    'Die App beenden und wieder öffnen.',
    'Klappt es wieder nicht, kann ein Neustart von Heimro helfen.',
  ])('is found: %s', (text) => {
    expect(asksToClose(text)).toBe(true);
  });

  it.each([
    'Heimro dabei nicht schließen, sonst geht dieses Foto verloren.',
    'Andere Apps mit Kamera schließen und erneut versuchen.',
    'Kommt diese Meldung dann wieder, das Telefon neu starten.',
  ])('is not one: %s', (text) => {
    expect(asksToClose(text)).toBe(false);
  });

  it('does not warn first if the warning comes after the advice', () => {
    expect(warnsFirst(`Heimro ganz schließen. ${WARNING}`)).toBe(false);
    expect(warnsFirst(`${WARNING} Dann Heimro ganz schließen.`)).toBe(true);
  });
});
