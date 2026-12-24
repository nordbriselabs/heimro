// The rules for the note `restore-blocked.json` (ADR-0052, addendum point 4). Synthetic data.
import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import type { BackupReport } from '../../../services/backup/backup-service';
import {
  endBlockedNote,
  endDatabaseNote,
  rememberOutlivedRestart,
  takeBlockedNote,
  writeBlockedNote,
  type BlockedNoteFiles,
  type RestoreBlockedScope,
} from '../../../services/backup/restore-blocked-note';
import { createFakeFileStat, type FakeFileStat } from '../../../test-support/fake-file-stat';

const CACHE = '/app/Caches';
const NOTE = `${CACHE}/restore-blocked.json`;
const BUILD = '1.4.0+12';
const NONE = { kind: null, gone: true };
const STUCK = { kind: null, gone: false };

let stat: FakeFileStat;
let files: BlockedNoteFiles;
let scope: RestoreBlockedScope;
let report: jest.Mock<(entry: BackupReport) => void>;

const options = (build = BUILD) => ({ loadFiles: () => files, build, report, scope });

/** The app was closed and started again: only the files stay. */
function restart(): void {
  scope = {};
}

const text = (fields: object): string => JSON.stringify(fields);

beforeEach(() => {
  stat = createFakeFileStat();
  stat.addDirectory(CACHE);
  files = {
    cacheDirectory: CACHE,
    fileStat: stat,
    readText: (path) => {
      const found = stat.textAt(path);
      if (found === null) throw new Error('test: /secret/path');
      return found;
    },
    createText: (path, content) => {
      if (stat.lstat(path) !== null) throw new Error('test: exists');
      stat.addTextFile(path, content);
    },
    removeFile: (path) => stat.remove(path),
  };
  report = jest.fn();
  restart();
});

describe('taking the note', () => {
  it('finds none', () => {
    expect(takeBlockedNote(options())).toEqual(NONE);
    expect(report).not.toHaveBeenCalled();
  });

  it('gives the kind once, after a restart, and leaves nothing behind', () => {
    writeBlockedNote(options(), 'setup:SQLITE_IOERR');
    expect(stat.textAt(NOTE)).toBe(text({ kind: 'setup:SQLITE_IOERR', build: BUILD }));
    restart();

    expect(takeBlockedNote(options())).toEqual({ kind: 'setup:SQLITE_IOERR', gone: true });
    expect(stat.lstat(NOTE)).toBeNull();
    restart();
    expect(takeBlockedNote(options())).toEqual(NONE);
  });

  it('never counts one of the same runtime, but deletes it', () => {
    writeBlockedNote(options(), 'open');

    expect(takeBlockedNote(options())).toEqual(NONE);
    expect(stat.lstat(NOTE)).toBeNull();
  });

  it.each([
    ['another build', BUILD, '1.4.0+13'],
    ['the unknown build', 'unknown', 'unknown'],
  ])('deletes one of %s without counting it', (_label, written, installed) => {
    writeBlockedNote(options(written), 'open');
    restart();

    expect(takeBlockedNote(options(installed))).toEqual(NONE);
    expect(stat.lstat(NOTE)).toBeNull();
  });

  it.each([
    ['cut short', '{"kind":"open","bui'],
    ['empty', ''],
    ['no object', 'null'],
    ['a text', '"open"'],
    ['of an unknown kind', text({ kind: 'toString', build: BUILD })],
    ['of the dropped kind setup:none', text({ kind: 'setup:none', build: BUILD })],
    ['without a kind', text({ build: BUILD })],
    ['without a build', text({ kind: 'open' })],
    ['too large', text({ kind: 'open', build: BUILD, more: 'x'.repeat(1024) })],
  ])('deletes one that is %s without counting it', (_label, content) => {
    stat.addTextFile(NOTE, content);

    expect(takeBlockedNote(options())).toEqual(NONE);
    expect(stat.lstat(NOTE)).toBeNull();
  });

  it('leaves a folder and a link alone, and says that the name is taken', () => {
    const target = `${CACHE}/target.json`;
    stat.addTextFile(target, text({ kind: 'open', build: BUILD }));
    stat.addSymlink(NOTE, target);
    expect(takeBlockedNote(options())).toEqual(STUCK);
    expect(stat.textAt(target)).not.toBeNull();
    stat.remove(NOTE);

    stat.addTextFile(`${NOTE}/inside`, 'x');
    restart();
    expect(takeBlockedNote(options())).toEqual(STUCK);
    expect(stat.textAt(`${NOTE}/inside`)).toBe('x');
  });

  it('never counts one it cannot delete, also not once deleting works again', () => {
    stat.addTextFile(NOTE, text({ kind: 'open', build: BUILD }));
    const working = files;
    files = {
      ...working,
      removeFile: () => {
        throw new Error('test: /secret/path');
      },
    };
    expect(takeBlockedNote(options())).toEqual(STUCK);
    expect(report).toHaveBeenCalledWith({
      name: 'Error',
      code: 'error',
      step: 'restore-blocked-note',
    });

    files = working;
    expect(takeBlockedNote(options())).toEqual(NONE);
  });

  it('never counts one that is still there after the delete', () => {
    stat.addTextFile(NOTE, text({ kind: 'open', build: BUILD }));
    files = { ...files, removeFile: () => undefined };

    expect(takeBlockedNote(options())).toEqual(STUCK);
  });

  it('does not throw if the file access cannot be loaded or reporting fails', () => {
    const loadFiles = () => {
      throw new Error('test: no module');
    };
    report.mockImplementation(() => {
      throw new Error('test: logger');
    });

    expect(takeBlockedNote({ ...options(), loadFiles })).toEqual(STUCK);
  });
});

