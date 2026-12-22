/**
 * "Von Hand feinjustieren" (spec F7, #255), opened from the overlay for a pair with a stored
 * alignment: the overlay photo lies half transparent on the base photo as stored, and the user
 * moves it with one finger, zooms and turns it with two, or takes small steps with the buttons,
 * which also work without gestures. "Speichern" stores the new transform; "Abbrechen" leaves the
 * stored one as it is. The state lives in `useFineTuning`; this shows it, with the warning of
 * ADR-0043 §5 for the place the overlay photo has now (#256).
 *
 * Without a usable stored alignment there is nothing to adjust; the screen says so. The photo
 * files are only read, and while one cannot be shown nothing can be adjusted or saved.
 */
import {
  adjustedAlignmentWarnings,
  type AlignmentTransform,
  type PhotoAlignment,
} from '@nordbrise/home-core';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import {
  GestureDetector,
  GestureHandlerRootView,
  usePanGesture,
  usePinchGesture,
  useRotationGesture,
  useSimultaneousGestures,
} from 'react-native-gesture-handler';
import { SafeAreaView } from 'react-native-safe-area-context';

import type { ReadyDataAccess } from '../../services/data-access/data-access';
import type { ResolveStoredFileUri } from '../../services/files/stored-file-uri';
import { ActionButton } from '../ui/action-button';
import {
  failureAnnouncement,
  NotSavedNotice,
  SaveFailure,
  useAnnouncement,
} from '../ui/save-failure';
import { PhotoReadFailure } from '../walls/wall-detail-screen';
import { AlignmentNotice, alignmentNoticeText } from './alignment-notice';
import { pixelMove, toBaseMove, toBasePoint, type TransformChange } from './fine-tune-geometry';
import { OpacitySlider } from './overlay-comparison';
import { readAlignment } from './overlay-selection';
import {
  Explanation,
  PairScreen,
  useGoBackOnce,
  type PairRouteProps,
  type PhotosByRole,
} from './pair-screen';
import {
  PhotoStack,
  UNKNOWN_FRAME,
  UnreadablePhotoFile,
  usePhotoFiles,
  type PhotoFiles,
} from './photo-stack';
import { useFineTuning, type FineTuning } from './use-fine-tuning';

/** The test IDs of the gestures, for `getByGestureTestId` in the tests. */
export const FINE_TUNE_GESTURE_IDS = {
  pan: 'fine-tune-pan',
  pinch: 'fine-tune-pinch',
  rotation: 'fine-tune-rotation',
} as const;

/** Both photos show at once at the start. */
const START_OPACITY = 50;

/** One step of a button: a share of the base photo's long edge (about 1 pt on a phone), ... */
const MOVE_STEP_SHARE = 0.0025;
/** ... a growth of half a percent, ... */
const SCALE_STEP = 1.005;
/** ... and a quarter of a degree. */
const TURN_STEP_DEGREES = 0.25;

/** Fine-tuning the alignment of two photos of the Wall `wallId`, or why it is not possible. */
export function FineTuneScreen({ resolveUri, ...route }: PairRouteProps) {
  return (
    <PairScreen {...route}>
      {(photos, access) => (
        <StoredAlignment photos={photos} access={access} resolveUri={resolveUri} />
      )}
    </PairScreen>
  );
}

interface EditorProps {
  readonly photos: PhotosByRole;
  readonly access: ReadyDataAccess;
  readonly resolveUri: ResolveStoredFileUri;
}

/** The editor for the pair's stored alignment, or why there is none to adjust. */
function StoredAlignment({ photos, access, resolveUri }: EditorProps) {
  const { t } = useTranslation();
  const read = () =>
    readAlignment(access.repositories.photoAlignment, {
      baseId: photos.base.id,
      overlayId: photos.overlay.id,
    });
  // Read once: a later read would replace what the user has adjusted.
  const [stored, setStored] = useState(read);
  switch (stored.kind) {
    case 'stored':
      return (
        <FineTuneEditor
          photos={photos}
          access={access}
          resolveUri={resolveUri}
          alignment={stored.alignment}
        />
      );
    case 'failed':
      return (
        <Explanation>
          <PhotoReadFailure error={stored.error} onRetry={() => setStored(read())} />
        </Explanation>
      );
    case 'none':
    case 'invalid':
      return (
        <Explanation title={t('overlay.fineTune.impossibleTitle')}>
          <Text>{t(`overlay.fineTune.impossible.${stored.kind}`)}</Text>
        </Explanation>
      );
  }
}

