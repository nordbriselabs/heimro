import { appStartPhase } from '../services/app-start/app-start';
import { shownRestore } from '../services/backup/shown-restore';

/**
 * Drops every link while the app must show something else: the notice of the start repair (#487), or
 * a restore over the screens until its result was confirmed (#367).
 *
 * Expo Router draws its page for an unknown route in place of the root layout, and so in place of
 * both. A known route would change the screens unseen, and on iOS a full-screen modal it opens would
 * lie above the cover.
 *
 * With the link the app was started with, it starts at Home. Android reads that link again when it
 * builds the app anew in the same process, also during a restore (#491). The root layout's module has
 * run by then, so the start phase is known (not with `asyncRoutes`, see `app-config.test.ts`).
 */
export function redirectSystemPath(event: {
  readonly path: string;
  readonly initial: boolean;
}): string | null {
  const mustStay = appStartPhase().kind === 'repairing' || shownRestore() !== null;
  if (!mustStay) return event.path;
  return event.initial ? '/' : null;
}
