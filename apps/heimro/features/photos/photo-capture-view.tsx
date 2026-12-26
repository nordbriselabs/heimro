/**
 * What takes the place of the page a new photo began on, from the open camera (#295) or the picked
 * photo (#294) on: the camera, the progress of processing, why there is no photo with the ways out
 * of ADR-0027 §5, or the save step. Same route, so the photo needs no navigation parameter.
 */
import { useTranslation } from 'react-i18next';
import { ScrollView, StyleSheet } from 'react-native';

import { askWithAlert } from '../../services/dialog';
import { photoCheckDiagnosis } from '../../services/support/photo-diagnosis';
import { announcementOf, MessageBox, type Message } from '../backup/message-box';
import { ActionButton } from '../ui/action-button';
import { useAnnouncement } from '../ui/save-failure';
import { useManageStorage } from '../ui/use-manage-storage';
import { CameraStep } from './camera-step';
import {
  appErrorKindOf,
  photoCaptureFailureMessage,
  type PhotoCaptureAction,
} from './photo-capture-message';
import { PhotoProgress } from './photo-progress';
import { SavePhotoStep } from './save-photo-step';
import { useDiscardQuestion } from './use-discard-question';
import type { PhotoCapture, PhotoCaptureService, PhotoCaptureState } from './use-photo-capture';

/** The states in which the page gives way to this view. */
type ShownState = Exclude<PhotoCaptureState, { readonly kind: 'idle' | 'picking' }>;

/** Whether `state` takes the place of the page. */
export function isCaptureShown(state: PhotoCaptureState): state is ShownState {
  return state.kind !== 'idle' && state.kind !== 'picking';
}

/** Props of `PhotoCaptureView`. */
export interface PhotoCaptureViewProps {
  readonly state: ShownState;
  readonly capture: Omit<PhotoCapture, 'state'>;
  readonly service: PhotoCaptureService;
}

export function PhotoCaptureView({ state, capture, service }: PhotoCaptureViewProps) {
  switch (state.kind) {
    case 'camera':
      return <CameraStep state={state} capture={capture} service={service} />;
    case 'processing':
      return <Processing onClose={capture.close} />;
    case 'failed':
      return <CaptureFailed state={state} capture={capture} service={service} />;
    case 'ready':
      return (
        <SavePhotoStep
          photo={state.photo}
          wall={state.target.wall}
          access={state.target.access}
          service={service}
          onClose={capture.close}
        />
      );
  }
}

function Processing({ onClose }: { readonly onClose: () => void }) {
  const { t } = useTranslation();
  const leave = useDiscardQuestion({ about: 'unsaved', discard: onClose });
  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.content}>
      <PhotoProgress text={t('photoCapture.processing')} />
      <ActionButton label={t('photoCapture.cancel')} onPress={leave} />
    </ScrollView>
  );
}

function CaptureFailed({
  state,
  capture,
  service,
}: PhotoCaptureViewProps & { readonly state: Extract<ShownState, { readonly kind: 'failed' }> }) {
  const { t } = useTranslation();
  const { source, failure, repeated, target } = state;
  // Only a camera shot that is kept for another try can be lost; else back only leads to the page.
  const leave = useDiscardQuestion({
    about: failure.kind === 'camera-photo-kept' ? 'unsaved' : 'none',
    discard: capture.close,
  });
  const manageStorage = useManageStorage(service.openStorageSettings, askWithAlert);
  const text = photoCaptureFailureMessage(failure, {
    t,
    source,
    repeated,
    canManageStorage: manageStorage !== null,
  });

  const run = (action: PhotoCaptureAction): void => {
    switch (action) {
      case 'pick':
        return capture.start(target);
      case 'camera':
        return capture.openCamera(target);
      case 'process-again':
        return capture.retry();
      case 'manage-storage':
        return manageStorage?.();
      case 'report': {
        const kind = appErrorKindOf(failure);
        if (kind !== null) void service.contactSupport(photoCheckDiagnosis(kind));
      }
    }
  };
  const message: Message = {
    tone: 'error',
    title: text.title,
    lines: [text.message],
    buttons: text.actions.map(({ action, label }) => ({
      key: action,
      label,
      onPress: () => run(action),
    })),
  };
  useAnnouncement(state, announcementOf(message));

  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.content}>
      <MessageBox message={message} />
      <ActionButton label={t('photoCapture.cancel')} onPress={leave} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { flex: 1 },
  content: { gap: 20, padding: 24 },
});
