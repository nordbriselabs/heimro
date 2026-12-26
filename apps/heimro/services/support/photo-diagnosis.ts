/**
 * What the support draft says about a photo the app could not process safely (ADR-0027 §5): the
 * kind, the step, the app version and the OS version. Never the photo, a path or its metadata.
 */
import Constants from 'expo-constants';
import { Platform } from 'react-native';

import type { JpegCheckFailureKind } from '../../domain/photos/verified-jpeg';
import type { SupportDiagnosis } from './contact-support';

/** The diagnosis of a photo that failed the check of our own output. */
export function photoCheckDiagnosis(kind: JpegCheckFailureKind): SupportDiagnosis {
  const system = Platform.OS === 'android' ? 'android-api' : 'ios';
  return {
    code: kind,
    // The pipeline finds all three kinds in this step.
    details: ['verify'],
    versions: {
      app: Constants.expoConfig?.version ?? null,
      os: `${system} ${Platform.Version}`,
    },
  };
}
