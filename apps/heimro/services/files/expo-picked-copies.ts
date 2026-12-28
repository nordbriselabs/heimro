/**
 * Wiring: the picked copies of this runtime on the device (`picked-copies.ts`), for the file dialog
 * (`expo-document-picker.ts`) and step 1b of the start cleanup. Importing this file loads no native
 * module: `FileStat` is loaded by the first sweep.
 */
import { createExpoSupportDataFiles } from '../backup/expo-support-data';
import { createPickedCopies, type PickedCopies } from './picked-copies';

declare global {
  /** The picked copies of this JavaScript runtime; see `expo-picked-copies.ts`. */
  var __nordbriseHeimroPickedCopies: PickedCopies | undefined;
}

/**
 * The one set of picked copies of this runtime, created on first use. In `globalThis`, because Fast
 * Refresh re-runs modules and would forget the copies still in use.
 */
export function livePickedCopies(): PickedCopies {
  return (globalThis.__nordbriseHeimroPickedCopies ??= createPickedCopies({
    // The support data adapter has exactly the cache access that the link-safe sweep needs.
    files: () => createExpoSupportDataFiles(),
    reportError: reportInDevelopment,
  }));
}

/** Logs a fixed text only: also the `name` of a foreign error could hold a path. */
function reportInDevelopment(): void {
  if (__DEV__) console.error('A picked file could not be deleted from the cache');
}
