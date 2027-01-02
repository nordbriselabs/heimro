import { describe, expect, it } from '@jest/globals';

import { i18n } from '../../../i18n';
import { createDataLock } from '../../../services/backup/data-lock';
import { runDataOperation } from '../../../services/backup/data-operation';
import type { LeftoverCleanupStep } from '../../../services/backup/leftover-cleanup';
import type { RestoreEndAction } from '../../../services/backup/restore-end-message';
import {
  restoreStartMessage,
  type RestoreNotBegun,
} from '../../../services/backup/restore-start-message';
import {
  createFakeLeftoverFiles,
  FAKE_DOCUMENT_DIRECTORY,
} from '../../../test-support/fake-leftover-files';

const CLOSE_APP =
  'Heimro ganz schließen: die App-Übersicht öffnen und Heimro nach oben wegwischen.';
const UNTOUCHED = 'Dieser Versuch hat an den Daten nichts geändert.';
const NO_PROMISE = 'kann ein Neustart von Heimro helfen, sicher ist das aber nicht';
const IF_AGAIN =
  'Kommt diese Meldung dann wieder, das Telefon neu starten. Hilft auch das nicht, den Support kontaktieren.';

type PlainReason = Exclude<RestoreNotBegun['reason'], 'cleanup-failed'>;

const AS_TOLD: readonly RestoreEndAction[] = ['continue'];
const WITH_SUPPORT: readonly RestoreEndAction[] = ['contact-support', 'continue'];
const WITH_RETRY: readonly RestoreEndAction[] = ['retry', 'contact-support', 'continue'];

/** The buttons after each reason; one without an entry fails the type check. */
const EXPECTED: Readonly<Record<PlainReason, readonly RestoreEndAction[]>> = {
  'photo-save-open': AS_TOLD,
  'restore-running': AS_TOLD,
  'restore-recovery-failed': WITH_SUPPORT,
  'data-not-missing': WITH_SUPPORT,
  'restart-required': WITH_SUPPORT,
  'data-folder-unexpected': WITH_SUPPORT,
  'restore-recovery-needed': WITH_SUPPORT,
  'restore-marker': WITH_SUPPORT,
  'earlier-runtime': WITH_SUPPORT,
  'second-connection': WITH_SUPPORT,
  'check-stuck': WITH_SUPPORT,
  'database-not-started': WITH_RETRY,
  'data-folder-unknown': WITH_RETRY,
  'process-state-unknown': WITH_RETRY,
};
const REASONS = Object.keys(EXPECTED) as PlainReason[];

const cleanupFailed = (...failedSteps: LeftoverCleanupStep[]): RestoreNotBegun => ({
  status: 'refused',
  reason: 'cleanup-failed',
  code: 'leftoverCleanupFailed',
  failedSteps,
});
const refused = (reason: PlainReason): RestoreNotBegun => ({ status: 'refused', reason });

function show(refusal: RestoreNotBegun) {
  const { title, lines, actions } = restoreStartMessage(refusal, i18n.t);
  return { title, text: lines.join('\n'), actions: actions.map(({ action }) => action) };
}

const EVERY_REFUSAL: readonly (readonly [string, RestoreNotBegun])[] = [
  ...REASONS.map((reason) => [reason, refused(reason)] as const),
  ['cleanup-failed', cleanupFailed('backup-work')],
  ['cleanup-failed at a marker', cleanupFailed('restore-marker')],
];