function FineTuneEditor({
  photos,
  access,
  resolveUri,
  alignment,
}: EditorProps & { readonly alignment: PhotoAlignment }) {
  const { t } = useTranslation();
  const leave = useGoBackOnce();
  const tuning = useFineTuning({ access, alignment, base: photos.base, leave });
  const files = usePhotoFiles(photos.base, photos.overlay, resolveUri);
  const [opacity, setOpacity] = useState(START_OPACITY);
  return (
    <GestureHandlerRootView style={styles.root}>
      <SafeAreaView style={styles.root} edges={['top', 'bottom', 'left', 'right']}>
        <View style={styles.bar}>
          <Text accessibilityRole="header" style={styles.title}>
            {t('overlay.fineTune.title')}
          </Text>
          <ActionButton label={t('overlay.fineTune.cancel')} onPress={tuning.lock.leaveOnce} />
        </View>
        {files.kind === 'unreadable' ? (
          <View style={styles.message}>
            <UnreadablePhotoFile files={files} text={t('overlay.fineTune.fileUnreadable')} />
          </View>
        ) : (
          <>
            <View style={styles.stage}>
              <MovablePhoto photos={photos} files={files} tuning={tuning} opacity={opacity} />
              <LiveWarning photos={photos} alignment={alignment} transform={tuning.transform} />
            </View>
            <ScrollView style={styles.tools} contentContainerStyle={styles.toolsContent}>
              <SaveTools tuning={tuning} />
              <OpacitySlider percent={opacity} onChange={setOpacity} />
              {tuning.editable ? <StepButtons photos={photos} tuning={tuning} /> : null}
            </ScrollView>
          </>
        )}
      </SafeAreaView>
    </GestureHandlerRootView>
  );
}

/** Both photos; the fingers move, zoom and turn the overlay photo wherever they touch. */
function MovablePhoto({
  photos,
  files,
  tuning,
  opacity,
}: {
  readonly photos: PhotosByRole;
  readonly files: Extract<PhotoFiles, { readonly kind: 'readable' }>;
  readonly tuning: FineTuning;
  readonly opacity: number;
}) {
  const { base, overlay } = photos;
  const { editable, adjust } = tuning;
  const [frame, setFrame] = useState(UNKNOWN_FRAME);

  // Each event brings what changed since the one before, so the three gestures add up in any order.
  const pan = usePanGesture({
    testID: FINE_TUNE_GESTURE_IDS.pan,
    runOnJS: true,
    disableReanimated: true,
    enabled: editable,
    // The middle of the fingers, so a pinch does not also pull the photo after one of them.
    averageTouches: true,
    onUpdate: (event) => {
      const move = toBaseMove({ x: event.changeX, y: event.changeY }, frame, base);
      if (move !== null) adjust({ move });
    },
  });
  const pinch = usePinchGesture({
    testID: FINE_TUNE_GESTURE_IDS.pinch,
    runOnJS: true,
    disableReanimated: true,
    enabled: editable,
    onUpdate: (event) => {
      const pivot = toBasePoint({ x: event.focalX, y: event.focalY }, frame, base);
      if (pivot !== null) adjust({ scale: event.scaleChange, pivot });
    },
  });
  const rotation = useRotationGesture({
    testID: FINE_TUNE_GESTURE_IDS.rotation,
    runOnJS: true,
    disableReanimated: true,
    enabled: editable,
    onUpdate: (event) => {
      const pivot = toBasePoint({ x: event.anchorX, y: event.anchorY }, frame, base);
      if (pivot !== null) adjust({ degrees: (event.rotationChange * 180) / Math.PI, pivot });
    },
  });
  const gestures = useSimultaneousGestures(pan, pinch, rotation);

  return (
    <GestureDetector gesture={gestures}>
      <View style={styles.stage} collapsable={false}>
        <PhotoStack
          base={base}
          overlay={overlay}
          files={files}
          transform={tuning.transform}
          opacity={opacity}
          style={styles.stage}
          frame={frame}
          onFrame={setFrame}
        />
      </View>
    </GestureDetector>
  );
}

/**
 * The warning the overlay would show if the alignment were saved as it lies now (ADR-0043 §5). It
 * lies on top of the photos and lets every touch through: it comes and goes in the middle of a
 * gesture, and must neither resize the photos nor move a button away from under the finger.
 */
