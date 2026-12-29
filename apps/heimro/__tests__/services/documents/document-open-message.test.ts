import { describe, expect, it } from '@jest/globals';

import { i18n } from '../../../i18n';
import { createFormatters } from '../../../i18n/format';
import {
  documentOpenMessage,
  documentShareMessage,
  type DocumentOpenProblem,
} from '../../../services/documents/document-open-message';
import { MAX_PDF_BYTES } from '../../../services/documents/verified-pdf';

const DEPS = { t: i18n.t, formatNumber: createFormatters('de-DE').number };

/** What was wrong and the next step, per code; a code without an entry fails the type check. */
type Texts = Readonly<Record<DocumentOpenProblem['code'], readonly [string, string]>>;

const OPEN_TEXTS: Texts = {
  'file-missing': ['fehlt auf dem Gerät', 'als neues Dokument hinzufügen'],
  'content-mismatch': ['kein vollständiges PDF', 'als neues Dokument hinzufügen'],
  'too-large': ['bis 50 MB', 'Eine kleinere Fassung'],
  'insufficient-storage': ['mindestens 1.235 MB', 'das PDF erneut öffnen'],
  'no-viewer': ['Keine App auf diesem Gerät', 'Oder das Dokument teilen'],
  'cannot-preview': ['kann dieses PDF nicht anzeigen', 'Das Dokument teilen'],
  'copy-differs': ['unerwarteter Fehler', 'das PDF erneut öffnen'],
  'io-failed': ['unerwarteter Fehler', 'das PDF erneut öffnen'],
  'refused-path': ['unerwarteter Fehler', 'das PDF erneut öffnen'],
  // On iOS also the answer while a preview is still open.
  failed: ['unerwarteter Fehler', 'Ist noch ein PDF geöffnet, es zuerst schließen'],
};
const SHARE_FAILED = ['konnte das Teilen nicht öffnen', 'Das Dokument erneut teilen'] as const;
const SHARE_TEXTS: Texts = {
  'file-missing': ['fehlt auf dem Gerät', 'als neues Dokument hinzufügen'],
  'content-mismatch': ['etwas anderes als erwartet', 'als neues Dokument hinzufügen'],
  'too-large': ['bis 50 MB', 'Eine kleinere Fassung'],
  'insufficient-storage': ['mindestens 1.235 MB', 'das Dokument erneut teilen'],
  'no-viewer': SHARE_FAILED,
  'cannot-preview': SHARE_FAILED,
  'copy-differs': SHARE_FAILED,
  'io-failed': SHARE_FAILED,
  'refused-path': SHARE_FAILED,
  failed: SHARE_FAILED,
};
const NUMBERS = { maxBytes: MAX_PDF_BYTES, bytesNeeded: 1_234_000_001, bytesAvailable: 0 };

describe.each([
  ['documentOpenMessage', documentOpenMessage, 'PDF nicht geöffnet', OPEN_TEXTS],
  ['documentShareMessage', documentShareMessage, 'Dokument nicht geteilt', SHARE_TEXTS],
] as const)('%s', (_name, messageOf, title, allTexts) => {
  it.each(Object.entries(allTexts))('says for %s what was wrong and what now', (code, texts) => {
    const shown = messageOf({ code, ...NUMBERS } as DocumentOpenProblem, DEPS);

    expect(shown.title).toBe(title);
    for (const text of texts) expect(shown.message).toContain(text);
    // No path, no unfilled value, no key and no code.
    expect(shown.message).not.toMatch(/[/{}]|documentOpen|documentShare/);
    expect(shown.message).not.toContain(` ${code}`);
    expect(shown.offersManageStorage).toBe(code === 'insufficient-storage');
    // "Teilen" is the way out where the device shows no PDF, never after sharing itself failed.
    const isUnshowable = code === 'no-viewer' || code === 'cannot-preview';
    expect(shown.offersShare).toBe(messageOf === documentOpenMessage && isUnshowable);
  });
});
