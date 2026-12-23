/**
 * The dev-menu items that take and release the restart latch on a device (ADR-0046 §5, #325), so
 * its behaviour over a reload and a real restart can be checked without a restore. They touch no
 * file. Development builds only: `app/_layout.tsx` requires this file inside `if (__DEV__)`, so
 * release bundles do not contain it.
 *
 * The items join the `registerDevMenuItems` call of the `stored-file-stat` self-test, which replaces
 * every item registered before. Registering loads no native module; only tapping an item does. The
 * result goes to the Metro log, not to a screen, so it needs no UI texts.
 */
import type { ExpoDevMenuItem } from 'expo-dev-client';

import type { RestoreLatch } from '../../services/backup/restore-latch';
import { FileStatUnavailableError, loadRestoreLatch } from './index';

/** The dev-menu labels. A developer tool, not app UI, so they are no i18n texts. */
export const TAKE_LATCH_MENU_ITEM = 'Restore latch: take';
export const RELEASE_LATCH_MENU_ITEM = 'Restore latch: release';

/** Logged when the module or the latch is missing: Expo Go, or a build from before #325. */
const NOT_IN_THIS_BUILD =
  'restore latch: not in this build. It needs a new development build (EAS profile `development`).';

/** The two dev-menu items, for the self-test's `registerDevMenuItems` call. */
export const restoreLatchItems: readonly ExpoDevMenuItem[] = Object.freeze([
  {
    name: TAKE_LATCH_MENU_ITEM,
    callback: () => {
      runAndLog((latch) =>
        latch.acquire() ? 'was FREE, is now held' : 'was already HELD, nothing changed',
      );
    },
    shouldCollapse: true,
  },
  {
    name: RELEASE_LATCH_MENU_ITEM,
    callback: () => {
      runAndLog((latch) => {
        latch.release();
        return 'released';
      });
    },
    shouldCollapse: true,
  },
]);

/** Loads the latch, runs `action` on it and logs what it says, or why there is no result. */
function runAndLog(action: (latch: RestoreLatch) => string): void {
  try {
    console.info(`restore latch: ${action(loadRestoreLatch())}`);
  } catch (error: unknown) {
    console.warn(
      error instanceof FileStatUnavailableError
        ? NOT_IN_THIS_BUILD
        : 'restore latch: the call FAILED, its state is unknown',
    );
  }
}
