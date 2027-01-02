import { expect, it } from '@jest/globals';

import { i18n } from '../../i18n';

const WARNING =
  'Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen.';
const CLOSE_APP =
  'Heimro ganz schließen: die App-Übersicht öffnen und Heimro nach oben wegwischen.';

// #758: the data can be open while each of them shows, so a form or a new photo in another tab can be, too.
it.each([
  'backup.delete.waiting',
  'backup.delete.nothing.restartRequired',
  'backup.delete.nothing.checkStuck',
  'backup.safety.list.checkStuck',
  'backup.unavailable.restartRequired',
  'backup.unavailable.checkStuck',
  'dataOperation.restartRequired.message',
  'dataOperation.cleanupFailed.message',
  'restoreEnd.noResult',
  'restoreStart.reason.photo-save-open',
  'safeMode.message.repairRestartRequired',
  'safeMode.message.repairRestartRequiredWaysOut',
] as const)('warns of what is lost before it asks to close the app: %s', (key) => {
  const text = i18n.t(key);

  const warning = text.indexOf(WARNING);
  expect(warning).toBeGreaterThan(-1);
  expect(text.indexOf(CLOSE_APP)).toBeGreaterThan(warning);
});
