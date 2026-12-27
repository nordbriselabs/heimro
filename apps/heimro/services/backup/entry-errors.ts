/**
 * The errors of the link checks the backup and restore adapters share (ADR-0015): the leftover
 * cleanup (`expo-leftover-files.ts`) and the named-entry check of the restore swap
 * (`named-entry.ts`), and those of the user's delete of a folder with links in it
 * (`folder-with-links-removal.ts`). They live here, free of Expo imports, so a pure module can
 * throw them without pulling in expo-file-system. No `message` holds a path.
 */
import type { EntryKind } from '../database/data-folder';

/**
 * An operation named `data/` or a path inside it, or one that leads there; that entry was not
 * touched. `removeFolderWithLinks` can throw it in the middle of a delete, so a caller must not
 * conclude from the class that nothing was deleted. `message` holds no path.
 */
export class DataFolderProtectedError extends Error {
  override readonly name = 'DataFolderProtectedError';
  readonly code = 'dataFolderProtected';

  constructor() {
    super('the path is, or leads to, the protected data folder');
  }
}

/**
 * The kind an operation expected was not at the path; that entry was not touched.
 * `removeFolderWithLinks` can throw it in the middle of a delete, so a caller must not conclude from
 * the class that nothing was deleted.
 */
export class UnexpectedEntryKindError extends Error {
  override readonly name = 'UnexpectedEntryKindError';
  readonly code = 'unexpectedEntryKind';

  constructor(expected: Exclude<EntryKind, 'missing'>) {
    super(`expected a ${expected}`);
  }
}

/** A folder still held entries when it was about to be deleted, so it was kept. */
export class DirectoryNotEmptyError extends Error {
  override readonly name = 'DirectoryNotEmptyError';
  readonly code = 'directoryNotEmpty';

  constructor() {
    super('the folder is not empty');
  }
}

/**
 * A symbolic link or another entry that is neither a regular file nor a folder sat at the path or
 * inside the tree to delete; that entry was not touched. `removeFolderWithLinks` can throw it in the
 * middle of a delete, so a caller must not conclude from the class that nothing was deleted.
 */
export class EntryTypeRefusedError extends Error {
  override readonly name = 'EntryTypeRefusedError';
  readonly code = 'entryTypeRefused';

  constructor() {
    super('a link or special entry was found and refused');
  }
}

/**
 * The real path of an entry is not the path it was named by: a link sits on the way below the
 * document directory, or the path is not below it. That entry was not touched.
 * `removeFolderWithLinks` can throw it in the middle of a delete, so a caller must not conclude from
 * the class that nothing was deleted.
 */
export class PathRedirectedError extends Error {
  override readonly name = 'PathRedirectedError';
  readonly code = 'pathRedirected';

  constructor() {
    super('the path does not lead where it names');
  }
}

/** Nothing sits at a path an operation needs. */
export class EntryMissingError extends Error {
  override readonly name = 'EntryMissingError';
  readonly code = 'entryMissing';

  constructor() {
    super('no entry at the path');
  }
}

/** Something other than a regular file sits where the cleanup deletes only a single file. */
export class EntryNotAFileError extends Error {
  override readonly name = 'EntryNotAFileError';
  readonly code = 'entryNotAFile';

  constructor() {
    super('the entry is not a regular file; nothing was deleted');
  }
}
