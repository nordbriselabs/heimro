import { describe, expect, it } from '@jest/globals';

import { i18n } from '../../../i18n';
import { createFormatters } from '../../../i18n/format';
import { documentSaveFailureMessage } from '../../../services/documents/document-save-message';
import type { StoredFileSaveFailure } from '../../../services/files/stored-file-save';
import { photoSaveFailureMessage } from '../../../services/photos/photo-save-message';

const DEPS = { t: i18n.t, formatNumber: createFormatters('de-DE').number };
const messageOf = (failure: StoredFileSaveFailure, maybeSaved?: boolean) =>
  documentSaveFailureMessage({ failure, maybeSaved }, DEPS);

/** The next step of every kind; a kind without an entry fails the type check. */
const EXPECTED: Readonly<Record<StoredFileSaveFailure, string>> = {
  'restore-running': 'danach erneut hinzufügen',
  'source-gone': 'Die Datei erneut wählen',
  'content-mismatch': 'nicht dieselbe wie die gewählte',
  'low-storage': 'weniger als 200 MB frei',
  'storage-unavailable': 'Ordner für die Dokumente',
  'file-not-written': 'Datei nicht vollständig',
  'writes-blocked': 'Warten, bis der Vorgang abgeschlossen ist',
  'target-missing': 'Die Auswahl ändern oder entfernen und erneut versuchen',
  'storage-full': 'kein Speicher mehr frei',
  'row-not-created': 'Fehler gemeldet. Erneut versuchen',
  'maybe-saved': 'Heimro prüft dabei zuerst, ob das Dokument schon gespeichert ist',
  'restart-required': 'Heimro ganz schließen',
  'data-replaced': 'Es erneut hinzufügen',
};
const KINDS = Object.keys(EXPECTED) as StoredFileSaveFailure[];

describe('documentSaveFailureMessage', () => {
  it.each(KINDS)('says for %s what happened and what now, of a document', (failure) => {
    const { title, message, actions } = messageOf(failure);

    expect(title).toBe(
      failure === 'maybe-saved' ? 'Speichern nicht bestätigt' : 'Dokument nicht gespeichert',
    );
    expect(message).toContain(EXPECTED[failure]);
    expect(message).not.toMatch(/Wand|(dieses|das) Foto |[/{}]|documentSave/i);
    expect(actions.map(({ action }) => action)).toEqual(
      photoSaveFailureMessage({ failure }, DEPS).actions.map(({ action }) => action),
    );
  });

  it.each(['source-gone', 'content-mismatch'] as const)(
    'offers for %s to pick the file again, and no retry that could only fail',
    (failure) => {
      for (const maybeSaved of [false, true]) {
        expect(messageOf(failure, maybeSaved).actions).toEqual([
          { action: 'pick-again', label: 'Datei erneut wählen' },
        ]);
      }
    },
  );

  it.each(KINDS.filter((kind) => kind !== 'restore-running'))(
    'never says for %s that a document is not saved while it may be',
    (failure) => {
      const { title, message } = messageOf(failure, true);

      expect(title).toBe('Speichern nicht bestätigt');
      expect(message).toMatch(/Dokument ist vielleicht (schon|trotzdem) gespeichert/);
      expect(message).not.toMatch(/nicht gespeichert|Dokument verloren|Wand|[/{}]|documentSave/);
      // Adding it again comes only after looking for it.
      const [beforeAdding = ''] = message.split('erneut hinzufügen');
      expect(beforeAdding === message || beforeAdding.includes('„Dokumente“ nachsehen. ')).toBe(
        true,
      );
    },
  );

  it.each([false, true])('names what a PDF needs, its size included (maybe: %s)', (maybeSaved) => {
    const problem = { failure: 'low-storage', maybeSaved, neededBytes: 252_428_800 } as const;
    expect(documentSaveFailureMessage(problem, DEPS).message).toContain('weniger als 253 MB frei');
  });

  it.each(['source-gone', 'content-mismatch'] as const)(
    'asks for %s to pick the file again only after looking for the document',
    (failure) => {
      const { message } = messageOf(failure, true);
      expect(message.indexOf('„Dokumente“ nachsehen')).toBeGreaterThan(0);
      expect(message.indexOf('erneut wählen')).toBeGreaterThan(message.indexOf('nachsehen'));
    },
  );

  it('asks for no other choice while the details cannot be changed', () => {
    expect(messageOf('target-missing', true).message).not.toContain('Auswahl');
  });

  it('never promises that a retry cannot store the document twice (ADR-0058)', () => {
    expect(KINDS.map((kind) => messageOf(kind).message).join(' ')).not.toContain('doppelt');
  });
});
