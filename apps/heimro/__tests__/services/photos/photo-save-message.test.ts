import { describe, expect, it } from '@jest/globals';

import { i18n } from '../../../i18n';
import { createFormatters } from '../../../i18n/format';
import { photoSaveFailureMessage } from '../../../services/photos/photo-save-message';
import type { PhotoSaveFailure } from '../../../services/photos/save-photo';

const messageOf = (failure: PhotoSaveFailure) =>
  photoSaveFailureMessage(failure, {
    t: i18n.t,
    formatNumber: createFormatters('de-DE').number,
  });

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

  it('has its own text for every kind', () => {
    expect(new Set(KINDS.map((kind) => messageOf(kind).message)).size).toBe(KINDS.length);
  });
});
