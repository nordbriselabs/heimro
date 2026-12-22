/**
 * "Speicher verwalten": the device's storage settings. Only Android lets an app open them; iOS has
 * no public link to them (ADR-0027), so there the button is left out and the message's text names
 * what to delete.
 *
 * Never falls back to `Linking.openSettings()`: that page belongs to Heimro itself, and Android's
 * button to delete the app's data on it would destroy the only copy of the user's data (ADR-0003).
 */
import { Linking, Platform } from 'react-native';

/** Android's `Settings.ACTION_INTERNAL_STORAGE_SETTINGS`. */
const STORAGE_SETTINGS_ACTION = 'android.settings.INTERNAL_STORAGE_SETTINGS';

/** `openStorageSettings` on a platform that has storage settings to open, else null. */
export function storageSettingsOpener(): (() => Promise<boolean>) | null {
  return Platform.OS === 'android' ? openStorageSettings : null;
}

/** Opens the storage settings. Resolves with whether they opened; never rejects. */
async function openStorageSettings(): Promise<boolean> {
  try {
    await Linking.sendIntent(STORAGE_SETTINGS_ACTION);
    return true;
  } catch {
    // Expected on a device without this page: the caller explains the way in a dialog.
    return false;
  }
}
