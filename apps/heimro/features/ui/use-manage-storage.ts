/** "Speicher verwalten" of the screens whose message is about a full storage. */
import { useTranslation } from 'react-i18next';

import type { AskDialog } from '../../services/dialog';

/**
 * Opens the device's storage settings, or says how to get there; null where nothing can, which is
 * when `openStorageSettings` (`storageSettingsOpener()`) is null.
 */
export function useManageStorage(
  openStorageSettings: (() => Promise<boolean>) | null,
  ask: AskDialog,
): (() => void) | null {
  const { t } = useTranslation();
  if (openStorageSettings === null) return null;
  const open = async (): Promise<void> => {
    if (await openStorageSettings()) return;
    await ask({
      title: t('backup.storageSettingsFailed.title'),
      message: t('backup.storageSettingsFailed.message'),
      buttons: [
        { choice: 'close', label: t('backup.storageSettingsFailed.close'), style: 'cancel' },
      ],
      dismissChoice: 'close',
    });
  };
  return () => void open();
}
