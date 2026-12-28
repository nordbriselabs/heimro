import { describe, expect, it } from '@jest/globals';

import { i18n } from '../../../i18n';
import { backupFilePickMessage } from '../../../services/backup/backup-file-pick-message';
import type { FilePickFailure } from '../../../services/files/expo-document-picker';

/** The next step of every failure; one without an entry fails the type check. */
const NEXT_STEP: Readonly<Record<FilePickFailure, string>> = {
  'no-picker': 'die App „Dateien“ deaktiviert ist, und sie aktivieren',
  busy: 'Einen Moment warten',
  unreadable: 'mit dem Internet verbinden oder die Datei zuerst auf dem Gerät speichern',
  'storage-full': 'nicht mehr benötigte Apps löschen',
  failed: 'Die Datei erneut wählen',
};

describe('backupFilePickMessage', () => {
  it.each(Object.keys(NEXT_STEP) as FilePickFailure[])(
    'says for %s what happened and how it goes on',
    (failure) => {
      const { title, message, actions } = backupFilePickMessage(failure, i18n.t);

      expect(title).toBe('Datei nicht geladen');
      expect(message).toContain(NEXT_STEP[failure]);
      expect(message).not.toMatch(/[/{}]|backupFilePick/);
      expect(actions.at(-1)).toEqual({ action: 'pick-again', label: 'Datei erneut wählen' });
    },
  );

  it('offers the storage settings only for too little storage', () => {
    const { actions } = backupFilePickMessage('storage-full', i18n.t);

    expect(actions[0]).toEqual({ action: 'manage-storage', label: 'Speicher verwalten' });
    expect(backupFilePickMessage('failed', i18n.t).actions).toHaveLength(1);
  });
});
