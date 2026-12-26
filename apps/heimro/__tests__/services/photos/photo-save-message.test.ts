import { describe, expect, it } from '@jest/globals';

import { i18n } from '../../../i18n';
import { createFormatters } from '../../../i18n/format';
import { photoSaveFailureMessage } from '../../../services/photos/photo-save-message';
import type { PhotoSaveFailure } from '../../../services/photos/save-photo';

const DEPS = { t: i18n.t, formatNumber: createFormatters('de-DE').number };
const messageOf = (failure: PhotoSaveFailure) => photoSaveFailureMessage({ failure }, DEPS);

/** The buttons and the next step of every kind; a kind without an entry fails the type check. */
const EXPECTED: Readonly<Record<PhotoSaveFailure, readonly [string[], string]>> = {
  'restore-running': [[], 'danach erneut aufnehmen oder erneut auswählen'],
  'low-storage': [['Speicher verwalten', 'Erneut versuchen'], 'weniger als 200 MB frei'],
  'storage-unavailable': [['Erneut versuchen'], 'Ordner für die Fotos'],
  'file-not-written': [['Erneut versuchen'], 'Bilddatei nicht vollständig'],
  'writes-blocked': [['Erneut versuchen'], 'Warten, bis der Vorgang abgeschlossen ist'],
  'target-missing': [['Erneut versuchen'], 'dort wiederherstellen und erneut versuchen'],
  'storage-full': [['Speicher verwalten', 'Erneut versuchen'], 'kein Speicher mehr frei'],
  'row-not-created': [['Erneut versuchen'], 'Fehler gemeldet. Erneut versuchen'],
  'maybe-saved': [['Erneut versuchen'], 'speichert das Foto nicht doppelt'],
  'restart-required': [[], 'Heimro ganz schließen'],
  'data-replaced': [[], 'erneut aufnehmen oder erneut auswählen'],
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
      // Taking it again comes only after looking for it.
      const [beforeRetake = ''] = message.split('erneut aufnehmen');
      expect(beforeRetake === message).toBe(!message.includes('erneut aufnehmen'));
      expect(beforeRetake === message || beforeRetake.includes('nachsehen. Nur wenn')).toBe(true);
      expect(actions).toEqual(messageOf(failure).actions);
    },
  );

  it('names the next step for a place that is gone for good while the photo may be saved', () => {
    const { message } = photoSaveFailureMessage(
      { failure: 'target-missing', maybeSaved: true },
      DEPS,
    );
    const [, goneForGood = ''] = message.split('Gibt es die Stelle nicht mehr, ');

    expect(goneForGood).toMatch(/^abbrechen und zuerst .* nachsehen\. Nur wenn das Foto dort/);
    expect(goneForGood).toContain('für eine andere Stelle erneut aufnehmen oder erneut auswählen');
  });

  it('has its own text for every kind', () => {
    expect(new Set(KINDS.map((kind) => messageOf(kind).message)).size).toBe(KINDS.length);
  });
});
