/**
 * What lies over all screens from the start of a restore until its result was confirmed (#367): what it
 * does now with "Abbrechen" as long as that helps, and how it ended with the next steps (#512). The
 * screens stay mounted below, since a restore that ends before it changes anything costs nobody their
 * input.
 *
 * Nothing below can be used meanwhile:
 * - touches end at the cover, and the screens take none;
 * - a screen reader finds only the cover;
 * - Android's back button does nothing;
 * - links are dropped (`app/+native-intent.ts`). On iOS a full-screen modal that opens now would lie
 *   above the cover. One that is open already lies below it: `FullWindowOverlay` is in the window.
 */
import type { TFunction } from 'i18next';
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
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { FullWindowOverlay } from 'react-native-screens';

import { format } from '../../i18n/format';
import {
  restoreResultMessage,
  type RestoreResultMessage,
} from '../../services/backup/restore-result-message';
import {
  cancelShownRestore,
  confirmShownRestore,
  continueFromShownRestore,
  onShownRestoreChanged,
  shownRestore,
  type EndedRestore,
  type ShownRestore,
} from '../../services/backup/shown-restore';
import { askWithAlert } from '../../services/dialog';
import type { SupportDiagnosis } from '../../services/support/contact-support';
import { ActionButton } from '../ui/action-button';
import { useAnnouncement } from '../ui/save-failure';
import { useManageStorage } from '../ui/use-manage-storage';
import { momentOf } from './moment';

/** Finds the scrolling part in tests: the text and all buttons are in it. */
export const RESTORE_COVER_SCROLL_TEST_ID = 'restore-cover-scroll';

/** The buttons of a result that need no screen, so the cover offers them whoever started the restore. */
export interface RestoreCoverService {
  /** Opens the email draft. */
  readonly contactSupport: (diagnosis?: SupportDiagnosis) => void;
  /** `storageSettingsOpener()`; null where there is nothing to open, and then the button is missing. */
  readonly openStorageSettings: (() => Promise<boolean>) | null;
}

/** Props of `RestoreCovered`. */
export interface RestoreCoveredProps {
  readonly service: RestoreCoverService;
  readonly children: ReactNode;
}

/** The screens in `children`, with the cover over them while a restore is shown. */
export function RestoreCovered({ service, children }: RestoreCoveredProps) {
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
      {restore === null ? null : <RestoreCover restore={restore} service={service} />}
    </View>
  );
}

interface RestoreCoverProps {
  readonly restore: ShownRestore;
  readonly service: RestoreCoverService;
}

function RestoreCover({ restore, service }: RestoreCoverProps) {
  const { t } = useTranslation();
  const { top, bottom } = useSafeAreaInsets();
  useBlockedInput();
  const result =
    restore.kind === 'ended'
      ? restoreResultMessage(restore, {
          t,
          formatNumber: format.number,
          formatMoment: (ms) => momentOf(ms, t),
        })
      : null;
  const shown = restore.kind === 'stuck' ? 'stuck' : 'running';
  const { title, lines } = result ?? {
    title: t(`shownRestore.${shown}.title`),
    lines: [t(`shownRestore.${shown}.message`)],
  };
  useAnnouncement(restore.kind, `${title}. ${lines.join(' ')}`);
  // A long message fills the window, so it keeps clear of the status bar and the home indicator.
  const insets = { paddingTop: PADDING + top, paddingBottom: PADDING + bottom };
  const cover = (
    <View style={[StyleSheet.absoluteFill, styles.cover]}>
      {/* Scrolls, so a large font size never cuts the text or a button off. */}
      <ScrollView
        testID={RESTORE_COVER_SCROLL_TEST_ID}
        contentContainerStyle={[styles.content, insets]}
      >
        {restore.kind === 'running' ? <ActivityIndicator accessible={false} /> : null}
        {/* Without the step: its percentage would be read out again and again. */}
        <View accessibilityRole="alert" accessibilityLiveRegion="assertive" style={styles.texts}>
          <Text accessibilityRole="header" style={styles.title}>
            {title}
          </Text>
          {lines.map((line) => (
            <Text key={line} style={styles.message}>
              {line}
            </Text>
          ))}
        </View>
        {restore.kind === 'running' ? <Step restore={restore} /> : null}
        {restore.kind === 'ended' && result !== null ? (
          <ResultButtons restore={restore} message={result} service={service} />
        ) : null}
      </ScrollView>
    </View>
  );
  return Platform.OS === 'ios' ? <FullWindowOverlay>{cover}</FullWindowOverlay> : cover;
}

