import { shownRestore } from '../services/backup/shown-restore';

/**
 * Drops a link that arrives while a restore lies over the screens (#367): it would change them
 * unseen, and on iOS a full-screen modal it opens would lie above the cover. The link the app was
 * started with always goes through.
 */
export function redirectSystemPath(event: {
  readonly path: string;
  readonly initial: boolean;
}): string | null {
  return !event.initial && shownRestore() !== null ? null : event.path;
}
