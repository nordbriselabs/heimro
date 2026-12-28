import { describe, expect, it } from '@jest/globals';

import { i18n } from '../../../i18n';
import { createFormatters } from '../../../i18n/format';
import { photoSaveFailureMessage } from '../../../services/photos/photo-save-message';
import type { PhotoSaveFailure } from '../../../services/photos/save-photo';

const DEPS = { t: i18n.t, formatNumber: createFormatters('de-DE').number };
const messageOf = (failure: PhotoSaveFailure) => photoSaveFailureMessage({ failure }, DEPS);

/** The buttons and the next step of every kind; a kind without an entry fails the type check. */
const EXPECTED: Readonly<Record<PhotoSaveFailure, readonly [string[], string]>> = {
  'restore-running': [[], 'danach erneut hinzufügen'],
  'source-gone': [['Foto erneut wählen'], 'Das Foto erneut wählen'],
  'content-mismatch': [['Foto erneut wählen'], 'nicht dieselbe wie die gewählte'],
  'low-storage': [['Speicher verwalten', 'Erneut versuchen'], 'weniger als 200 MB frei'],
  'storage-unavailable': [['Erneut versuchen'], 'Ordner für die Fotos'],
  'file-not-written': [['Erneut versuchen'], 'Bilddatei nicht vollständig'],
  'writes-blocked': [['Erneut versuchen'], 'Warten, bis der Vorgang abgeschlossen ist'],
  'target-missing': [['Erneut versuchen'], 'sie wiederherstellen und erneut versuchen'],
  'storage-full': [['Speicher verwalten', 'Erneut versuchen'], 'kein Speicher mehr frei'],
  'row-not-created': [['Erneut versuchen'], 'Fehler gemeldet. Erneut versuchen'],
  'maybe-saved': [
    ['Erneut versuchen'],
    'Heimro prüft dabei zuerst, ob das Foto schon gespeichert ist',
  ],
  'restart-required': [[], 'Heimro ganz schließen'],
  'data-replaced': [[], 'Es erneut hinzufügen'],
};
const KINDS = Object.keys(EXPECTED) as PhotoSaveFailure[];

describe('photoSaveFailureMessage', () => {
  it.each(KINDS)('says what happened and what now for %s', (failure) => {
    const { title, message, actions } = messageOf(failure);
    const [labels, nextStep] = EXPECTED[failure];

    expect(title).toBe(
      failure === 'maybe-saved' ? 'Speichern nicht bestätigt' : 'Foto nicht gespeichert',
    );
    expect(message).toContain(nextStep);
    expect(actions.map(({ label }) => label)).toEqual(labels);
    expect(message).not.toMatch(/[/{}]|photoSave/);
  });

  it.each(KINDS.filter((kind) => kind !== 'restore-running'))(
    'never says for %s that a photo is not saved while it may be',
    (failure) => {
      const { title, message, actions } = photoSaveFailureMessage(
        { failure, maybeSaved: true },
        DEPS,
      );

      expect(title).toBe('Speichern nicht bestätigt');
      expect(message).toMatch(/Foto ist vielleicht (schon|trotzdem) gespeichert/);
      expect(message).not.toMatch(/nicht gespeichert|Foto verloren|[/{}]|photoSave/);
      // Adding it again comes only after looking for it.
      const [beforeAdding = ''] = message.split('erneut hinzufügen');
      expect(beforeAdding === message || beforeAdding.includes('nachsehen. ')).toBe(true);
      expect(actions).toEqual(messageOf(failure).actions);
    },
  );

  it.each([
    [false, 'Oben eine andere Wand wählen und speichern.'],
    // The wall cannot be changed then: the photo may be stored at it.
    [true, 'an einer anderen Wand erneut hinzufügen'],
  ])(
    'leads to the trash and to another wall when the wall is gone (maybe saved: %s)',
    (maybeSaved, otherWall) => {
      const { message } = photoSaveFailureMessage({ failure: 'target-missing', maybeSaved }, DEPS);

      expect(message).toMatch(/unter „Mehr“ im Papierkorb nachsehen\./i);
      expect(message).toContain(otherWall);
      // There is no screen with the photos of the whole home.
      expect(message).not.toContain('Fotos des Zuhauses');
    },
  );

  it('never promises that a retry cannot store the photo twice (ADR-0058)', () => {
    expect(KINDS.map((kind) => messageOf(kind).message).join(' ')).not.toContain('doppelt');
  });

  it('has its own text for every kind', () => {
    expect(new Set(KINDS.map((kind) => messageOf(kind).message)).size).toBe(KINDS.length);
  });
});