describe('what this runtime remembers', () => {
  it('gives the kind once more, also without a note', () => {
    writeBlockedNote(options(), 'open');
    rememberOutlivedRestart(options(), 'open');
    expect(takeBlockedNote(options())).toEqual({ kind: 'open', gone: true });
    expect(takeBlockedNote(options())).toEqual(NONE);
    expect(stat.lstat(NOTE)).toBeNull();

    rememberOutlivedRestart(options(), 'open');
    expect(takeBlockedNote(options())).toEqual({ kind: 'open', gone: true });
  });

  it('does not count while a note cannot be deleted, nor after that', () => {
    writeBlockedNote(options(), 'open');
    rememberOutlivedRestart(options(), 'open');
    const working = files;
    files = { ...working, removeFile: () => undefined };
    expect(takeBlockedNote(options())).toEqual(STUCK);

    files = working;
    expect(takeBlockedNote(options())).toEqual(NONE);
  });

  it.each(['stored-files', 'open'] as const)('ends with the note after a backup (%s)', (kind) => {
    rememberOutlivedRestart(options(), kind);

    expect(endBlockedNote(options())).toBe(true);

    expect(takeBlockedNote(options())).toEqual(NONE);
  });

  it('ends once home.db was opened, unless it is about stored files', () => {
    rememberOutlivedRestart(options(), 'open');
    endDatabaseNote(options());
    expect(takeBlockedNote(options())).toEqual(NONE);

    writeBlockedNote(options(), 'stored-files');
    rememberOutlivedRestart(options(), 'stored-files');
    endDatabaseNote(options());
    expect(takeBlockedNote(options())).toEqual({ kind: 'stored-files', gone: true });
  });
});

describe('writing the note', () => {
  it('says whether the note can count after a restart', () => {
    expect(writeBlockedNote(options(), 'open')).toBe(true);
    stat.remove(NOTE);
    expect(writeBlockedNote(options('unknown'), 'open')).toBe(false);
    expect(report).not.toHaveBeenCalled();
  });

  it('reports a write that fails, and one that reads back as something else', () => {
    stat.addTextFile(NOTE, 'taken');
    expect(writeBlockedNote(options(), 'open')).toBe(false);
    expect(stat.textAt(NOTE)).toBe('taken');

    stat.remove(NOTE);
    files = { ...files, readText: () => '' };
    expect(writeBlockedNote(options(), 'open')).toBe(false);
    expect(report.mock.calls.map(([{ name }]) => name)).toEqual([
      'Error',
      'BlockedNoteNotReadBackError',
    ]);
  });
});

describe('ending the note', () => {
  it.each(['stored-files', 'open'] as const)('deletes one of kind %s after a backup', (kind) => {
    stat.addTextFile(NOTE, text({ kind, build: BUILD }));

    expect(endBlockedNote(options())).toBe(true);

    expect(stat.lstat(NOTE)).toBeNull();
  });

  it('says so if the note is still there', () => {
    stat.addTextFile(NOTE, text({ kind: 'open', build: BUILD }));
    files = { ...files, removeFile: () => undefined };

    expect(endBlockedNote(options())).toBe(false);
  });

  it.each([
    ['a kind of home.db', text({ kind: 'file-facts', build: 'another' })],
    ['an unreadable text', '{'],
  ])('deletes one with %s once home.db was opened', (_label, content) => {
    stat.addTextFile(NOTE, content);

    endDatabaseNote(options());

    expect(stat.lstat(NOTE)).toBeNull();
  });

  it('keeps one about stored files, which still counts, when home.db was opened', () => {
    stat.addTextFile(NOTE, text({ kind: 'stored-files', build: BUILD }));

    endDatabaseNote(options());

    expect(takeBlockedNote(options())).toEqual({ kind: 'stored-files', gone: true });
  });

  it('keeps one it could not delete from counting later in this runtime', () => {
    stat.addTextFile(NOTE, text({ kind: 'open', build: BUILD }));
    const working = files;
    files = {
      ...working,
      removeFile: () => {
        throw new Error('test: EIO');
      },
    };
    endDatabaseNote(options());
    files = working;

    expect(takeBlockedNote(options())).toEqual(NONE);
  });
});
