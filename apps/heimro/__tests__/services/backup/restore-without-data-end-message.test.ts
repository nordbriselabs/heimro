import { describe, expect, it } from '@jest/globals';

import { i18n } from '../../../i18n';
import { format } from '../../../i18n/format';
import type { RestoreEnd } from '../../../services/backup/restore-end-message';
import type { RestoreProtection } from '../../../services/backup/restore-to-marker';
import { restoreWithoutDataEndMessage } from '../../../services/backup/restore-without-data-end-message';
import type { RestoreStopCause } from '../../../services/backup/run-restore';
import type { StartedDatabase } from '../../../services/database/start-database';
import { failedStart } from '../../../test-support/failed-start';

// The end of a restore where there was no data (#518, ADR-0057 §3). Synthetic states.

/** What `runRestoreWithoutData` gives: R8 never ran. */
const NO_PROTECTION: RestoreProtection = { missingFiles: null, protectedFolders: [], warnings: [] };
/** The messages read only `status` of a start. */
const READY = { status: { kind: 'ready' } } as unknown as StartedDatabase;
const UNCHANGED = failedStart('data-folder-unexpected');

const show = (end: RestoreEnd | null) => {
  const { title, lines, actions } = restoreWithoutDataEndMessage(end, {
    t: i18n.t,
    formatNumber: format.number,
    formatMoment: String,
  });
  return { title, text: lines.join(' '), actions: actions.map(({ action }) => action) };
};
const undone = (started = UNCHANGED, check: 'files' | 'number' = 'files'): RestoreEnd => ({
  status: 'undone',
  check,
  started,
  protection: NO_PROTECTION,
});
const stopped = (cause: RestoreStopCause, restored = false): RestoreEnd => ({
  status: 'restart-required',
  cause,
  restored,
  repairCanGoOn: false,
  protection: NO_PROTECTION,
});

describe('restored', () => {
  it('says only that the data of the backup is shown', () => {
    const end = {
      status: 'restored',
      missingFiles: 0,
      started: READY,
      protection: NO_PROTECTION,
    } as const;

    expect(show(end)).toEqual({
      title: 'Backup wiederhergestellt',
      text: 'Heimro zeigt jetzt die Daten aus dem Backup.',
      actions: ['continue'],
    });
    expect(show({ ...end, missingFiles: 1234 }).text).toContain(
      '1.234 Fotos oder Dokumente fehlen',
    );
  });

  it('says it if the data could not be opened then', () => {
    const { title, text } = show({
      status: 'restored',
      missingFiles: 0,
      started: failedStart('migration-failed'),
      protection: NO_PROTECTION,
    });

    expect(title).toBe('Backup wiederhergestellt, aber nicht geöffnet');
    expect(text).toMatch(/nicht öffnen.*Die App und ihre Daten nicht löschen/);
  });
});

describe('undone', () => {
  it('says what holds, that newer entries can be in older data, and how to go on', () => {
    const { title, text, actions } = show(undone());

    expect(title).toBe('Wiederherstellung nicht abgeschlossen');
    expect(text).toContain('An den anderen Daten auf dem Gerät hat sich nichts geändert');
    expect(text).toMatch(/auf dem Backup-Bildschirm ältere Daten, können darin neuere Einträge/);
    expect(text).toContain('Die Wiederherstellung erneut starten');
    expect(text).toContain('ein anderes Backup verwenden');
    expect(actions).toEqual(['retry', 'contact-support', 'continue']);
  });

  it('proposes no other backup if the device is the cause', () => {
    expect(show(undone(UNCHANGED, 'number')).text).toMatch(
      /liegt an diesem Gerät, nicht am Backup/,
    );
  });

  it('offers no retry that the start would refuse', () => {
    const { text, actions } = show(undone(failedStart('restore-recovery-failed')));

    expect(text).toMatch(/ganz schließen.*erneut starten/);
    expect(actions).toEqual(['contact-support', 'continue']);
  });
});

describe('the other ends', () => {
  it.each<[string, RestoreEnd | null, RegExp, readonly string[]]>([
    ['cancelled', { status: 'cancelled' }, /nichts übernommen.*erneut starten/, ['continue']],
    ['an error', null, /unerwarteter Fehler.*Erneut/, ['retry', 'contact-support', 'continue']],
  ])('change nothing and say so: %s', (_, end, text, actions) => {
    const message = show(end);

    expect(message.text).toMatch(text);
    expect(message.text).toMatch(/auf dem Gerät hat sich nichts geändert/);
    expect(message.actions).toEqual(actions);
  });

  it.each<[RestoreStopCause, RegExp]>([
    ['check-connection', /bevor Daten aus dem Backup übernommen wurden/],
    ['earlier-restore', /bevor Daten aus dem Backup übernommen wurden/],
    // The number may have landed, so nobody knows before the next start.
    ['R12-number', /kann noch nicht sagen/],
    ['R11-staging', /kann noch nicht sagen/],
    ['rollback-close', /kann noch nicht sagen/],
    ['unexpected', /kann noch nicht sagen/],
  ])('ask for a restart without a promise: %s', (cause, text) => {
    const message = show(stopped(cause));

    expect(message.title).toBe('Bitte Heimro neu starten');
    expect(message.text).toMatch(text);
    expect(message.text).toMatch(/ganz schließen.*keine Daten an, die Wiederherstellung/);
    expect(message.actions).toEqual(['continue']);
  });

  it('asks for a restart once the data of the backup counts, and for no new restore', () => {
    const { title, text } = show(stopped('R11-staging', true));

    expect(title).toBe('Backup wiederhergestellt: bitte Heimro neu starten');
    expect(text).toMatch(/Die Daten aus dem Backup gelten jetzt.*ganz schließen/);
    expect(text).not.toContain('erneut starten');
  });

  it('never speaks of data from before or of a safety backup', () => {
    const causes: RestoreStopCause[] = ['check-connection', 'R12-number', 'R11-staging'];
    const ends = [
      null,
      undone(),
      undone(READY),
      { status: 'cancelled' } as const,
      ...causes.flatMap((cause) => [stopped(cause), stopped(cause, true)]),
    ];
    for (const end of ends) {
      expect(show(end).text).not.toMatch(/bisherige|Sicherheits-Backup|rückgängig|beschädigt/);
    }
  });
});
