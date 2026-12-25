import { describe, expect, it, jest } from '@jest/globals';

import type { BackupReport } from '../../../services/backup/backup-service';
import {
  askFolderFallback,
  type FolderFallbackOffer,
  type FolderFallbackQuestions,
} from '../../../services/backup/restore-folder-fallback';

// The second confirmation of the folder fallback (#362). What follows after the "yes" runs over real
// files in `restore-chosen-folder.test.ts`.

const NO_HANDLE: FolderFallbackOffer = { status: 'folder-fallback-offered', reason: 'no-handle' };
const UNREADABLE: FolderFallbackOffer = {
  status: 'folder-fallback-offered',
  reason: 'unreadable',
  unreadable: { kind: 'stored-files', bytesAvailable: 9_000_000_000 },
  failure: { code: 'archive-failed', step: 'B7', reason: 'error' },
};

const OFFERS: [string, FolderFallbackOffer, FolderFallbackOffer['reason']][] = [
  ['a database SQLite cannot read', NO_HANDLE, 'unreadable'],
  ['data that stayed unreadable', UNREADABLE, 'no-handle'],
];

function setUp(answer: () => Promise<boolean>) {
  const signal = { aborted: false };
  const reports: BackupReport[] = [];
  const questions = {
    'no-handle': jest.fn<FolderFallbackQuestions['no-handle']>(answer),
    unreadable: jest.fn<FolderFallbackQuestions['unreadable']>(answer),
  };
  const report = (entry: BackupReport): void => {
    reports.push(entry);
  };
  return { signal, reports, questions, report };
}

describe.each(OFFERS)('the question for %s', (_label, offer, otherReason) => {
  it('is the only one asked, and a "yes" confirms its offer', async () => {
    const asked = setUp(() => Promise.resolve(true));

    expect(await askFolderFallback({ offer, ...asked })).toEqual({ status: 'confirmed', offer });

    expect(asked.questions[offer.reason].mock.calls).toEqual([[offer]]);
    expect(asked.questions[otherReason]).not.toHaveBeenCalled();
    expect(asked.reports).toEqual([]);
  });

  it('ends the restore after a "no", which is no error', async () => {
    const asked = setUp(() => Promise.resolve(false));

    expect(await askFolderFallback({ offer, ...asked })).toEqual({ status: 'declined' });
    expect(asked.reports).toEqual([]);
  });

  it.each([
    ['rejects', () => Promise.reject(new Error('test: /secret/path'))],
    [
      'throws',
      () => {
        throw new Error('test: /secret/path');
      },
    ],
  ])('is no "yes" if it %s', async (_how, answer: () => Promise<boolean>) => {
    const asked = setUp(answer);

    expect(await askFolderFallback({ offer, ...asked })).toEqual({ status: 'declined' });
    expect(asked.reports).toEqual([
      {
        name: 'FolderFallbackQuestionFailed',
        code: 'folderFallbackQuestionFailed',
        step: 'R8-confirm',
      },
    ]);
  });

  it('is not asked after a cancel', async () => {
    const asked = setUp(() => Promise.resolve(true));
    asked.signal.aborted = true;

    expect(await askFolderFallback({ offer, ...asked })).toEqual({ status: 'cancelled' });
    expect(asked.questions[offer.reason]).not.toHaveBeenCalled();
  });

  it.each([true, false])('gives way to a cancel while it is open (answer %s)', async (answer) => {
    const asked = setUp(() => {
      asked.signal.aborted = true;
      return Promise.resolve(answer);
    });

    expect(await askFolderFallback({ offer, ...asked })).toEqual({ status: 'cancelled' });
  });
});

it('never throws because of the reporter', async () => {
  const asked = setUp(() => Promise.reject(new Error('test: question')));
  const report = () => {
    throw new Error('test: logger');
  };

  expect(await askFolderFallback({ offer: NO_HANDLE, ...asked, report })).toEqual({
    status: 'declined',
  });
});
