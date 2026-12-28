import { expect, it, jest } from '@jest/globals';

import { devicePhotoCapture } from '../../../features/photos/device-photo-capture';
import { contactSupport } from '../../../services/support/contact-support';
import { photoCheckDiagnosis } from '../../../services/support/photo-diagnosis';

jest.mock('expo-file-system', () => ({ Paths: { availableDiskSpace: 1234 } }));
jest.mock('../../../services/support/contact-support', () => ({ contactSupport: jest.fn() }));

it('hands a report over with its diagnosis alone', () => {
  const diagnosis = photoCheckDiagnosis('refused-structure');

  void devicePhotoCapture.contactSupport(diagnosis);

  expect(jest.mocked(contactSupport).mock.calls).toEqual([[{ diagnosis }]]);
});

it('reads the free storage of the device', () => {
  expect(devicePhotoCapture.camera.freeStorage()).toBe(1234);
});
