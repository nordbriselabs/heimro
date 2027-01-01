// How the route of the backup screen starts a restore on the device (#516): what the screen passed reaches
// `startLiveRestore` unchanged, and the second question gets the cancel of that restore. The device is fake.
import { describe, expect, it, jest } from '@jest/globals';
import { render } from '@testing-library/react-native';

import BackupRoute from '../../app/(tabs)/more/backup';
import type { BackupScreenProps } from '../../features/backup/backup-screen';
import { liveFolderFallbackQuestions } from '../../services/backup/expo-folder-fallback-questions';
import { startLiveRestore } from '../../services/backup/expo-restore';
import { forgetRestoreFailures } from '../../services/backup/shown-restore';

const mockScreen = jest.fn<(props: BackupScreenProps) => null>(() => null);

jest.mock('../../features/backup/backup-screen', () => ({
  BackupScreen: (props: BackupScreenProps) => mockScreen(props),
}));
jest.mock('../../services/backup/expo-restore', () => ({
  startLiveRestore: jest.fn(() => null),
  liveRestoreIsOffered: jest.fn(() => true),
}));
jest.mock('../../services/backup/expo-restore-without-data', () => ({
  startLiveRestoreWithoutData: jest.fn(() => null),
  liveRestoreWithoutDataIsOffered: jest.fn(() => false),
}));
jest.mock('../../services/backup/expo-folder-fallback-questions', () => ({
  liveFolderFallbackQuestions: jest.fn(),
}));
jest.mock('../../services/backup/shown-restore', () => ({
  ...jest.requireActual<typeof import('../../services/backup/shown-restore')>(
    '../../services/backup/shown-restore',
  ),
  forgetRestoreFailures: jest.fn(),
}));

describe('the service of the backup screen', () => {
  it('starts the restore of the chosen file with the questions for its own cancel', async () => {
    await render(<BackupRoute />);
    const service = mockScreen.mock.calls[0]?.[0].service;
    if (service === undefined) throw new Error('test: no screen');
    const picked = { open: jest.fn<never>() };
    const actions = { retry: () => undefined };

    expect(service.startRestore({ picked, source: 'other' }, actions)).toBeNull();

    const [request, passed] = jest.mocked(startLiveRestore).mock.calls[0] ?? [];
    expect(request).toMatchObject({ picked, source: 'other' });
    expect(passed).toBe(actions);

    const signal = { aborted: false };
    request?.questions(signal);
    const [given, texts] = jest.mocked(liveFolderFallbackQuestions).mock.calls[0] ?? [];
    expect(given).toBe(signal);
    expect(texts?.formatMoment(new Date(2026, 11, 1, 9, 5).getTime())).toBe(
      'Dienstag, 1. Dezember 2026, 09:05 Uhr',
    );

    service.forgetRestoreFailures();
    expect(forgetRestoreFailures).toHaveBeenCalledWith();
  });
});
