/**
 * The comparison of the before/after overlay (spec F7, #253): the overlay photo lies on the base
 * photo where the stored alignment puts it (`PhotoStack`), or unturned without one. Either an
 * opacity slider fades the overlay photo in and out, or a divider the user drags shows the overlay
 * photo on its left and the base photo on its right. Mode, opacity and divider are kept when the
 * user chooses other photos, and are never stored. The files are only read; one that is missing
 * or unreadable is explained with "Erneut versuchen".
 */
import type { AlignmentTransform, Photo } from '@nordbrise/home-core';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { format } from '../../i18n/format';
import type { ResolveStoredFileUri } from '../../services/files/stored-file-uri';
import { frameAspectRatio } from './overlay-placement';
import { PercentDrag } from './percent-drag';
import {
  PhotoStack,
  STACK_TEST_IDS,
  UNKNOWN_FRAME,
  UnreadablePhotoFile,
  usePhotoFiles,
} from './photo-stack';

/** Test IDs of the comparison. */
export const COMPARISON_TEST_IDS = {
  ...STACK_TEST_IDS,
  opacity: 'overlay-opacity',
  divider: 'overlay-divider',
} as const;

const MODES = ['opacity', 'swipe'] as const;

/** How the two photos are compared. */
type ComparisonMode = (typeof MODES)[number];

/** Opacity and divider start in the middle, so both photos show at once. */
const START_PERCENT = 50;

/** Android's minimum touch target, as in `ActionButton`. */
const MIN_TOUCH_TARGET = 48;

/** The diameter of the slider's thumb; its track starts half a thumb inside the view. */
const THUMB_PT = 28;

/** The width of the divider line. */
const DIVIDER_PT = 4;

/** Props of `OverlayComparison`. */
export interface OverlayComparisonProps {
  readonly base: Photo;
  readonly overlay: Photo;
  /** The stored transform of the pair, or null to show the photos unturned. */
  readonly transform: AlignmentTransform | null;
  readonly resolveUri: ResolveStoredFileUri;
}

/** Both photos on each other, with the choice between opacity and swipe comparison. */
export function OverlayComparison({
  base,
  overlay,
  transform,
  resolveUri,
}: OverlayComparisonProps) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<ComparisonMode>('opacity');
  const [opacity, setOpacity] = useState(START_PERCENT);
  const [divider, setDivider] = useState(START_PERCENT);
  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={styles.title}>
        {t('overlay.compareTitle')}
      </Text>
      <View accessibilityRole="tablist" style={styles.modes}>
        {MODES.map((option) => (
          <Pressable
            key={option}
            accessibilityRole="tab"
            accessibilityState={{ selected: mode === option }}
            onPress={() => setMode(option)}
            style={[styles.mode, mode === option ? styles.modeSelected : null]}
          >
            <Text style={styles.modeText}>{t(`overlay.mode.${option}`)}</Text>
          </Pressable>
        ))}
      </View>
      {/* Another pair starts without the load errors of the one before. */}
      <ComparedPhotos
        key={`${base.id} ${overlay.id}`}
        base={base}
        overlay={overlay}
        transform={transform}
        resolveUri={resolveUri}
        opacity={mode === 'opacity' ? opacity : 100}
        divider={mode === 'swipe' ? divider : null}
        onDividerChange={setDivider}
      />
      {mode === 'opacity' ? (
        <OpacitySlider percent={opacity} onChange={setOpacity} />
      ) : (
        <Text>{t('overlay.swipeHint')}</Text>
      )}
    </View>
  );
}

