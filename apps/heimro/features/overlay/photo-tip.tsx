/**
 * The tip in the overlay to take shell photos head-on and from the same spot (spec F7, #258). It
 * shows until the user closes it; only closing stores "seen", on this device (`device_local`, #275).
 * A failure never gets in the way of the overlay and shows no message: if "seen" cannot be read the
 * tip stays away, if it cannot be stored the tip closes all the same and shows again when the
 * overlay is opened the next time.
 */
import type { HintKey } from '@nordbrise/home-core';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View } from 'react-native';

import type { DataAccess } from '../../services/data-access/data-access';
import { useDataAccess } from '../../services/data-access/data-access-context';
import { ActionButton } from '../ui/action-button';

const PHOTO_TIP: HintKey = 'hint_seen.overlay_photo_tip';

/** Whether the tip shows, and what closing it does. */
export interface PhotoTipState {
  readonly visible: boolean;
  readonly close: () => void;
}

/**
 * The state of the tip for one opened overlay; "seen" is read once, on mount. Call it in the
 * component that lives as long as the screen: below the frame that reads the wall again, a failed
 * read on return would start over and bring back a closed tip whose "seen" could not be stored.
 */
export function usePhotoTip(): PhotoTipState {
  const access = useDataAccess();
  const [visible, setVisible] = useState(() => !isTipSeen(access));
  return {
    visible,
    close: () => {
      setVisible(false);
      markTipSeen(access);
    },
  };
}

/** The tip with its button, or nothing once it is closed. */
export function PhotoTip({ tip }: { readonly tip: PhotoTipState }) {
  const { t } = useTranslation();
  if (!tip.visible) return null;
  return (
    <View style={styles.tip}>
      <Text accessibilityRole="header" style={styles.title}>
        {t('overlay.photoTip.title')}
      </Text>
      <Text style={styles.text}>{t('overlay.photoTip.text')}</Text>
      <ActionButton label={t('overlay.photoTip.close')} onPress={tip.close} />
    </View>
  );
}

/** Whether the tip was closed before; also true if that cannot be read. */
function isTipSeen(access: DataAccess): boolean {
  if (access.kind !== 'ready') return true;
  try {
    return access.repositories.hint.isSeen(PHOTO_TIP);
  } catch {
    // Dropped on purpose: a tip is not worth an error message, and the overlay explains the
    // failures of its own reads.
    return true;
  }
}

/** Stores that the tip was closed. */
function markTipSeen(access: DataAccess): void {
  if (access.kind !== 'ready') return;
  try {
    access.repositories.hint.markSeen(PHOTO_TIP);
  } catch {
    // Dropped on purpose, also while writes are blocked: nothing of the user's is lost, the tip
    // only shows once more. `repositoryErrorKeys` would wrongly speak of an entry not saved.
  }
}

const styles = StyleSheet.create({
  // A calm light blue, unlike the sand of a warning. The dark text is far above 4.5:1.
  tip: {
    gap: 8,
    padding: 12,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#0B5CAD',
    backgroundColor: '#EEF4FB',
  },
  title: { fontSize: 16, fontWeight: '600', color: '#1A1A1A' },
  text: { color: '#1A1A1A' },
});
