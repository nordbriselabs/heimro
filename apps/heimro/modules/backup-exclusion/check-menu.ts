/**
 * The development check of ADR-0039 §4: a dev-menu item that logs to Metro, for `backups/`,
 * `backup-work/`, `restore-staging/`, `snapshots/` and `data/`, whether each is `missing`,
 * `excluded` or `included` in the iOS device backup (or `not-a-folder`, `error`), read through the
 * module on a fresh `URL`. Swift does not run in CI; this is how a development build checks it.
 *
 * Only `app/_layout.tsx` uses this file, inside `__DEV__`, so Metro drops it from release bundles.
 * The item joins the `registerDevMenuItems` call of the `stored-file-stat` self-test, which replaces
 * every item registered before. Registering loads no native module; only tapping the item does.
 */
import type { ExpoDevMenuItem } from 'expo-dev-client';
import { Paths } from 'expo-file-system';
import { Platform } from 'react-native';

import { fileUriToPath } from '../../services/database/paths';
import {
  readDeviceBackupStates,
  type DeviceBackupDeps,
  type DeviceBackupStateEntry,
} from '../../services/files/backup-exclusion';
import { loadStoredFileStat } from '../stored-file-stat';
import { loadBackupExclusion } from './index';

/** The dev-menu label. A developer tool, not app UI, so it is no i18n text. */
export const CHECK_MENU_ITEM = 'Check: backup-exclusion';

/** Logged on Android: the attribute exists on iOS only (ADR-0010 keeps Android out as a whole). */
const IOS_ONLY =
  'backup-exclusion check: iOS only. Android keeps the app out of the device backup.';

/** Logged when a native module is missing: Expo Go, or a build from before ADR-0039. */
const NOT_IN_THIS_BUILD =
  'backup-exclusion check: not in this build. It needs a development build (EAS profile `development`).';

/** The dev-menu item of the check, for the self-test's `registerDevMenuItems` call. */
export const backupExclusionCheckItem: ExpoDevMenuItem = Object.freeze({
  name: CHECK_MENU_ITEM,
  callback: runBackupExclusionCheckAndLog,
  shouldCollapse: true,
});

/** Runs the check on this device and logs one line per folder, or why it cannot run here. */
export function runBackupExclusionCheckAndLog(): void {
  if (Platform.OS !== 'ios') {
    console.info(IOS_ONLY);
    return;
  }
  const deps = deviceDeps();
  if (deps === null) {
    console.warn(NOT_IN_THIS_BUILD);
    return;
  }
  console.info(formatBackupExclusionStates(readDeviceBackupStates(deps)));
}

/** The check's dependencies on this device, or null if a native module cannot be loaded. */
function deviceDeps(): DeviceBackupDeps | null {
  try {
    return {
      documentDirectory: fileUriToPath(Paths.document.uri),
      fileStat: loadStoredFileStat(),
      exclusion: loadBackupExclusion(),
    };
  } catch {
    // Every failure here means the check cannot run in this build; the caller says so.
    return null;
  }
}

/** The report: a header and `<folder>/: <state>` per folder, in the order checked. */
export function formatBackupExclusionStates(states: readonly DeviceBackupStateEntry[]): string {
  const lines = states.map(({ folder, state }) => `  ${folder}/: ${state}`);
  return ['backup-exclusion check (ADR-0039):', ...lines].join('\n');
}
