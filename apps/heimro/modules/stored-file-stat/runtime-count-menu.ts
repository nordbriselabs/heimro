/**
 * The dev-menu item that shows whether an earlier JavaScript runtime of this process is possible
 * (#351), so it can be checked on a device over a reload and a real restart. It touches no file.
 * Development builds only, registered like the items of `restore-latch-menu.ts`: that loads no
 * native module, only tapping the item does. The result goes to the Metro log.
 */
import type { ExpoDevMenuItem } from 'expo-dev-client';

import { earlierRuntime } from '../../services/backup/earlier-runtime';
import { FileStatUnavailableError } from './index';
import { loadRuntimeCount } from './runtime-count';

/** The dev-menu label. A developer tool, not app UI, so it is no i18n text. */
export const RUNTIME_COUNT_MENU_ITEM = 'Earlier runtime: show';

/** Logged when the module or the count is missing: Expo Go, or a build from before #351. */
const NOT_IN_THIS_BUILD =
  'earlier runtime: not in this build. It needs a new development build (EAS profile `development`).';

/** The dev-menu item, for the self-test's `registerDevMenuItems` call. */
export const runtimeCountItem: ExpoDevMenuItem = Object.freeze({
  name: RUNTIME_COUNT_MENU_ITEM,
  callback: () => {
    try {
      const count = loadRuntimeCount().read();
      const answer = earlierRuntime(() => ({ read: () => count }));
      console.info(`earlier runtime: ${answer} (runtimes so far: ${count})`);
    } catch (error: unknown) {
      console.warn(
        error instanceof FileStatUnavailableError
          ? NOT_IN_THIS_BUILD
          : 'earlier runtime: possible, the call FAILED',
      );
    }
  },
  shouldCollapse: true,
});
