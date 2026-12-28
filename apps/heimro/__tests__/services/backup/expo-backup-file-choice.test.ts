// The wiring of the backup file choice: the shared file dialog, and the copy opened read-only.
import { expect, it, jest } from '@jest/globals';

import { createLiveBackupFileChoice } from '../../../services/backup/expo-backup-file-choice';
import { pickFile } from '../../../services/files/expo-document-picker';

jest.mock('expo-file-system', () => ({
  File: class {
    readonly uri: string;
    constructor(fileUri: string) {
      this.uri = fileUri;
    }
    open(mode: string) {
      return { uri: this.uri, mode };
    }
  },
  FileMode: { ReadOnly: 'r' },
}));
jest.mock('../../../services/files/expo-document-picker', () => ({ pickFile: jest.fn() }));

it('opens the copy of the file dialog read-only', async () => {
  const path = '/app/Caches/DocumentPicker/3b241101-e2bb-4255-8caf-4136c566a961.bin';
  const release = jest.fn();
  jest.mocked(pickFile).mockResolvedValue({
    kind: 'picked',
    copy: { path, release, whileReading: (read) => read() },
  });

  const choice = createLiveBackupFileChoice();
  const result = await choice.choose();
  if (result.kind !== 'chosen') throw new Error('expected a file');
  const opened: unknown[] = [];
  result.file.restore(
    (picked) => {
      opened.push(picked.open());
      return null;
    },
    () => false,
  );
  choice.leave();

  expect(opened).toEqual([{ uri: `file://${path}`, mode: 'r' }]);
  expect(release).toHaveBeenCalledTimes(1);
});
