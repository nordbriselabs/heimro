// The one way into every delete of a manual or safety backup on the backup screen (#291): it asks with the
// facts of the lists, and asks nothing while they are not known. Synthetic data only.
import { describe, expect, it, jest } from '@jest/globals';

import {
  askToDeleteManual,
  askToDeleteSafety,
  type ShownBackups,
} from '../../../features/backup/ask-to-delete';
import type { Deletion } from '../../../features/backup/use-deletion';
import type { SafetyDeletion } from '../../../features/backup/use-safety-deletion';
import { i18n } from '../../../i18n';
import { deletionFactsOf } from '../../../services/backup/deletion-facts';
import { safetyDeletionFactsOf } from '../../../services/backup/safety-deletion-facts';
import { keptBackupsOf } from '../../../test-support/kept-backups';
import { safetyBackupsOf } from '../../../test-support/safety-backups';

const kept = keptBackupsOf([{ takenAt: 1, shareablePath: '/manual/1.zip' }]);
const safety = safetyBackupsOf([{ backup: 'safety' }]);
const SHOWN: ShownBackups = { kept, safety, isDataOpen: true };
const { t } = i18n;

function manualDeletion(failed?: ReturnType<Deletion['failedFacts']>) {
  const start = jest.fn<Deletion['start']>();
  const deletion: Deletion = {
    view: { kind: 'none' },
    start,
    failedFacts: () => failed,
    clear: () => undefined,
  };
  return { start, deletion };
}

function safetyDeletion() {
  const ask = jest.fn<SafetyDeletion['ask']>();
  const deletion: SafetyDeletion = {
    view: { kind: 'none' },
    ask,
    repeat: () => undefined,
    clear: () => undefined,
  };
  return { ask, deletion };
}

describe('askToDeleteManual', () => {
  it('always has a question, and keeps the warnings of a delete that failed', () => {
    const facts = deletionFactsOf(kept, 1, { isDataOpen: true });
    if (facts === null) throw new Error('test: no facts');
    const { start, deletion } = manualDeletion({ ...facts, mayHoldMissingFiles: true });

    askToDeleteManual(SHOWN, 1, { deletion, t });

    const [request] = start.mock.calls[0] ?? [];
    expect(request?.question?.title).toBe('Backup löschen?');
    expect(request?.facts).toEqual({ ...facts, mayHoldMissingFiles: true });
    expect(request?.shown).toEqual({ backups: [1], furtherCopies: [] });
  });

  it.each<[string, ShownBackups, number]>([
    ['before the list was read', { ...SHOWN, kept: null }, 1],
    ['if the list cannot be read', { ...SHOWN, kept: { status: 'unreadable' } }, 1],
    ['for one that is not in the list', SHOWN, 2],
  ])('does nothing %s', (_, shown, takenAt) => {
    const { start, deletion } = manualDeletion();

    askToDeleteManual(shown, takenAt, { deletion, t });

    expect(start).not.toHaveBeenCalled();
  });
});

describe('askToDeleteSafety', () => {
  it('asks with the facts of both lists', () => {
    const { ask, deletion } = safetyDeletion();

    askToDeleteSafety(SHOWN, { backup: 'safety' }, { name: 'name', deletion });

    const facts = safetyDeletionFactsOf({ safety, kept, isDataOpen: true }, 'safety');
    expect(ask.mock.calls).toEqual([[{ facts, name: 'name' }]]);
  });

  it.each<[string, ShownBackups]>([
    ['before the safety backups were read', { ...SHOWN, safety: null }],
    ['before the manual backups were read', { ...SHOWN, kept: null }],
    ['for one that is not in the list', { ...SHOWN, safety: safetyBackupsOf([]) }],
  ])('does nothing %s', (_, shown) => {
    const { ask, deletion } = safetyDeletion();

    askToDeleteSafety(shown, { backup: 'safety' }, { name: 'name', deletion });

    expect(ask).not.toHaveBeenCalled();
  });
});
