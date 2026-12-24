/**
 * The two operations a backup needs besides the leftover cleanup's and `createDirectory`: writing an
 * empty marker file and opening an earlier backup, over the in-memory fake. Outside `__tests__/`,
 * because Jest runs every file there as a test file. Import it from tests only.
 */
import type { ReadableFile } from '../services/backup/backup-archive';
import type { BackupStepFiles } from '../services/backup/backup-service';
import type { FakeLeftoverFiles } from './fake-leftover-files';

/** The operations, and how many opened files are not closed yet. */
export interface FakeMarkerFiles extends Pick<
  BackupStepFiles,
  'createEmptyFile' | 'openForReading'
> {
  openCount(): number;
}

/** `createEmptyFile` and `openForReading` over the entries of `fake`. */
export function fakeMarkerFiles(
  fake: Pick<FakeLeftoverFiles, 'kind' | 'addFile' | 'bytesOf'>,
): FakeMarkerFiles {
  let open = 0;
  return {
    openCount: () => open,
    createEmptyFile: (path) => {
      if (fake.kind(path.slice(0, path.lastIndexOf('/'))) !== 'directory') {
        throw new Error('fake: no parent folder');
      }
      if (fake.kind(path) !== 'missing') throw new Error('fake: entry exists');
      fake.addFile(path);
    },
    openForReading: (path) => {
      const bytes = fake.bytesOf(path);
      if (bytes === undefined) throw new Error('fake: no regular file');
      open += 1;
      const file: ReadableFile = {
        offset: 0,
        size: bytes.length,
        readBytes: (length) => {
          const start = file.offset ?? 0;
          const chunk = bytes.slice(start, start + length);
          file.offset = start + chunk.length;
          return Promise.resolve(chunk);
        },
        close: () => {
          open -= 1;
        },
      };
      return file;
    },
  };
}
