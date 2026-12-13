/**
 * The errors of the link checks the backup and restore adapters share (ADR-0015): the leftover
 * cleanup (`expo-leftover-files.ts`) and the named-entry check of the restore swap
 * (`named-entry.ts`). They live here, free of Expo imports, so a pure module can throw them
 * without pulling in expo-file-system. No `message` holds a path.
 */

/**
 * A symbolic link or another entry that is neither a regular file nor a folder sat at the path or
 * inside the tree to delete. Nothing was deleted, the link included.
 */
export class EntryTypeRefusedError extends Error {
  override readonly name = 'EntryTypeRefusedError';
  readonly code = 'entryTypeRefused';

  constructor() {
    super('a link or special entry was found; nothing was deleted');
  }
}

/**
 * The real path of an entry is not the path it was named by: a link sits on the way below the
 * document directory, or the path is not below it. Nothing was changed.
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
