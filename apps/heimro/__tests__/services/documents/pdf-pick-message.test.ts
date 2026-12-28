import { describe, expect, it } from '@jest/globals';

import { i18n } from '../../../i18n';
import { createFormatters } from '../../../i18n/format';
import {
  maxPdfMegabytes,
  pdfPickMessage,
  type PdfPickProblem,
} from '../../../services/documents/pdf-pick-message';
import { MAX_PDF_BYTES, type PdfCheckFailure } from '../../../services/documents/verified-pdf';
import type { FilePickFailure } from '../../../services/files/expo-document-picker';

const DEPS = { t: i18n.t, formatNumber: createFormatters('de-DE').number };

/** The next step of every kind; a kind without an entry fails the type check. */
const FETCH: Readonly<Record<FilePickFailure, string>> = {
  'no-picker': 'und sie aktivieren',
  busy: 'Einen Moment warten',
  unreadable: 'Das Gerät mit dem Internet verbinden',
  'storage-full': 'Fotos in der Galerie oder nicht mehr benötigte Apps löschen',
  failed: 'Die Datei erneut wählen',
};
const CHECK: Readonly<Record<PdfCheckFailure['kind'], string>> = {
  'not-a-pdf': 'Heimro nimmt PDF-Dateien bis 50 MB und Fotos',
  incomplete: 'noch einmal herunterladen oder exportieren',
  'too-large': 'Heimro nimmt Dateien bis 50 MB',
  empty: 'Datei ist leer',
  'read-failed': 'Die Datei erneut wählen',
};

const failed = Object.entries(FETCH).map(([failure, text]) => ({
  problem: { kind: 'failed', failure } as PdfPickProblem,
  title: 'Datei nicht geladen',
  text,
}));
const refused = Object.entries(CHECK).map(([kind, text]) => ({
  problem: { kind: 'refused', failure: { kind, maxBytes: MAX_PDF_BYTES } } as PdfPickProblem,
  title: 'Datei nicht übernommen',
  text,
}));

describe('pdfPickMessage', () => {
  it.each([...failed, ...refused])(
    'says for $problem what happened and what now',
    ({ problem, title, text }) => {
      const shown = pdfPickMessage(problem, DEPS);

      expect(shown.title).toBe(title);
      expect(shown.message).toContain(text);
      // It also stands below a save that may have worked.
      expect(shown.message).not.toMatch(/nicht gespeichert|[/{}]|pdfPick/);
      expect(shown.actions.map(({ label }) => label)).toEqual(
        problem.kind === 'failed' && problem.failure === 'storage-full'
          ? ['Speicher verwalten', 'Datei erneut wählen']
          : ['Datei erneut wählen'],
      );
    },
  );

  it('names a limit that no file above it passes', () => {
    expect(maxPdfMegabytes() * 1_000_000).toBeLessThanOrEqual(MAX_PDF_BYTES);
    expect(maxPdfMegabytes()).toBe(50);
  });
});
