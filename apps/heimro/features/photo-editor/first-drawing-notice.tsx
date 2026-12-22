/**
 * The notice before the first drawing (#286): the drawing is the user's own documentation, and a
 * wire detector stays necessary before drilling. In the mode "Zeichnen" it takes the place of the
 * drawing tools until the user confirms it, and no tap sets a point before. Only confirming stores
 * "seen", on this device (`device_local`). If "seen" cannot be read, the notice shows – unlike the
 * tip of the overlay (`features/overlay/photo-tip.tsx`), it must not be missed. If "seen" cannot be
 * stored, drawing goes on without a message, and the notice shows again when the editor is opened
 * the next time.
 */
import type { HintKey } from '@nordbrise/home-core';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View } from 'react-native';

import type { DataAccess, ReadyDataAccess } from '../../services/data-access/data-access';
import { useDataAccess } from '../../services/data-access/data-access-context';
import { ActionButton } from '../ui/action-button';

const FIRST_DRAWING: HintKey = 'hint_seen.first_drawing';

/** Whether the notice still has to be confirmed, and what confirming it does. */
export interface FirstDrawingNoticeState {
  readonly visible: boolean;
  /** Hides the notice and stores "seen" through the editor's `access`. */
  readonly confirm: (access: ReadyDataAccess) => void;
}

/**
 * The state of the notice for one opened editor; "seen" is read once, on mount. Call it in the
 * component that lives as long as the screen: below the frame that reads the photo again, a failed
 * read on return would start over and bring back a confirmed notice whose "seen" was not stored.
 */
export function useFirstDrawingNotice(): FirstDrawingNoticeState {
  const access = useDataAccess();
  const [visible, setVisible] = useState(() => !isNoticeSeen(access));
  return {
    visible,
    confirm: (ready) => {
      setVisible(false);
      markNoticeSeen(ready);
    },
  };
}

/** The notice with its button. */
export function FirstDrawingNotice({ onConfirm }: { readonly onConfirm: () => void }) {
  const { t } = useTranslation();
  return (
    <View style={styles.notice}>
      <Text accessibilityRole="header" style={styles.title}>
        {t('photoEditor.firstDrawing.title')}
      </Text>
      <Text style={styles.text}>{t('photoEditor.firstDrawing.text')}</Text>
      <ActionButton label={t('photoEditor.firstDrawing.confirm')} onPress={onConfirm} />
    </View>
  );
}

/** Whether the notice was confirmed before; false if that cannot be read. */
function isNoticeSeen(access: DataAccess): boolean {
  if (access.kind !== 'ready') return false;
  try {
    return access.repositories.hint.isSeen(FIRST_DRAWING);
  } catch {
    // Dropped on purpose: showing the notice once more is the safe answer, and the editor explains
    // the failures of its own reads.
    return false;
  }
}

/** Stores that the notice was confirmed. */
function markNoticeSeen(access: ReadyDataAccess): void {
  try {
    access.repositories.hint.markSeen(FIRST_DRAWING);
  } catch {
    // Dropped on purpose, also while writes are blocked: nothing of the user's is lost, the notice
    // only shows once more. `repositoryErrorKeys` would wrongly speak of an entry not saved.
  }
}

const styles = StyleSheet.create({
  // A light box on the black editor. The dark text is far above 4.5:1.
  notice: {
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
