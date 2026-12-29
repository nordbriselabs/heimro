/**
 * The way from a page or form of a document, contact or device to the lists on the Documents tab,
 * when its entry is gone or cannot be read.
 */
import { router } from 'expo-router';

/** The route of the Documents tab, which holds the lists. */
const DOCUMENTS_ROUTE = '/documents';

/**
 * Closes the screen, then shows the lists. The same screen can lie in the stack of the Home tab
 * (#479): from there the second step only changes the tab, and would leave the screen behind it.
 */
export function leaveToDocuments(): void {
  router.back();
  router.dismissTo(DOCUMENTS_ROUTE);
}