/** The frame with both photos and the divider, or why one of them cannot be shown. */
function ComparedPhotos({
  base,
  overlay,
  transform,
  resolveUri,
  opacity,
  divider,
  onDividerChange,
}: OverlayComparisonProps & {
  /** The overlay photo's opacity in percent. */
  readonly opacity: number;
  /** Where the divider is, in percent of the frame's width; null for no divider. */
  readonly divider: number | null;
  readonly onDividerChange: (percent: number) => void;
}) {
  const { t } = useTranslation();
  const [frame, setFrame] = useState(UNKNOWN_FRAME);
  const files = usePhotoFiles(base, overlay, resolveUri);
  if (files.kind === 'unreadable') {
    return <UnreadablePhotoFile files={files} text={t('overlay.fileUnreadable')} />;
  }
  return (
    <PhotoStack
      base={base}
      overlay={overlay}
      files={files}
      transform={transform}
      opacity={opacity}
      clip={divider ?? 100}
      style={{ aspectRatio: frameAspectRatio(base) }}
      frame={frame}
      onFrame={setFrame}
    >
      {divider === null ? null : (
        <PercentDrag
          testID={COMPARISON_TEST_IDS.divider}
          percent={divider}
          onChange={onDividerChange}
          accessibilityLabel={t('overlay.dividerLabel')}
          style={StyleSheet.absoluteFill}
        >
          <View style={[styles.divider, { left: `${divider}%` }]}>
            <View style={styles.handle} />
          </View>
        </PercentDrag>
      )}
    </PhotoStack>
  );
}

/** The overlay photo's opacity from 0 to 100 percent; also used by fine-tuning (#255). */
export function OpacitySlider({
  percent,
  onChange,
}: {
  readonly percent: number;
  readonly onChange: (percent: number) => void;
}) {
  const { t } = useTranslation();
  return (
    <View>
      <Text>{t('overlay.opacityValue', { percent: format.number(percent) })}</Text>
      <PercentDrag
        testID={COMPARISON_TEST_IDS.opacity}
        percent={percent}
        onChange={onChange}
        accessibilityLabel={t('overlay.opacityLabel')}
        inset={THUMB_PT / 2}
        style={styles.slider}
      >
        <View style={styles.track}>
          <View style={[styles.trackFilled, { width: `${percent}%` }]} />
          <View style={[styles.thumb, { left: `${percent}%` }]} />
        </View>
      </PercentDrag>
    </View>
  );
}

const BLUE = '#0B5CAD';
const LIGHT = '#FFFFFF';
const DARK = '#1A1A1A';

const styles = StyleSheet.create({
  section: { gap: 8 },
  title: { fontSize: 18, fontWeight: '600' },
  modes: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  mode: {
    minHeight: MIN_TOUCH_TARGET,
    justifyContent: 'center',
    paddingHorizontal: 12,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#B0B7C3',
    backgroundColor: '#F4F6FA',
  },
  // As the chosen Photo in the lists: a thick frame, so the choice shows by more than its colour.
  modeSelected: { borderWidth: 3, borderColor: BLUE, backgroundColor: '#DDE3EE' },
  modeText: { fontSize: 16, color: DARK },
  // White with a dark edge, so the line shows on light and on dark walls.
  divider: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: DIVIDER_PT,
    marginLeft: -DIVIDER_PT / 2,
    alignItems: 'center',
    justifyContent: 'center',
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderColor: DARK,
    backgroundColor: LIGHT,
  },
  handle: {
    width: THUMB_PT,
    height: THUMB_PT,
    borderRadius: THUMB_PT / 2,
    borderWidth: 2,
    borderColor: DARK,
    backgroundColor: LIGHT,
  },
  slider: {
    minHeight: MIN_TOUCH_TARGET,
    justifyContent: 'center',
    paddingHorizontal: THUMB_PT / 2,
  },
  track: { height: 6, borderRadius: 3, justifyContent: 'center', backgroundColor: '#6B7280' },
  trackFilled: { height: 6, borderRadius: 3, backgroundColor: BLUE },
  thumb: {
    position: 'absolute',
    width: THUMB_PT,
    height: THUMB_PT,
    marginLeft: -THUMB_PT / 2,
    borderRadius: THUMB_PT / 2,
    borderWidth: 2,
    borderColor: LIGHT,
    backgroundColor: BLUE,
  },
});