describe('restoreStartMessage', () => {
  it.each(EVERY_REFUSAL)('says why, what became of the data and what now: %s', (_, refusal) => {
    const { title, text, actions } = show(refusal);

    expect(title).toBe('Wiederherstellung nicht gestartet');
    expect(text).toContain(UNTOUCHED);
    expect(actions.at(-1)).toBe('continue');
    expect(text).not.toMatch(/[/{}]|restoreStart|restoreEnd|data[.]/);
  });

  it.each(EVERY_REFUSAL)('blames no backup and deletes nothing: %s', (_, refusal) => {
    const { text } = show(refusal);

    expect(text).not.toContain('beschädigt');
    expect(text.replaceAll('Die App nicht löschen und nicht neu installieren', '')).not.toMatch(
      /löschen|installieren/,
    );
  });

  it.each(EVERY_REFUSAL)('names a retry exactly if it has the button: %s', (_, refusal) => {
    const { text, actions } = show(refusal);

    expect(text.includes('Erneut versuchen')).toBe(actions.includes('retry'));
  });

  it.each(EVERY_REFUSAL)('names the support exactly if it has the button: %s', (_, refusal) => {
    const { text, actions } = show(refusal);

    expect(text.includes('den Support kontaktieren')).toBe(actions.includes('contact-support'));
  });

  // #747
  it.each(EVERY_REFUSAL.filter(([, refusal]) => show(refusal).text.includes(CLOSE_APP)))(
    'warns of a photo that was just taken, too, before it asks to close the app: %s',
    (_, refusal) => {
      const { text } = show(refusal);

      const warning = text.indexOf(
        'gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto.',
      );
      const advice = text.indexOf('ein fehlendes Foto danach neu aufnehmen.');
      expect(warning).toBeGreaterThan(-1);
      expect(advice).toBeGreaterThan(warning);
      expect(text.indexOf(CLOSE_APP)).toBeGreaterThan(advice);
    },
  );

  it.each(REASONS)('has the right buttons for %s', (reason) => {
    expect(show(refused(reason)).actions).toEqual(EXPECTED[reason]);
  });

  it('labels every button', () => {
    expect(restoreStartMessage(refused('data-folder-unknown'), i18n.t).actions).toEqual([
      { action: 'retry', label: 'Erneut versuchen' },
      { action: 'contact-support', label: 'Support kontaktieren' },
      { action: 'continue', label: 'Weiter' },
    ]);
  });
});

describe('a refusal that only a restart can end', () => {
  it.each<[string, RestoreNotBegun]>([
    ['restart-required', refused('restart-required')],
    ['data-folder-unexpected', refused('data-folder-unexpected')],
    ['restore-recovery-needed', refused('restore-recovery-needed')],
    ['restore-marker', refused('restore-marker')],
    ['earlier-runtime', refused('earlier-runtime')],
    ['second-connection', refused('second-connection')],
    ['check-stuck', refused('check-stuck')],
    ['a stuck marker', cleanupFailed('restore-marker')],
    ['a stuck data.previous', cleanupFailed('data-previous')],
    ['a stuck data.failed', cleanupFailed('data-failed')],
    ['a stuck marker among others', cleanupFailed('pending-zip', 'restore-marker')],
  ])('names the restart at once, then a further way out: %s', (_, refusal) => {
    const { text, actions } = show(refusal);

    expect(text).toContain(CLOSE_APP);
    expect(text.indexOf('gehen beim Schließen von Heimro verloren')).toBeLessThan(
      text.indexOf(CLOSE_APP),
    );
    expect(text.indexOf('Danach die Wiederherstellung erneut starten')).toBeGreaterThan(
      text.indexOf(CLOSE_APP),
    );
    expect(text).toContain(IF_AGAIN);
    expect(actions).toEqual(WITH_SUPPORT);
  });
});

