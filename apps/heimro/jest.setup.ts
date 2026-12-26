// Runs before every test file (`setupFilesAfterEnv`).
import { afterEach, jest } from '@jest/globals';
import { AppState } from 'react-native';

import { i18n } from './i18n';

// The gesture handler's own Jest mocks: its native module and detector become plain views, and a
// test drives a gesture with `fireGestureHandler` (the photo full view, #140).
import 'react-native-gesture-handler/jestSetup';

// Tests run on a German device, so formatted dates and numbers are the same on every machine.
// Tests for other locales call `createFormatters()` with the locale they need.
// Only the device locale is fixed; the rest of the module stays real, so a later call such as
// `getCalendars()` or `useLocales()` works instead of failing with "is not a function".
jest.mock('expo-localization', () => ({
  ...jest.requireActual<typeof import('expo-localization')>('expo-localization'),
  getLocales: () => [{ languageTag: 'de-DE', regionCode: 'DE' }],
}));

// The app is in the foreground unless a test says otherwise. React Native's mock leaves a function here.
AppState.currentState = 'active';

// Fails every test that rendered a key missing from `de.ts`. The type check catches typos in
// literal keys; this catches what it cannot see: casts, a wrong namespace, i18n not initialised.
// Only in tests: in the app a missing key shows the key itself, which i18next does by default.
const missingKeys = new Set<string>();
i18n.options.saveMissing = true;
i18n.options.missingKeyHandler = (_languages, _namespace, key) => {
  missingKeys.add(key);
};

afterEach(() => {
  const keys = [...missingKeys];
  missingKeys.clear();
  if (keys.length > 0) {
    throw new Error(`Missing German translations for: ${keys.join(', ')}. Add them to i18n/de.ts.`);
  }
});
