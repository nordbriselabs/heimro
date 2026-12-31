/**
 * The dev-menu item that runs the `stored-file-stat` self-test on a device (#205). Development
 * builds only: `app/_layout.tsx` requires this file inside `if (__DEV__)`, so release bundles do
 * not contain it, and release binaries lack the native functions it needs anyway.
 *
 * Registering touches no native module of our own; `StoredFileStat` loads only when the item is
 * tapped (ADR-0015 §4). The report goes to the Metro log, not to a screen, so it needs no UI texts.
 */
import { requireNativeModule } from 'expo';
import { registerDevMenuItems, type ExpoDevMenuItem } from 'expo-dev-client';
import { File, FileMode, Paths } from 'expo-file-system';
import { Platform } from 'react-native';

import { databaseLayout, fileUriToPath, pathToFileUri } from '../../services/database/paths';
import { nameOfError } from '../../services/error-names';
import { loadStoredFileStat, loadStoredFileSync, NATIVE_MODULE_NAME } from './index';
import {
  formatSelfTestReport,
  runStoredFileStatSelfTest,
  runSyncToStorageSelfTest,
  type SelfTestNative,
  type SelfTestPlatform,
  type SyncSelfTestDeps,
} from './self-test';

/** The dev-menu label. A developer tool, not app UI, so it is no i18n text. */
export const SELF_TEST_MENU_ITEM = 'Self-test: stored-file-stat';

/** Logged when the build has no self-test: Expo Go, a release or a `debugOptimized` build. */
const NOT_IN_THIS_BUILD =
  'stored-file-stat self-test: not in this build. It needs a development build (EAS profile `development`).';

/**
 * Adds the self-test's item to the `expo-dev-client` menu, followed by `additionalItems` (such as
 * the `backup-exclusion` check, ADR-0039 §4). `registerDevMenuItems` replaces every item registered
 * before, so a second item must join this call, not make its own.
 */
export function registerStoredFileStatSelfTest(
  additionalItems: readonly ExpoDevMenuItem[] = [],
): void {
  registerDevMenuItems([
    { name: SELF_TEST_MENU_ITEM, callback: runSelfTestAndLog, shouldCollapse: true },
    ...additionalItems,
  ]).catch((error: unknown) => {
    console.warn('stored-file-stat self-test: dev-menu item not registered', {
      name: nameOfError(error),
    });
  });
}

/**
 * Runs the self-test on this device – the checks of ADR-0015 §6, then those of `syncToStorage`
 * (ADR-0035 §4) – and logs one report, or why it cannot run here. Never rejects.
 */
export async function runSelfTestAndLog(): Promise<void> {
  const deps = deviceDeps();
  if (deps === null) {
    console.warn(NOT_IN_THIS_BUILD);
    return;
  }
  const results = [...runStoredFileStatSelfTest(deps), ...(await runSyncToStorageSelfTest(deps))];
  const report = formatSelfTestReport(deps.platform, results);
  if (results.every((entry) => entry.passed)) console.info(report);
  else console.warn(report);
}

/** The self-test's dependencies on this device, or null if this build has no self-test. */
function deviceDeps(): SyncSelfTestDeps | null {
  const platform = selfTestPlatform(Platform.OS);
  const native = loadSelfTestNative();
  if (platform === null || native === null) return null;
  return {
    native,
    // Loads the same module once more through the port's wrapper, as the backup does.
    fileStat: loadStoredFileStat(),
    // The port the file service loads on a save (ADR-0035 §2).
    fileSync: loadStoredFileSync(),
    now: () => Date.now(),
    platform,
    cacheDirectory: fileUriToPath(Paths.cache.uri),
    dataDirectory: databaseLayout(fileUriToPath(Paths.document.uri)).dataDirectory,
    openForReading: (path) => new File(pathToFileUri(path)).open(FileMode.ReadOnly).close(),
  };
}

function selfTestPlatform(os: string): SelfTestPlatform | null {
  return os === 'ios' || os === 'android' ? os : null;
}

/** The native module with the Debug-only functions, or null if it or they are missing. */
function loadSelfTestNative(): SelfTestNative | null {
  let native: unknown;
  try {
    native = requireNativeModule(NATIVE_MODULE_NAME);
  } catch {
    // Expo Go or a build without the module: reported as "not in this build" by the caller.
    return null;
  }
  return isSelfTestNative(native) ? native : null;
}

function isSelfTestNative(value: unknown): value is SelfTestNative {
  if (typeof value !== 'object' || value === null) return false;
  const functions = [
    'lstat',
    'realpath',
    'syncToStorage',
    'createSelfTestFixture',
    'removeSelfTestFixture',
  ];
  return functions.every(
    (name) => typeof (value as Readonly<Record<string, unknown>>)[name] === 'function',
  );
}
