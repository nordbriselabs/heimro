/**
 * The dev-menu item that runs the write self-test of `stored-file-stat` on a device (ADR-0040 §5,
 * #157; ADR-0060 §10, #550). Development builds only: `app/_layout.tsx` requires this file inside `if (__DEV__)`, so
 * release bundles do not contain it, and release binaries lack the native functions it needs.
 *
 * The item joins the `registerDevMenuItems` call of the ADR-0015 self-test, which replaces every
 * item registered before. Registering loads no native module; only tapping the item does. The
 * report goes to the Metro log, not to a screen, so it needs no UI texts.
 */
import { requireNativeModule } from 'expo';
import type { ExpoDevMenuItem } from 'expo-dev-client';
import { File, FileMode, Paths } from 'expo-file-system';
import { Platform } from 'react-native';

import { fileUriToPath, pathToFileUri } from '../../services/database/paths';
import { loadStoredFileStat, loadStoredFileWrites, NATIVE_MODULE_NAME } from './index';
import type { SelfTestPlatform } from './self-test';
import {
  formatWriteSelfTestReport,
  runStoredFileWriteSelfTest,
  type WriteSelfTestDeps,
  type WriteSelfTestNative,
} from './write-self-test';

/** The dev-menu label. A developer tool, not app UI, so it is no i18n text. */
export const WRITE_SELF_TEST_MENU_ITEM = 'Self-test: stored-file-stat writes';

/** Logged when the build has no write self-test: Expo Go, a release, or a build before ADR-0060. */
const NOT_IN_THIS_BUILD =
  'stored-file-stat write self-test: not in this build. It needs a development build (EAS profile `development`).';

/** The dev-menu item, for the self-test's `registerDevMenuItems` call. */
export const storedFileWriteSelfTestItem: ExpoDevMenuItem = Object.freeze({
  name: WRITE_SELF_TEST_MENU_ITEM,
  callback: () => {
    void runWriteSelfTestAndLog();
  },
  shouldCollapse: true,
});

/** Runs the write self-test on this device and logs its report, or why it cannot run here. */
export async function runWriteSelfTestAndLog(): Promise<void> {
  const deps = deviceDeps();
  if (deps === null) {
    console.warn(NOT_IN_THIS_BUILD);
    return;
  }
  const results = await runStoredFileWriteSelfTest(deps);
  const report = formatWriteSelfTestReport(deps.platform, results);
  if (results.every((entry) => entry.passed)) console.info(report);
  else console.warn(report);
}

/** The write self-test's dependencies on this device, or null if this build has none. */
function deviceDeps(): WriteSelfTestDeps | null {
  const platform = Platform.OS === 'ios' || Platform.OS === 'android' ? Platform.OS : null;
  const native = loadWriteSelfTestNative();
  if (platform === null || native === null) return null;
  return {
    native,
    // The same module once more through the ports' wrappers, as the file service uses them.
    writes: loadStoredFileWrites(),
    fileTree: loadStoredFileStat(),
    platform: platform satisfies SelfTestPlatform,
    cacheDirectory: fileUriToPath(Paths.cache.uri),
    readFile: (path) => new File(pathToFileUri(path)).bytes(),
    openForReading: (path) => new File(pathToFileUri(path)).open(FileMode.ReadOnly),
    now: () => Date.now(),
  };
}

/** The native module with the Debug-only functions, or null if it or they are missing. */
function loadWriteSelfTestNative(): WriteSelfTestNative | null {
  let native: unknown;
  try {
    native = requireNativeModule(NATIVE_MODULE_NAME);
  } catch {
    // Expo Go or a build without the module: reported as "not in this build" by the caller.
    return null;
  }
  return isWriteSelfTestNative(native) ? native : null;
}

function isWriteSelfTestNative(value: unknown): value is WriteSelfTestNative {
  if (typeof value !== 'object' || value === null) return false;
  const functions = [
    'lstat',
    'realpath',
    'list',
    'createDirectory',
    'writeNewFile',
    'copyNewFile',
    'createWriteSelfTestFixture',
    'removeWriteSelfTestFixture',
  ];
  return functions.every(
    (name) => typeof (value as Readonly<Record<string, unknown>>)[name] === 'function',
  );
}
