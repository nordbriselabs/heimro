/**
 * "Speicher verwalten": the device's storage settings. Only Android lets an app open them; iOS has
 * no public link to them (ADR-0027), so there the button is left out and the message's text names
 * what to delete.
 */
import { Linking, Platform } from 'react-native';

/** Android's `Settings.ACTION_INTERNAL_STORAGE_SETTINGS`. */
const STORAGE_SETTINGS_ACTION = 'android.settings.INTERNAL_STORAGE_SETTINGS';

/** `openStorageSettings` on a platform that has storage settings to open, else null. */
export function storageSettingsOpener(): (() => Promise<boolean>) | null {
  return Platform.OS === 'android' ? openStorageSettings : null;
}

/**
 * Opens the storage settings, or the app's own settings page (which leads to its storage) on a
 * device without them. Resolves with whether one of the two opened; never rejects.
 */
async function openStorageSettings(): Promise<boolean> {
  for (const open of [
    () => Linking.sendIntent(STORAGE_SETTINGS_ACTION),
    () => Linking.openSettings(),
  ]) {
    try {
      await open();
      return true;
    } catch {
      // Expected on a device without this page: the next one is tried, then the caller is told.
    }
  }
  return false;
}
