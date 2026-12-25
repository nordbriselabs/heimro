/**
 * Wiring: the note `<cache>/restore-blocked.json` on the device (`restore-blocked-note.ts`), over
 * expo-file-system and the `FileStat` module, which loads on first use. Importing this file loads
 * nothing. Every caller holds the data lock; no function throws.
 */
import { File, Paths } from 'expo-file-system';

import { loadStoredFileStat } from '../../modules/stored-file-stat';
import { setupRanAtStart } from '../database/checkpoint-connection';
import { fileUriToPath, pathToFileUri } from '../database/paths';
import type { StartedDatabase } from '../database/start-database';
import {
  endBlockedNote,
  endDatabaseNote,
  rememberOutlivedRestart,
  takeBlockedNote,
  writeBlockedNote,
  type BlockedNoteFiles,
  type BlockedNoteOptions,
} from './restore-blocked-note';
import { reportRestoreInDevelopment } from './restore-recovery-log';
import type { BlockedNotePort } from './restore-safety-backup';

const LIVE: BlockedNoteOptions = { loadFiles, report: reportRestoreInDevelopment };

/** The note for R8 and the chosen folder way, of the installed `build`. */
export function createLiveBlockedNote(build: string): BlockedNotePort {
  const options = { ...LIVE, build };
  return {
    take: () => takeBlockedNote(options),
    write: (kind) => writeBlockedNote(options, kind),
    rememberOutlived: (kind) => rememberOutlivedRestart(options, kind),
    end: () => endBlockedNote(options),
  };
}

/**
 * No note holds any longer: a manual backup got through the database and every stored file, or the
 * start repair finished a restore, so the data the note speaks of was replaced.
 */
export function endLiveBlockedNote(): void {
  endBlockedNote(LIVE);
}

/**
 * After a database start: if it opened `data/home.db` and set the connection up, a note that says
 * the opposite is deleted. Loads the native module only then.
 */
export function endLiveDatabaseNote(started: StartedDatabase | undefined): void {
  if (started !== undefined && setupRanAtStart(started.status)) endDatabaseNote(LIVE);
}

/**
 * Decorator: a database start that ends the note as `endLiveDatabaseNote` does, for the starts that
 * can come after the start cleanup: the retry of safe mode and the start repair, which has loaded the
 * native module behind its own crash guard by then. A normal start leaves it to the start cleanup.
 */
export function endingDatabaseNote(start: () => StartedDatabase): () => StartedDatabase {
  return () => {
    const started = start();
    endLiveDatabaseNote(started);
    return started;
  };
}

function loadFiles(): BlockedNoteFiles {
  const fileStat = loadStoredFileStat();
  const fileAt = (path: string): File => new File(pathToFileUri(path));
  return {
    cacheDirectory: fileUriToPath(Paths.cache.uri),
    fileStat,
    readText: (path) => fileAt(path).textSync(),
    createText: (path, text) => {
      const file = fileAt(path);
      // Without `overwrite`, `create` throws if an entry is there.
      file.create();
      file.writeSync(text);
    },
    // Never follows a link and never deletes a folder, unlike expo-file-system's `delete`.
    removeFile: (path) => fileStat.unlink(path),
  };
}
