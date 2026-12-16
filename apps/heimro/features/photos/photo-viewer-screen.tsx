/**
 * A wall photo in full view (#140), opened from the wall detail (#43) with the photo's ID. It
 * shows the photo screen-filling with zoom (`ZoomablePhoto`), pages through the photos of the
 * same wall in the order of the wall detail, and shows stage, date and note. A photo whose file
 * is missing or unreadable gets a message with a retry instead; the viewer only reads, so no data
 * changes. An unknown ID, or a photo that belongs to no wall, gets the "not found" message of
 * `RouteEntityScreen` with the way back to Home.
 */
import type { Photo } from '@nordbrise/home-core';
import { router } from 'expo-router';
import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaView } from 'react-native-safe-area-context';

import { format } from '../../i18n/format';
import type { ResolveStoredFileUri } from '../../services/files/stored-file-uri';
import type { FindEntity, RouteParam } from '../objects/route-entity';
import { RouteEntityScreen } from '../objects/route-entity-screen';
import { stepPhoto, wallDetailOrder } from './photo-viewer';
import type { SwipeDirection } from './photo-zoom';
import { ZoomablePhoto } from './zoomable-photo';

/** The photos of one wall in the order of the wall detail, and where the opened one stands. */
export interface WallPhotos {
  readonly photos: readonly Photo[];
  readonly index: number;
}

/**
 * Reads the photo `id` and the photos of its wall. Null for a photo that is missing, in the
 * trash or belongs to no wall. Module level, so the lookup runs once per ID.
 */
export const findWallPhotos: FindEntity<WallPhotos> = (repositories, id) => {
  const opened = repositories.photo.findById(id);
  if (opened === null || opened.wallId === null) return null;
  const photos = wallDetailOrder(repositories.photo.listByWall(opened.wallId));
  const index = photos.findIndex((photo) => photo.id === opened.id);
  return index === -1 ? null : { photos, index };
};

export interface PhotoViewerScreenProps {
  /** The `photoId` parameter of the route. */
  readonly photoId: RouteParam;
  /** The `file://` URI of a stored file path, or null if it has none (`storedFileUri`). */
  readonly resolveUri: ResolveStoredFileUri;
}

/** The full view of the photo the route names, or an error with the way back to Home. */
export function PhotoViewerScreen({ photoId, resolveUri }: PhotoViewerScreenProps) {
  return (
    <RouteEntityScreen
      param={photoId}
      find={findWallPhotos}
      notFound={{ title: 'routeEntity.photo.notFoundTitle', message: 'routeEntity.photo.notFound' }}
      fill
    >
      {(wallPhotos) => (
        <PhotoViewer
          photos={wallPhotos.photos}
          initialIndex={wallPhotos.index}
          resolveUri={resolveUri}
        />
      )}
    </RouteEntityScreen>
  );
}

interface PhotoViewerProps {
  readonly photos: readonly Photo[];
  readonly initialIndex: number;
  readonly resolveUri: (filePath: string) => string | null;
}

/** The viewer over a non-empty list of photos. */
function PhotoViewer({ photos, initialIndex, resolveUri }: PhotoViewerProps) {
  const { t } = useTranslation();
  // By ID, so a read on return that changed the list keeps the photo the user looks at.
  const [shownId, setShownId] = useState(photos[initialIndex]?.id);
  // Photos whose file failed to load, and a retry counter that loads the image anew.
  const [failedIds, setFailedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [attempt, setAttempt] = useState(0);

  const found = photos.findIndex((photo) => photo.id === shownId);
  const index = found === -1 ? Math.min(initialIndex, photos.length - 1) : found;
  const photo = photos[index];

  const page = useCallback(
    (direction: SwipeDirection) => {
      const next = stepPhoto(index, photos.length, direction);
      if (next !== null) setShownId(photos[next]?.id);
    },
    [index, photos],
  );

  if (photo === undefined) return null;

  const uri = resolveUri(photo.filePath);
  const unreadable = uri === null || failedIds.has(photo.id);
  const position = format.number(index + 1);
  // Not `count`: i18next reads that option as a number for plural forms.
  const total = format.number(photos.length);
  const date = format.date(photo.takenAt);
  const stage = t(`photoStage.${photo.stage}`);

  const markFailed = (): void => {
    setFailedIds((previous) => new Set(previous).add(photo.id));
  };
  const retry = (): void => {
    setFailedIds((previous) => {
      const next = new Set(previous);
      next.delete(photo.id);
      return next;
    });
    setAttempt((previous) => previous + 1);
  };

  return (
    <GestureHandlerRootView style={styles.root}>
      <SafeAreaView style={styles.root} edges={['top', 'bottom', 'left', 'right']}>
        <View style={styles.bar}>
          <Text style={styles.barText}>{t('photoViewer.position', { position, total })}</Text>
          <ViewerButton label={t('photoViewer.close')} onPress={() => router.back()} />
        </View>
        <View style={styles.stage}>
          {unreadable ? (
            <View style={styles.message}>
              <Text accessibilityRole="header" style={styles.messageTitle}>
                {t('photoViewer.fileUnreadableTitle')}
              </Text>
              <Text style={styles.messageText}>{t('photoViewer.fileUnreadable')}</Text>
              {uri === null ? null : (
                <ViewerButton label={t('photoViewer.retry')} onPress={retry} />
              )}
            </View>
          ) : (
            <ZoomablePhoto
              key={`${photo.id}:${String(attempt)}`}
              uri={uri}
              accessibilityLabel={t('photoViewer.imageLabel', { position, total, stage, date })}
              accessibilityHint={t('photoViewer.imageHint')}
              onSwipe={page}
              onError={markFailed}
            />
          )}
        </View>
        <View style={styles.details}>
          <Text style={styles.stageText}>{stage}</Text>
          <Text style={styles.barText}>{t('photoViewer.takenAt', { date })}</Text>
          {photo.note === null ? null : <Text style={styles.barText}>{photo.note}</Text>}
          <View style={styles.paging}>
            <ViewerButton
              label={t('photoViewer.previous')}
              onPress={() => page('previous')}
              disabled={index === 0}
            />
            <ViewerButton
              label={t('photoViewer.next')}
              onPress={() => page('next')}
              disabled={index === photos.length - 1}
            />
          </View>
        </View>
      </SafeAreaView>
    </GestureHandlerRootView>
  );
}

interface ViewerButtonProps {
  readonly label: string;
  readonly onPress: () => void;
  readonly disabled?: boolean;
}

/** A light text button on the dark viewer; at least 44 pt high, for fingers and screen readers. */
function ViewerButton({ label, onPress, disabled = false }: ViewerButtonProps) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      hitSlop={8}
      style={[styles.button, disabled ? styles.buttonDisabled : null]}
    >
      <Text style={styles.buttonText}>{label}</Text>
    </Pressable>
  );
}

const LIGHT = '#ffffff';

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000000' },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
  },
  barText: { color: LIGHT },
  stage: { flex: 1 },
  message: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24 },
  messageTitle: { color: LIGHT, fontSize: 20, fontWeight: 'bold', textAlign: 'center' },
  messageText: { color: LIGHT, textAlign: 'center' },
  details: { gap: 4, paddingHorizontal: 16, paddingBottom: 8 },
  stageText: { color: LIGHT, fontWeight: 'bold' },
  paging: { flexDirection: 'row', justifyContent: 'space-between' },
  button: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 8 },
  buttonDisabled: { opacity: 0.4 },
  buttonText: { color: LIGHT, fontSize: 16 },
});
