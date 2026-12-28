/**
 * The camera of a new photo (#295; ADR-0027 §1, ADR-0037 §3), in place of the page it began on: the
 * preview and the shutter, or why the camera is not allowed with the ways out. It asks for the
 * permission when it opens. The preview, and with it the camera, exists only while the user sees this
 * screen and the app is not in the background.
 */
import { STORAGE_RESERVE_BYTES } from '@nordbrise/home-core';
import { CameraView } from 'expo-camera';
import { useIsFocused } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import { format } from '../../i18n/format';
import { askWithAlert } from '../../services/dialog';
import { takePhoto } from '../../services/photos/device-camera';
import { megabytesRoundedUp } from '../../services/storage-megabytes';
import { announcementOf, MessageBox, type Message } from '../backup/message-box';
import { ActionButton } from '../ui/action-button';
import { useAnnouncement } from '../ui/save-failure';
import { useAppIsInBackground, useOnAppReturn } from '../ui/use-app-is-active';
import { useManageStorage } from '../ui/use-manage-storage';
import { PhotoProgress } from './photo-progress';
import { useCameraAccess, useCameraMayShoot } from './use-camera-access';
import { useDiscardQuestion } from './use-discard-question';
import type { PhotoSubject } from './photo-capture-message';
import type { PhotoCapture, PhotoCaptureDevice, PhotoCaptureState } from './use-photo-capture';

/** Props of `CameraStep`. */
export interface CameraStepProps<Target> {
  readonly state: Extract<PhotoCaptureState<Target>, { readonly kind: 'camera' }>;
  /** What the photo is of; the warning about the storage names it. */
  readonly subject: PhotoSubject;
  readonly capture: Omit<PhotoCapture<Target>, 'state'>;
  readonly service: Pick<PhotoCaptureDevice, 'camera' | 'openStorageSettings'>;
}

/** The warnings of `useLowStorageWarning`, with and without a button to the settings. */
const LOW_STORAGE_TEXTS = {
  wall: { settings: 'photoCamera.lowStorage', noSettings: 'photoCamera.lowStorageNoSettings' },
  document: {
    settings: 'photoCamera.lowStorageDocument',
    noSettings: 'photoCamera.lowStorageDocumentNoSettings',
  },
} as const satisfies Record<PhotoSubject, object>;

export function CameraStep<Target>({ state, subject, capture, service }: CameraStepProps<Target>) {
  const { t } = useTranslation();
  const access = useCameraAccess(service.camera);
  // Only a running shot can be lost; without one, back only leads to the page.
  const leave = useDiscardQuestion({
    about: state.shot === 'running' ? 'unsaved' : 'none',
    discard: capture.close,
  });

  if (access === 'granted') {
    const step = { state, subject, capture, service };
    return <Viewfinder {...step} onCancel={leave} />;
  }
  return (
    <ScrollView style={styles.fill} contentContainerStyle={styles.content}>
      {access === 'denied' ? (
        <CameraDenied
          openAppSettings={service.camera.openAppSettings}
          pickInstead={() => capture.start(state.target)}
        />
      ) : (
        <PhotoProgress text={t('photoCamera.checking')} />
      )}
      <ActionButton label={t('photoCamera.cancel')} onPress={leave} />
    </ScrollView>
  );
}

function CameraDenied({
  openAppSettings,
  pickInstead,
}: {
  readonly openAppSettings: () => Promise<boolean>;
  readonly pickInstead: () => void;
}) {
  const { t } = useTranslation();
  const openSettings = async (): Promise<void> => {
    if (await openAppSettings()) return;
    await askWithAlert({
      title: t('photoCamera.settingsFailed.title'),
      message: t('photoCamera.settingsFailed.message'),
      buttons: [{ choice: 'close', label: t('photoCamera.settingsFailed.close'), style: 'cancel' }],
      dismissChoice: 'close',
    });
  };
  const message: Message = {
    tone: 'error',
    title: t('photoCamera.deniedTitle'),
    lines: [t('photoCamera.denied')],
    buttons: [
      { key: 'settings', label: t('photoCamera.openSettings'), onPress: () => void openSettings() },
      { key: 'gallery', label: t('photoCamera.fromGallery'), onPress: pickInstead },
    ],
  };
  useAnnouncement(null, announcementOf(message));
  return <MessageBox message={message} />;
}

