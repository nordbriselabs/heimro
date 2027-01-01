/**
 * The way from a page or form of a document, contact or device to the lists on the Documents tab,
 * when its entry is gone or cannot be read.
 */
import { router } from 'expo-router';

/** The route of the Documents tab, which holds the lists. */
const DOCUMENTS_ROUTE = '/documents';

/** The route of the overview, the first screen of the Home tab. */
const HOME_ROUTE = '/';

/**
 * Closes the screen, then shows the lists. The same screen can lie in the stack of the Home tab
 * (#479): from there the last step only changes the tab, and would leave the screen behind it.
 *
 * A link into the running app opens the screen in the Home tab; if that tab was never open, the
 * screen lies there alone (#648). `back()` closes nothing then, so the overview takes its place.
 */
export function leaveToDocuments(): void {
  if (router.canDismiss()) router.back();
  else router.dismissTo(HOME_ROUTE);
  router.dismissTo(DOCUMENTS_ROUTE);
}