function LiveWarning({
  photos: { base, overlay },
  alignment: { controlPoints },
  transform,
}: {
  readonly photos: PhotosByRole;
  readonly alignment: PhotoAlignment;
  readonly transform: AlignmentTransform;
}) {
  const { t } = useTranslation();
  const result = adjustedAlignmentWarnings(transform, controlPoints, base, overlay);
  const warnings = result.ok ? result.value : [];
  const text = alignmentNoticeText(warnings, t);
  useAnnouncement(text, text);
  return (
    <View pointerEvents="none" style={styles.warning}>
      <AlignmentNotice warnings={warnings} />
    </View>
  );
}

/** What to do, what the last save led to, and the buttons that end or undo the adjusting. */
function SaveTools({ tuning }: { readonly tuning: FineTuning }) {
  const { t } = useTranslation();
  const { lock, editable, save, reload, reset } = tuning;
  const { outcome, failure } = lock;
  const issue = outcome?.kind === 'refused' ? t(REFUSAL_TEXTS[outcome.refusal.kind]) : null;
  const notSaved = outcome?.kind === 'not-saved' ? t('overlay.fineTune.notSaved') : null;
  useAnnouncement(outcome, issue ?? failureAnnouncement(failure, t) ?? notSaved);
  return (
    <>
      {editable ? <Text>{t('overlay.fineTune.hint')}</Text> : null}
      <NotSavedNotice text={issue ?? notSaved} />
      {failure === null ? null : (
        <SaveFailure
          keys={failure}
          onRetry={lock.recheckPending ? reload : save}
          onReload={reload}
        />
      )}
      {editable ? (
        <View style={styles.row}>
          <ActionButton label={t('overlay.fineTune.save')} onPress={save} />
          <ActionButton label={t('overlay.fineTune.reset')} onPress={reset} />
        </View>
      ) : null}
    </>
  );
}

/** The text for every refusal; after the first two nothing on this screen can help. */
const REFUSAL_TEXTS = {
  'invalid-photo-size': 'overlay.fineTune.issue.invalid-photo-size',
  'points-too-close': 'overlay.fineTune.issue.points-too-close',
  'transform-out-of-range': 'overlay.fineTune.issue.other',
  'different-walls': 'overlay.fineTune.issue.other',
  other: 'overlay.fineTune.issue.other',
} as const;

/** Small steps, more exact than a finger, and the way without gestures. */
function StepButtons({
  photos: { base },
  tuning: { adjust },
}: {
  readonly photos: PhotosByRole;
  readonly tuning: FineTuning;
}) {
  const { t } = useTranslation();
  const move = (x: number, y: number) => ({ move: pixelMove(x, y, MOVE_STEP_SHARE, base) });
  const steps: readonly (readonly [StepKey, Partial<TransformChange>])[] = [
    ['left', move(-1, 0)],
    ['right', move(1, 0)],
    ['up', move(0, -1)],
    ['down', move(0, 1)],
    ['smaller', { scale: 1 / SCALE_STEP }],
    ['larger', { scale: SCALE_STEP }],
    ['turnLeft', { degrees: -TURN_STEP_DEGREES }],
    ['turnRight', { degrees: TURN_STEP_DEGREES }],
  ];
  return (
    <>
      <Text accessibilityRole="header" style={styles.sectionTitle}>
        {t('overlay.fineTune.stepsTitle')}
      </Text>
      <View style={styles.row}>
        {steps.map(([key, change]) => (
          <ActionButton
            key={key}
            label={t(`overlay.fineTune.step.${key}`)}
            onPress={() => adjust(change)}
          />
        ))}
      </View>
    </>
  );
}

type StepKey = 'left' | 'right' | 'up' | 'down' | 'smaller' | 'larger' | 'turnLeft' | 'turnRight';

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#FFFFFF' },
  bar: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 4,
  },
  title: { fontSize: 18, fontWeight: 'bold' },
  sectionTitle: { fontSize: 16, fontWeight: '600' },
  stage: { flex: 1 },
  warning: { position: 'absolute', top: 8, left: 8, right: 8 },
  message: { flex: 1, justifyContent: 'center', padding: 24 },
  tools: { flexGrow: 0, maxHeight: '45%' },
  toolsContent: { gap: 12, paddingHorizontal: 16, paddingVertical: 8 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});