function Viewfinder<Target>({
  state,
  subject,
  capture,
  service,
  onCancel,
}: CameraStepProps<Target> & { readonly onCancel: () => void }) {
  const { t } = useTranslation();
  const { shoot, interruptShot, cameraFailed } = capture;
  const { width, height } = useWindowDimensions();
  const isWide = width > height;
  const camera = useRef<CameraView>(null);
  const [isReady, setIsReady] = useState(false);
  // Until the start cleanup has ended, it could delete the shot before the pipeline moves it (#542).
  const mayShoot = useCameraMayShoot(service.camera);
  const lowStorage = useLowStorageWarning(service, subject);
  // Another tab keeps this screen mounted, so the camera has to be given back here.
  const isFocused = useIsFocused();
  const isInBackground = useAppIsInBackground();
  const isOpen = isFocused && !isInBackground;

  useEffect(() => {
    if (!isOpen) return;
    return () => {
      setIsReady(false);
      interruptShot();
    };
  }, [isOpen, interruptShot]);

  const press = (): void => {
    const view = camera.current;
    if (view !== null) shoot(() => takePhoto(view));
  };
  const isShooting = state.shot === 'running';

  return (
    <View style={[styles.fill, isWide ? styles.sideBySide : null]}>
      <View style={styles.preview}>
        {isOpen ? (
          <CameraView
            ref={camera}
            style={styles.fill}
            facing="back"
            mode="picture"
            // iOS: upright also when the phone is held sideways with the rotation lock on.
            responsiveOrientationWhenOrientationLocked
            onCameraReady={() => setIsReady(true)}
            onMountError={cameraFailed}
            accessible
            accessibilityRole="image"
            accessibilityLabel={t('photoCamera.preview')}
          />
        ) : null}
      </View>
      <ScrollView
        style={isWide ? styles.controlsBeside : styles.controlsBelow}
        contentContainerStyle={styles.content}
      >
        {lowStorage === null ? null : <MessageBox message={lowStorage} />}
        {state.shot === 'interrupted' ? (
          <Text accessibilityLiveRegion="polite">{t('photoCamera.interrupted')}</Text>
        ) : null}
        {isShooting ? <PhotoProgress text={t('photoCamera.shooting')} /> : null}
        {isReady ? null : <PhotoProgress text={t('photoCamera.starting')} />}
        {mayShoot ? null : <PhotoProgress text={t('photoCamera.waitingForCleanup')} />}
        <ActionButton
          label={t('photoCamera.shutter')}
          onPress={press}
          disabled={!isReady || !mayShoot || isShooting}
        />
        <ActionButton label={t('photoCamera.cancel')} onPress={onCancel} />
      </ScrollView>
    </View>
  );
}

/**
 * The warning while less than the reserve is free, below which the save refuses a new photo
 * (`stored-file-save.ts`); null with enough or unknown storage. Looks again when the app comes back.
 */
function useLowStorageWarning(
  { camera, openStorageSettings }: CameraStepProps<unknown>['service'],
  subject: PhotoSubject,
): Message | null {
  const { t } = useTranslation();
  const manageStorage = useManageStorage(openStorageSettings, askWithAlert);
  const [free, setFree] = useState(() => camera.freeStorage());
  useOnAppReturn(useCallback(() => setFree(camera.freeStorage()), [camera]));

  const isLow = free !== null && free < STORAGE_RESERVE_BYTES;
  const megabytes = format.number(megabytesRoundedUp(STORAGE_RESERVE_BYTES));
  const message: Message | null = isLow
    ? {
        tone: 'error',
        title: t('photoCamera.lowStorageTitle'),
        lines: [
          // Without a button, the text names where the storage settings are (iOS).
          t(LOW_STORAGE_TEXTS[subject][manageStorage === null ? 'noSettings' : 'settings'], {
            megabytes,
          }),
        ],
        buttons:
          manageStorage === null
            ? []
            : [
                {
                  key: 'manage-storage',
                  label: t('photoCamera.manageStorage'),
                  onPress: manageStorage,
                },
              ],
      }
    : null;
  useAnnouncement(isLow, announcementOf(message));
  return message;
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  sideBySide: { flexDirection: 'row' },
  preview: { flex: 1, backgroundColor: '#000000' },
  // At most half of the screen, so that a long warning never takes the place of the preview.
  controlsBelow: { flexGrow: 0, maxHeight: '50%' },
  controlsBeside: { flexGrow: 0, maxWidth: '50%' },
  content: { gap: 20, padding: 24 },
});
