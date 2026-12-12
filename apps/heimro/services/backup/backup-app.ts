/**
 * The `app` fields every backup manifest of Wallory records (ADR-0012 §1): informational only, no
 * decision reads them. Taken from the build constants in `app.json`, never from
 * `expo-application`, which can report `null`: a version home-core refuses would fail every
 * backup, in safe mode too. `__tests__/config/app-config.test.ts` checks that both values pass
 * home-core's writer.
 */
import appJson from '../../app.json';

/** What B5 checks the caps with and B7 writes into `manifest.json`: always the same values. */
export const BACKUP_APP: { readonly id: string; readonly version: string } = Object.freeze({
  // The fixed identifier of ADR-0010; iOS and Android use the same one (app-config.test.ts).
  id: appJson.expo.ios.bundleIdentifier,
  version: appJson.expo.version,
});
