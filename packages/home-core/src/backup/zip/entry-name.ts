/**
 * The rules for the entry names of an archive: which name the ZIP writer stores, and which names
 * clash with each other. Their own module, because the planner, the record functions and the
 * manifest reader (R1) all use them, and the planner already imports the records.
 */

import { asciiLowerCase } from '../path-rule';

/** Most characters of an entry name: its length is a 16-bit field. */
const MAX_NAME_LENGTH = 0xffff;

/**
 * One segment: starts with an ASCII letter or digit, then letters, digits, `.`, `_` or `-`.
 * Starting with a letter or digit rules out `.`, `..` and hidden names; ASCII only, so the UTF-8
 * flag is never needed and one character is one byte.
 */
const SEGMENT_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

const SEGMENT_SEPARATOR = '/';

/**
 * Whether `name` is an entry name the writer stores: `/`-separated segments of `A-Z`, `a-z`,
 * `0-9`, `.`, `_`, `-`, each starting with a letter or digit (so no empty, `.` or `..` segment, no
 * directory entry and no absolute name), at most 65,535 characters.
 *
 * @example isZipEntryName('data.previous/files/photo/a.jpg') // true
 * @example isZipEntryName('../a') // false
 */
export function isZipEntryName(name: string): boolean {
  // Checked before splitting, so an over-long input is rejected without further work.
  if (name.length > MAX_NAME_LENGTH) return false;
  return name.split(SEGMENT_SEPARATOR).every((segment) => SEGMENT_PATTERN.test(segment));
}

/**
 * How a name clashes with an earlier one: `duplicateName` for the same name again, `caseClash`
 * for a name equal to another after ASCII lower-casing, `fileFolderClash` for a name that is
 * another followed by `/…` (or the other way round), also after lower-casing.
 */
export type EntryNameClash = 'duplicateName' | 'caseClash' | 'fileFolderClash';

/**
 * The names of an archive so far, to find a name that clashes with one of them. Folded with
 * `asciiLowerCase`, because a case-insensitive file system (the default on iOS, macOS and
 * Windows) unpacks `A.jpg` and `a.jpg` into one file, and `a` and `a/b` can never both be
 * unpacked: one is a file, the other needs a folder of the same name. The writer's planner and
 * the manifest reader use the same register, so a manifest the writer could not have written is
 * rejected before anything is staged.
 */
export class NameRegister {
  private readonly exact = new Set<string>();
  private readonly folded = new Set<string>();
  /** Every folder the names so far imply, folded: `a` and `a/b` for `a/b/c`. */
  private readonly foldedFolders = new Set<string>();

  /** How `name` clashes with a name added before, or null if it does not. */
  clashOf(name: string): EntryNameClash | null {
    if (this.exact.has(name)) return 'duplicateName';
    const folded = asciiLowerCase(name);
    if (this.folded.has(folded)) return 'caseClash';
    if (this.foldedFolders.has(folded)) return 'fileFolderClash';
    if (folderNames(folded).some((folder) => this.folded.has(folder))) return 'fileFolderClash';
    return null;
  }

  /** Adds `name`, so later names are checked against it. */
  add(name: string): void {
    const folded = asciiLowerCase(name);
    this.exact.add(name);
    this.folded.add(folded);
    for (const folder of folderNames(folded)) this.foldedFolders.add(folder);
  }
}

/** The folders a name lies in, outermost first: `a` and `a/b` for `a/b/c`. */
export function folderNames(name: string): string[] {
  const folders: string[] = [];
  let separator = name.indexOf(SEGMENT_SEPARATOR);
  while (separator !== -1) {
    folders.push(name.slice(0, separator));
    separator = name.indexOf(SEGMENT_SEPARATOR, separator + 1);
  }
  return folders;
}
