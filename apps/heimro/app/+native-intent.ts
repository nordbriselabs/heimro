import { appStartPhase } from '../services/app-start/app-start';
import { shownRestore } from '../services/backup/shown-restore';

/**
 * Drops links while the app must show something else:
 *
 * - While an interrupted restore is repaired (#487), every link: Expo Router draws its page for an
 *   unknown route in place of the root layout, and so in place of the notice. If the app was started
 *   with the link, it starts at Home. The root layout's module has run by then, so the phase is known.
 * - While a restore lies over the screens (#367): a link would change them unseen, and on iOS a
 *   full-screen modal it opens would lie above the cover. The link the app was started with still
 *   goes through.
 */
export function redirectSystemPath(event: {
  readonly path: string;
  readonly initial: boolean;
}): string | null {
  if (appStartPhase().kind === 'repairing') return event.initial ? '/' : null;
  return !event.initial && shownRestore() !== null ? null : event.path;
}