type RunningRestore = Extract<ShownRestore, { readonly kind: 'running' }>;

/** What the restore does now. Without existing data none is saved or exchanged. */
function stepText({ step, percent, withoutData }: RunningRestore, t: TFunction): string {
  if (step === 'copying') {
    return t('shownRestore.step.copying', { percent: format.number(percent ?? 0) });
  }
  return withoutData && (step === 'checking' || step === 'swapping')
    ? t(`restoreWithoutData.step.${step}`)
    : t(`shownRestore.step.${step}`);
}

/** What the restore does now, and "Abbrechen" until a cancel does nothing any more. */
function Step({ restore }: { readonly restore: RunningRestore }) {
  const { t } = useTranslation();
  const { canCancel, isCancelling } = restore;
  const text = stepText(restore, t);
  const ofCancel = canCancel ? null : t('shownRestore.noCancel');
  const notice = isCancelling ? t('shownRestore.cancelling') : ofCancel;
  useAnnouncement(notice, notice);
  return (
    <>
      {isCancelling ? null : <Text style={styles.message}>{text}</Text>}
      <Text accessibilityLiveRegion="polite" style={styles.message}>
        {notice}
      </Text>
      {/* Stays in place after the tap, so the focus of a screen reader does not jump. */}
      {canCancel ? (
        <ActionButton
          kind="secondary"
          label={t('shownRestore.cancel')}
          onPress={() => cancelShownRestore()}
          disabled={isCancelling}
        />
      ) : null}
    </>
  );
}

interface ResultButtonsProps {
  readonly restore: EndedRestore;
  readonly message: RestoreResultMessage;
  readonly service: RestoreCoverService;
}

/**
 * The buttons of the message, in its order. The support and the storage settings leave the result shown,
 * since the user comes back to it. Every other button ends it.
 */
function ResultButtons({ restore, message, service }: ResultButtonsProps) {
  const manageStorage = useManageStorage(service.openStorageSettings, askWithAlert);
  const handlerOf = (
    action: RestoreResultMessage['actions'][number]['action'],
  ): (() => void) | null => {
    switch (action) {
      case 'continue':
        return () => confirmShownRestore(restore);
      case 'contact-support':
        return () => service.contactSupport(message.diagnosis);
      case 'manage-storage':
        return manageStorage;
      default:
        if (restore.actions[action] === undefined) return null;
        return () => continueFromShownRestore(restore, action);
    }
  };
  const buttons = message.actions.flatMap(({ action, label }) => {
    const onPress = handlerOf(action);
    return onPress === null ? [] : [{ action, label, onPress }];
  });
  return buttons.map(({ action, label, onPress }, index) => (
    <ActionButton
      key={action}
      kind={index === 0 ? 'primary' : 'secondary'}
      label={label}
      onPress={onPress}
    />
  ));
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

const PADDING = 24;

const styles = StyleSheet.create({
  app: { flex: 1 },
  cover: { backgroundColor: '#FFFFFF' },
  content: {
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
    paddingHorizontal: PADDING,
  },
  texts: { gap: 12 },
  title: { fontSize: 20, fontWeight: 'bold', textAlign: 'center' },
  message: { textAlign: 'center' },
});
