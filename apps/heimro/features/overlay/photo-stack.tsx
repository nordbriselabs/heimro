/**
 * The overlay photo on the base photo (#253): both in one frame, the overlay where a transform puts
 * it (`placeOverlay`), faded or cut off on the right. Used by the comparison and by fine-tuning
 * (#255). `usePhotoFiles` says whether both files can be shown; the files are only read.
 */
import type { AlignmentTransform, Photo } from '@nordbrise/home-core';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Image, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';

import { format } from '../../i18n/format';
import type { ResolveStoredFileUri } from '../../services/files/stored-file-uri';
import type { Size } from '../photo-editor/marking-geometry';
import { ActionButton } from '../ui/action-button';
import { placeOverlay, type PlacedPhoto } from './overlay-placement';
import type { OverlayRole } from './overlay-selection';

/** Test IDs of the stack. */
export const STACK_TEST_IDS = {
  frame: 'overlay-frame',
  base: 'overlay-base-image',
  overlay: 'overlay-overlay-image',
  /** The part of the frame that shows the overlay photo. */
  clip: 'overlay-clip',
} as const;

/** Whether the files of both photos can be shown. */
export type PhotoFiles =
  | {
      readonly kind: 'readable';
      readonly uris: Readonly<Record<OverlayRole, string>>;
      /** The file of `role` did not load (missing, unreadable, no image). */
      readonly onError: (role: OverlayRole) => void;
    }
  | {
      readonly kind: 'unreadable';
      readonly role: OverlayRole;
      /** Loads the file again; null without a valid path, where there is no file to load. */
      readonly retry: (() => void) | null;
    };

/** The files of both photos; another pair needs a component with another `key`. */
export function usePhotoFiles(
  base: Photo,
  overlay: Photo,
  resolveUri: ResolveStoredFileUri,
): PhotoFiles {
  const [failed, setFailed] = useState<OverlayRole | null>(null);
  const baseUri = resolveUri(base.filePath);
  const overlayUri = resolveUri(overlay.filePath);
  if (failed !== null) {
    return { kind: 'unreadable', role: failed, retry: () => setFailed(null) };
  }
  if (baseUri === null) return { kind: 'unreadable', role: 'base', retry: null };
  if (overlayUri === null) return { kind: 'unreadable', role: 'overlay', retry: null };
  return { kind: 'readable', uris: { base: baseUri, overlay: overlayUri }, onError: setFailed };
}

/** Which photo cannot be shown, why (`text`, translated), and "Erneut versuchen" if it can help. */
export function UnreadablePhotoFile({
  files,
  text,
}: {
  readonly files: Extract<PhotoFiles, { readonly kind: 'unreadable' }>;
  readonly text: string;
}) {
  const { t } = useTranslation();
  return (
    <View style={styles.failure}>
      <Text style={styles.failureTitle}>{t(`overlay.fileUnreadableTitle.${files.role}`)}</Text>
      <Text>{text}</Text>
      {files.retry === null ? null : (
        <ActionButton label={t('overlay.retry')} onPress={files.retry} />
      )}
    </View>
  );
}

/** The frame's size before the first layout; no photo shows. */
export const UNKNOWN_FRAME: Size = { width: 0, height: 0 };

/** Props of `PhotoStack`. */
export interface PhotoStackProps {
  readonly base: Photo;
  readonly overlay: Photo;
  readonly files: Extract<PhotoFiles, { readonly kind: 'readable' }>;
  /** Where the overlay lies on the base photo, or null to show both unturned. */
  readonly transform: AlignmentTransform | null;
  /** The overlay photo's opacity in percent. */
  readonly opacity: number;
  /** How much of the frame shows the overlay photo, in percent from the left. */
  readonly clip?: number;
  /** How the frame is laid out; the photos are fitted into it. */
  readonly style: StyleProp<ViewStyle>;
  /** The frame's size as `onFrame` gave it, `UNKNOWN_FRAME` before; the parent keeps it. */
  readonly frame: Size;
  /** Called with the frame's size after each layout. */
  readonly onFrame: (frame: Size) => void;
  /** Drawn above the photos. */
  readonly children?: ReactNode;
}

/** The frame with both photos. */
export function PhotoStack({
  base,
  overlay,
  files,
  transform,
  opacity,
  clip = 100,
  style,
  frame,
  onFrame,
  children,
}: PhotoStackProps) {
  const { t } = useTranslation();
  const placement = placeOverlay(frame, base, overlay, transform);
  const describe = (photo: Photo): string =>
    t('overlay.optionLabel', {
      date: format.date(photo.takenAt),
      stage: t(`photoStage.${photo.stage}`),
    });
  return (
    <View
      testID={STACK_TEST_IDS.frame}
      style={[styles.frame, style]}
      onLayout={(event) => {
        const { width, height } = event.nativeEvent.layout;
        onFrame({ width, height });
      }}
    >
      {placement === null ? null : (
        <View
          style={StyleSheet.absoluteFill}
          accessible
          accessibilityRole="image"
          accessibilityLabel={t('overlay.imageLabel', {
            base: describe(base),
            overlay: describe(overlay),
          })}
        >
          <PlacedImage
            testID={STACK_TEST_IDS.base}
            uri={files.uris.base}
            placed={placement.base}
            opacity={1}
            onError={() => files.onError('base')}
          />
          {/* Starts at the frame's left edge, so the photo inside keeps its place in the frame. */}
          <View
            testID={STACK_TEST_IDS.clip}
            style={[styles.clip, { width: (frame.width * clip) / 100 }]}
          >
            <PlacedImage
              testID={STACK_TEST_IDS.overlay}
              uri={files.uris.overlay}
              placed={placement.overlay}
              opacity={opacity / 100}
              onError={() => files.onError('overlay')}
            />
          </View>
        </View>
      )}
      {children}
    </View>
  );
}

/** One photo in its place in the frame. */
function PlacedImage({
  testID,
  uri,
  placed,
  opacity,
  onError,
}: {
  readonly testID: string;
  readonly uri: string;
  readonly placed: PlacedPhoto;
  readonly opacity: number;
  readonly onError: () => void;
}) {
  return (
    <Image
      testID={testID}
      source={{ uri }}
      resizeMode="contain"
      accessibilityIgnoresInvertColors
      // Android fades every new image in by itself; here only the slider changes the opacity.
      fadeDuration={0}
      onError={onError}
      style={{
        position: 'absolute',
        left: placed.x,
        top: placed.y,
        width: placed.width,
        height: placed.height,
        opacity,
        transform: [{ rotate: `${placed.rotation}deg` }],
      }}
    />
  );
}

const styles = StyleSheet.create({
  failure: { gap: 8 },
  failureTitle: { fontSize: 16, fontWeight: '600' },
  frame: { alignSelf: 'stretch', overflow: 'hidden', backgroundColor: '#1A1A1A' },
  clip: { position: 'absolute', left: 0, top: 0, bottom: 0, overflow: 'hidden' },
});
