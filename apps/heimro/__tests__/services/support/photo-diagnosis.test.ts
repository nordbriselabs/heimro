// The support draft for a photo the app could not process (#294, ADR-0027 §5).
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { Platform } from 'react-native';

import { de } from '../../../i18n/de';
import { supportMailUrl, type SupportDiagnosis } from '../../../services/support/contact-support';
import { photoCheckDiagnosis } from '../../../services/support/photo-diagnosis';

const mockConstants: { expoConfig: { readonly version: string } | null } = { expoConfig: null };

jest.mock('expo-constants', () => ({
  __esModule: true,
  default: {
    get expoConfig() {
      return mockConstants.expoConfig;
    },
  },
}));

/** The lines of the draft below the diagnosis heading. */
function draftLines(diagnosis: SupportDiagnosis): string[] {
  const [, query = ''] = supportMailUrl(diagnosis).split('&body=');
  const [, below = ''] = decodeURIComponent(query).split(de.supportContact.diagnosisHeading);
  return below.split('\r\n').slice(1);
}

function runOn(os: 'ios' | 'android', version: string | number, app: string | undefined): void {
  jest.replaceProperty(Platform, 'OS', os);
  jest.spyOn(Platform, 'Version', 'get').mockReturnValue(version as never);
  mockConstants.expoConfig = app === undefined ? null : { version: app };
}

afterEach(() => {
  jest.restoreAllMocks();
});

describe('photoCheckDiagnosis', () => {
  it('names the kind, the step, the app version and the OS version, and nothing else', () => {
    runOn('ios', '18.1', '0.1.0');

    expect(draftLines(photoCheckDiagnosis('verification-failed'))).toEqual([
      'code: verification-failed',
      'details: verify',
      'app: 0.1.0',
      'os: ios 18.1',
    ]);
  });

  it('names the API level on Android and leaves out an unknown app version', () => {
    runOn('android', 34, undefined);

    expect(draftLines(photoCheckDiagnosis('refused-structure'))).toEqual([
      'code: refused-structure',
      'details: verify',
      'os: android-api 34',
    ]);
  });

  it('lets no free text through a version', () => {
    const text = 'Nordwand.jpg\r\nbcc: a@example.com';

    expect(
      draftLines({
        code: 'orientation-not-applied',
        versions: { app: text, os: `ios 18.1 ${text}` },
      }),
    ).toEqual(['code: orientation-not-applied']);
  });
});
