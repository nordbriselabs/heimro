import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { Linking, Platform } from 'react-native';

import { storageSettingsOpener } from '../../services/storage-settings';

afterEach(() => {
  jest.restoreAllMocks();
});

/** What opens the settings on Android. */
function androidOpener(): () => Promise<boolean> {
  jest.replaceProperty(Platform, 'OS', 'android');
  const open = storageSettingsOpener();
  if (open === null) throw new Error('test: Android has storage settings');
  return open;
}

describe('storageSettingsOpener', () => {
  it('has nothing to open on iOS', () => {
    jest.replaceProperty(Platform, 'OS', 'ios');

    expect(storageSettingsOpener()).toBeNull();
  });

  it("opens Android's storage page", async () => {
    const intent = jest.spyOn(Linking, 'sendIntent').mockResolvedValue(undefined);
    const settings = jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined);

    expect(await androidOpener()()).toBe(true);
    expect(intent).toHaveBeenCalledWith('android.settings.INTERNAL_STORAGE_SETTINGS');
    expect(settings).not.toHaveBeenCalled();
  });

  it("falls back to the app's own settings, and says when nothing opened", async () => {
    jest.spyOn(Linking, 'sendIntent').mockRejectedValue(new Error('no such page'));
    const settings = jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined);
    const open = androidOpener();

    expect(await open()).toBe(true);

    settings.mockRejectedValue(new Error('no settings'));
    expect(await open()).toBe(false);
  });
});
