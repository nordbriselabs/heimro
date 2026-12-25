/**
 * What lies over all screens from the start of a restore until its result was confirmed (#367):
 * what it does now, whether it still can be cancelled, and that it has ended. The screens stay
 * mounted below, since a restore that ends before it changes anything costs nobody their input.
 *
 * Nothing below can be used meanwhile:
 * - touches end at the cover, and the screens take none;
 * - a screen reader finds only the cover;
 * - Android's back button does nothing;
 * - links are dropped (`app/+native-intent.ts`). On iOS a full-screen modal that opens now would lie
 *   above the cover. One that is open already lies below it: `FullWindowOverlay` is in the window.
 */
import { useEffect, useSyncExternalStore, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ActivityIndicator,
  BackHandler,
  Keyboard,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { FullWindowOverlay } from 'react-native-screens';

import { format } from '../../i18n/format';
import {
  confirmShownRestore,
  onShownRestoreChanged,
  shownRestore,
  type ShownRestore,
} from '../../services/backup/shown-restore';
import { ActionButton } from '../ui/action-button';
import { useAnnouncement } from '../ui/save-failure';

/** The screens in `children`, with the cover over them while a restore is shown. */
export function RestoreCovered({ children }: { readonly children: ReactNode }) {
  const restore = useSyncExternalStore(onShownRestoreChanged, shownRestore);
  const isCovered = restore !== null;
  return (
    <View style={styles.app}>
      {/* Never flattened: Fabric would move the native screens when the cover comes or goes. */}
      <View
        accessibilityElementsHidden={isCovered}
        collapsable={false}
        importantForAccessibility={isCovered ? 'no-hide-descendants' : 'auto'}
        pointerEvents={isCovered ? 'none' : 'auto'}
        style={styles.app}
      >
        {children}
      </View>
      {restore === null ? null : <RestoreCover restore={restore} />}
    </View>
  );
}

function RestoreCover({ restore }: { readonly restore: ShownRestore }) {
  const { t } = useTranslation();
  useBlockedInput();
  const title = t(`shownRestore.${restore.kind}.title`);
  const message = t(`shownRestore.${restore.kind}.message`);
  useAnnouncement(restore.kind, `${title}. ${message}`);
  const cover = (
    <View style={[StyleSheet.absoluteFill, styles.cover]}>
      {/* Scrolls, so a large font size never cuts the text or the button off. */}
      <ScrollView contentContainerStyle={styles.content}>
        {restore.kind === 'running' ? <ActivityIndicator accessible={false} /> : null}
        {/* Without the step: its percentage would be read out again and again. */}
        <View accessibilityRole="alert" accessibilityLiveRegion="assertive" style={styles.texts}>
          <Text accessibilityRole="header" style={styles.title}>
            {title}
          </Text>
          <Text style={styles.message}>{message}</Text>
        </View>
        {restore.kind === 'running' ? <Step restore={restore} /> : null}
        {restore.kind === 'ended' ? (
          <ActionButton
            label={t('shownRestore.ended.confirm')}
            onPress={() => confirmShownRestore(restore)}
          />
        ) : null}
      </ScrollView>
    </View>
  );
  return Platform.OS === 'ios' ? <FullWindowOverlay>{cover}</FullWindowOverlay> : cover;
}

/** What the restore does now, and that it cannot be cancelled any more once that is so. */
function Step({ restore }: { readonly restore: ShownRestore & { readonly kind: 'running' } }) {
  const { t } = useTranslation();
  const { step, percent, canCancel } = restore;
  const text =
    step === 'copying'
      ? t('shownRestore.step.copying', { percent: format.number(percent ?? 0) })
      : t(`shownRestore.step.${step}`);
  const noCancel = canCancel ? null : t('shownRestore.noCancel');
  useAnnouncement(noCancel, noCancel);
  return (
    <>
      <Text style={styles.message}>{text}</Text>
      <Text accessibilityLiveRegion="polite" style={styles.message}>
        {noCancel}
      </Text>
    </>
  );
}

/** Closes the keyboard of a form below, and takes Android's back button. */
function useBlockedInput(): void {
  useEffect(() => {
    Keyboard.dismiss();
    const takeBack = () => BackHandler.addEventListener('hardwareBackPress', () => true);
    let subscription = takeBack();
    // The newest listener is asked first. If the system builds the whole app anew during a restore,
    // the router above subscribes right after this effect, so it is taken once more after that.
    const again = setTimeout(() => {
      subscription.remove();
      subscription = takeBack();
    }, 0);
    return () => {
      clearTimeout(again);
      subscription.remove();
    };
  }, []);
}

const styles = StyleSheet.create({
  app: { flex: 1 },
  cover: { backgroundColor: '#FFFFFF' },
  content: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24 },
  texts: { gap: 12 },
  title: { fontSize: 20, fontWeight: 'bold', textAlign: 'center' },
  message: { textAlign: 'center' },
});