describe('a refusal that a new try can end', () => {
  it.each<[string, RestoreNotBegun]>([
    ['database-not-started', refused('database-not-started')],
    ['data-folder-unknown', refused('data-folder-unknown')],
    ['process-state-unknown', refused('process-state-unknown')],
    ['cleanup-failed', cleanupFailed('restore-staging', 'pending-zip')],
  ])('names the restart second, without a promise: %s', (_, refusal) => {
    const { text, actions } = show(refusal);

    expect(text.indexOf('Erneut versuchen')).toBeLessThan(text.indexOf(NO_PROMISE));
    expect(text.indexOf(NO_PROMISE)).toBeLessThan(text.indexOf(CLOSE_APP));
    expect(text).toContain(IF_AGAIN);
    expect(actions).toEqual(WITH_RETRY);
  });

  // Goes past `beginRestore`, which refuses without a start in the slot: `heldStart` gives none here, so
  // the cleanup runs and stops by itself.
  it('claims only that the try changed nothing if the data itself is missing', async () => {
    const files = createFakeLeftoverFiles();
    files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/restore-staging/home.db`);
    const before = files.entries();

    const outcome = await runDataOperation(
      {
        kind: 'restore',
        lock: createDataLock(),
        heldStart: () => undefined,
        cleanup: {
          files,
          now: () => 1_000,
          reportError: () => undefined,
          snapshotWritesSettled: () => true,
        },
      },
      async () => 'restored',
    );

    if (outcome.status !== 'cleanup-failed') throw new Error('the cleanup should have failed');
    expect(files.entries()).toEqual(before);
    const { text } = show(cleanupFailed(...outcome.failedSteps));
    expect(text).toContain(UNTOUCHED);
    expect(text).not.toMatch(/unverändert|Daten sind sicher/);
    expect(text).toContain('Die App nicht löschen und nicht neu installieren');
  });
});

describe('a refusal with a step before the restore', () => {
  it('names both places of a photo or document that is not saved', () => {
    const { text } = show(refused('photo-save-open'));

    expect(text).toContain('Ein neues Foto oder Dokument ist noch nicht fertig gespeichert');
    expect(text).toContain('speichern oder verwerfen');
    expect(text).toContain('Ein Foto wartet unter „Home“');
    expect(text).toContain('ein Dokument unter „Dokumente“ oder „Home“');
  });

  // #719: if the photo screen never opened, neither place has anything.
  it('leads to a restart if nothing is to be seen there, with the warning before it', () => {
    const { text } = show(refused('photo-save-open'));

    const nothing = text.indexOf('Ist dort nichts davon zu sehen');
    const warning = text.indexOf('gehen beim Schließen von Heimro verloren');
    expect(nothing).toBeGreaterThan(text.indexOf('Ein Foto wartet unter „Home“'));
    expect(warning).toBeGreaterThan(nothing);
    expect(text.indexOf(CLOSE_APP)).toBeGreaterThan(warning);
  });

  // #741
  it('warns that closing the app can lose a photo that was just taken, too', () => {
    const { text } = show(refused('photo-save-open'));

    expect(text).toContain(
      'gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto.',
    );
  });

  it('never asks to close the app while another restore runs', () => {
    const { text } = show(refused('restore-running'));

    expect(text).toContain('Heimro so lange offen lassen');
    expect(text).not.toContain(CLOSE_APP);
  });

  // #726: the page offers no restore while remains are there that only the next start clears.
  it('names the restart after the page if data may be there', () => {
    const { text } = show(refused('data-not-missing'));

    expect(text).toMatch(/Seite „Backup und Wiederherstellung“ neu öffnen/);
    expect(text).toMatch(/Fehlt dort der Knopf „Backup wiederherstellen“/);
    expect(text.indexOf('neu öffnen')).toBeLessThan(text.indexOf(CLOSE_APP));
    // Before the step that loses them (#719).
    const warning = text.indexOf('gehen beim Schließen von Heimro verloren');
    expect(warning).toBeGreaterThan(text.indexOf('Fehlt dort der Knopf'));
    expect(warning).toBeLessThan(text.indexOf(CLOSE_APP));
    expect(text.indexOf(CLOSE_APP)).toBeLessThan(text.indexOf('den Support kontaktieren'));
  });

  it('leads to safe mode on Home after a repair that did not finish', () => {
    expect(show(refused('restore-recovery-failed')).text).toContain('Unter „Home“ steht');
  });
});
