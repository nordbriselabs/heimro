import { describe, expect, it } from '@jest/globals';

import { i18n } from '../../../i18n';
import { createFormatters } from '../../../i18n/format';
import {
  documentOpenMessage,
  type DocumentOpenProblem,
} from '../../../services/documents/document-open-message';
import { MAX_PDF_BYTES } from '../../../services/documents/verified-pdf';

const DEPS = { t: i18n.t, formatNumber: createFormatters('de-DE').number };

/** What was wrong and the next step, per code; a code without an entry fails the type check. */
const TEXTS: Readonly<Record<DocumentOpenProblem['code'], readonly [string, string]>> = {
  'file-missing': ['fehlt auf dem Gerät', 'als neues Dokument hinzufügen'],
  'content-mismatch': ['kein vollständiges PDF', 'als neues Dokument hinzufügen'],
  'too-large': ['bis 50 MB', 'Eine kleinere Fassung'],
  'insufficient-storage': ['mindestens 1.235 MB', 'das PDF erneut öffnen'],
  'no-viewer': ['Keine App auf diesem Gerät', 'Eine App installieren'],
  'cannot-preview': ['kann dieses PDF nicht anzeigen', 'als neues Dokument hinzufügen'],
  'copy-differs': ['unerwarteter Fehler', 'das PDF erneut öffnen'],
  'io-failed': ['unerwarteter Fehler', 'das PDF erneut öffnen'],
  'refused-path': ['unerwarteter Fehler', 'das PDF erneut öffnen'],
  // On iOS also the answer while a preview is still open.
  failed: ['unerwarteter Fehler', 'Ist noch ein PDF geöffnet, es zuerst schließen'],
};
const NUMBERS = { maxBytes: MAX_PDF_BYTES, bytesNeeded: 1_234_000_001, bytesAvailable: 0 };

describe('documentOpenMessage', () => {
  it.each(Object.entries(TEXTS))('says for %s what was wrong and what now', (code, texts) => {
    const shown = documentOpenMessage({ code, ...NUMBERS } as DocumentOpenProblem, DEPS);

    expect(shown.title).toBe('PDF nicht geöffnet');
    for (const text of texts) expect(shown.message).toContain(text);
    // No path, no unfilled value, no key and no code.
    expect(shown.message).not.toMatch(/[/{}]|documentOpen/);
    expect(shown.message).not.toContain(` ${code}`);
    expect(shown.offersManageStorage).toBe(code === 'insufficient-storage');
  });
});
