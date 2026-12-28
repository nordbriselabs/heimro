/**
 * The dev-menu item for the device checks of ADR-0044 (#59): opens the file dialog, logs how it ended
 * and how long it took, deletes the copy again and counts what is left. On iOS it also counts the
 * files in the app's `tmp/` before and after, where the system puts its own copy: the count must not
 * grow.
 *
 * Only `app/_layout.tsx` uses this file, inside `__DEV__`, so Metro drops it from release bundles.
 * The item joins the `registerDevMenuItems` call of the `stored-file-stat` self-test, which replaces
 * every item registered before. Registering loads no native module; only tapping the item does. No
 * line in the Metro log holds a path, a file name or a size.
 */
import type { ExpoDevMenuItem } from 'expo-dev-client';
import { Directory, File, Paths } from 'expo-file-system';
import { Platform } from 'react-native';

import { fileUriToPath, joinPath, parentOf, pathToFileUri } from '../../services/database/paths';
import { DocumentPickerError, pickDocument } from './index';

/** The dev-menu label. A developer tool, not app UI, so it is no i18n text. */
export const PICK_MENU_ITEM = 'Document picker: pick a test file';

/** The folder of the copies in the cache (ADR-0044). */
const COPIES_FOLDER = 'DocumentPicker';

/**
 * How long opening waits after the tap. On iOS the dev menu is a window of its own that is still
 * closing then; the module opens nothing over a screen that is going away.
 */
const MENU_CLOSE_MS = 1000;

/** The dev-menu item, for the self-test's `registerDevMenuItems` call. */
export const documentPickerCheckItem: ExpoDevMenuItem = Object.freeze({
  name: PICK_MENU_ITEM,
  callback: pickAndLog,
  shouldCollapse: true,
});

/** Picks a file, deletes the copy and logs the outcome. Never rejects. */
export async function pickAndLog(): Promise<void> {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, MENU_CLOSE_MS);
  });
  const before = countSystemFiles();
  const start = Date.now();
  try {
    const result = await pickDocument();
    const outcome = result.kind === 'picked' ? 'picked and copied' : 'cancelled';
    console.info(`document-picker check: ${outcome} after ${Date.now() - start} ms`);
    if (result.kind === 'picked') new File(pathToFileUri(result.path)).delete();
  } catch (error: unknown) {
    // Any other error comes from deleting the copy, and its text could hold the path.
    const reason =
      error instanceof DocumentPickerError ? error.code : 'the copy could not be deleted';
    console.warn(`document-picker check: ${reason}`);
  }
  const copiesFolder = joinPath(fileUriToPath(Paths.cache.uri), COPIES_FOLDER);
  const left = countFiles(copiesFolder);
  console.info(`document-picker check: files left in the cache folder: ${left}`);
  if (Platform.OS === 'ios') {
    const after = countSystemFiles();
    console.info(`document-picker check: files in tmp/: ${before} before, ${after} after`);
  }
}

/** iOS: the files in `<container>/tmp/`, next to `<container>/Library/Caches/`. */
function countSystemFiles(): number | 'unknown' {
  if (Platform.OS !== 'ios') return 'unknown';
  const container = parentOf(parentOf(fileUriToPath(Paths.cache.uri)));
  return countFiles(joinPath(container, 'tmp'));
}

/** The number of files at any depth below `folder`, 0 if it is missing. */
function countFiles(folder: string): number | 'unknown' {
  try {
    const directory = new Directory(pathToFileUri(folder));
    return directory.exists ? filesIn(directory) : 0;
  } catch {
    // The text of the error could hold a path.
    return 'unknown';
  }
}

function filesIn(directory: Directory): number {
  let count = 0;
  for (const entry of directory.list()) {
    count += entry instanceof Directory ? filesIn(entry) : 1;
  }
  return count;
}
