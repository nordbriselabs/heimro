/**
 * Wall detail (spec "Screens and navigation", F2; #187): the Wall's name and its Photos grouped by
 * stage (shell, before plastering, finished; inside a stage in the stored order), each with a
 * preview, its date and its note. A tap opens the full view (`/photo/[photoId]`), "Bearbeiten"
 * below a photo its note and stage (`/photo/edit`, #190). Back from either, the frame
 * (`RouteEntityScreen`) reads the Wall and its Photos again, so a photo deleted there is gone here
 * too, and an edited one shows in its new stage (a stage left without photos has no group). A Wall
 * without Photos shows a short empty state. A failed Photo read – also a stage this version does
 * not know (ADR-0011 point 10) – shows a message with "Erneut versuchen" below the Wall's name,
 * never another stage and never the error's text. A preview whose file is missing or unreadable
 * shows a placeholder. The screen only reads; it writes nothing itself.
 */
import type { Photo, Wall } from '@nordbrise/home-core';
import { router } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Image, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { format } from '../../i18n/format';
import { repositoryErrorKeys } from '../../services/data-access/repository-error-message';
import type { ResolveStoredFileUri } from '../../services/files/stored-file-uri';
import type { RouteParam } from '../objects/route-entity';
import { RouteEntityScreen } from '../objects/route-entity-screen';
import { editPhotoHref } from '../photos/edit-photo-screen';
import { photoViewerHref } from '../photos/photo-viewer';
import { ActionButton } from '../ui/action-button';
import {
  canRetryPhotoRead,
  findWallWithPhotos,
  groupByStage,
  type StageGroup,
  type WallPhotosRead,
} from './wall-detail';

/** Android's minimum touch target, as in `ActionButton`. */
const MIN_TOUCH_TARGET = 48;

/** The edge of a photo's square preview. */
const PREVIEW_SIZE = 72;

/** Test IDs of a photo's preview and of its placeholder. */
export const WALL_PHOTO_PREVIEW_TEST_ID = 'wall-photo-preview';
export const WALL_PHOTO_UNAVAILABLE_TEST_ID = 'wall-photo-preview-unavailable';

/** Props of `WallDetailScreen`. */
export interface WallDetailScreenProps {
  /** The route's `wallId`, as `useLocalSearchParams` hands it over. */
  readonly wallId: RouteParam;
  /** Where a stored photo file lies on the device (`storedFileUri` over the document directory). */
  readonly resolveUri: ResolveStoredFileUri;
}

/** The Wall with its Photos by stage, or why it cannot be shown. */
export function WallDetailScreen({ wallId, resolveUri }: WallDetailScreenProps) {
  return (
    <RouteEntityScreen
      param={wallId}
      find={findWallWithPhotos}
      notFound={{ title: 'routeEntity.wall.notFoundTitle', message: 'routeEntity.wall.notFound' }}
    >
      {(found, _access, reload) => (
        <WallDetail
          wall={found.wall}
          photos={found.photos}
          resolveUri={resolveUri}
          reload={reload}
        />
      )}
    </RouteEntityScreen>
  );
}

function WallDetail({
  wall,
  photos,
  resolveUri,
  reload,
}: {
  readonly wall: Wall;
  readonly photos: WallPhotosRead;
  readonly resolveUri: ResolveStoredFileUri;
  readonly reload: () => void;
}) {
  const { t } = useTranslation();
  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.detail}>
      <Text accessibilityRole="header" style={styles.name}>
        {wall.name}
      </Text>
      <View style={styles.section}>
        <Text accessibilityRole="header" style={styles.sectionTitle}>
          {t('wallDetail.photosTitle')}
        </Text>
        {photos.kind === 'failed' ? (
          <PhotoReadFailure error={photos.error} onRetry={reload} />
        ) : photos.photos.length === 0 ? (
          <Text style={styles.secondary}>{t('wallDetail.noPhotos')}</Text>
        ) : (
          groupByStage(photos.photos).map((group) => (
            <StageSection key={group.stage} group={group} resolveUri={resolveUri} />
          ))
        )}
      </View>
    </ScrollView>
  );
}

/** What went wrong reading the Photos, what now, and "Erneut versuchen" where it can help. */
function PhotoReadFailure({
  error,
  onRetry,
}: {
  readonly error: unknown;
  readonly onRetry: () => void;
}) {
  const { t } = useTranslation();
  const { title, message } = repositoryErrorKeys(error);
  return (
    <View style={styles.failure}>
      <Text accessibilityRole="header" style={styles.failureTitle}>
        {t(title)}
      </Text>
      <Text>{t(message)}</Text>
      {canRetryPhotoRead(error) ? (
        <ActionButton label={t('wallDetail.retry')} onPress={onRetry} />
      ) : null}
    </View>
  );
}

/** One stage: its heading and its Photos. */
function StageSection({
  group,
  resolveUri,
}: {
  readonly group: StageGroup;
  readonly resolveUri: ResolveStoredFileUri;
}) {
  const { t } = useTranslation();
  const stage = t(`photoStage.${group.stage}`);
  const count = group.photos.length;
  return (
    <View style={styles.stage}>
      <Text
        accessibilityRole="header"
        accessibilityLabel={t('wallDetail.stageLabel', {
          stage,
          count,
          number: format.number(count),
        })}
        style={styles.stageTitle}
      >
        {stage}
      </Text>
      {group.photos.map((photo) => (
        <PhotoRow key={photo.id} photo={photo} stage={stage} resolveUri={resolveUri} />
      ))}
    </View>
  );
}

/**
 * A Photo as a row with its preview, date and note; tapping it opens the full view. One button for
 * screen readers, labelled with date, stage and note.
 */
function PhotoRow({
  photo,
  stage,
  resolveUri,
}: {
  readonly photo: Photo;
  readonly stage: string;
  readonly resolveUri: ResolveStoredFileUri;
}) {
  const { t } = useTranslation();
  const date = format.date(photo.takenAt);
  const label =
    photo.note === null
      ? t('wallDetail.photoLabel', { date, stage })
      : t('wallDetail.photoLabelWithNote', { date, stage, note: photo.note });
  return (
    <View style={styles.photoEntry}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityHint={t('wallDetail.photoHint')}
        onPress={() => router.push(photoViewerHref(photo.id))}
        style={({ pressed }) => [styles.photo, pressed ? styles.photoPressed : null]}
      >
        <PhotoPreview photo={photo} resolveUri={resolveUri} />
        <View style={styles.photoText}>
          <Text style={styles.photoDate}>{t('wallDetail.takenAt', { date })}</Text>
          {photo.note === null ? null : <Text style={styles.secondary}>{photo.note}</Text>}
        </View>
      </Pressable>
      <ActionButton
        label={t('wallDetail.edit')}
        accessibilityLabel={t('wallDetail.editLabel', { date, stage })}
        onPress={() => router.push(editPhotoHref(photo.id))}
      />
    </View>
  );
}

/**
 * A Photo's preview, or a placeholder when the stored path names no file (`resolveUri` returns
 * null) or the file fails to load (missing or unreadable): never a crash, and nothing is written.
 * Hidden from screen readers; the row's label says what matters.
 */
function PhotoPreview({
  photo,
  resolveUri,
}: {
  readonly photo: Photo;
  readonly resolveUri: ResolveStoredFileUri;
}) {
  const { t } = useTranslation();
  const [failed, setFailed] = useState(false);
  const uri = failed ? null : resolveUri(photo.filePath);
  if (uri === null) {
    return (
      <View
        style={[styles.preview, styles.previewUnavailable]}
        testID={WALL_PHOTO_UNAVAILABLE_TEST_ID}
        importantForAccessibility="no-hide-descendants"
        accessibilityElementsHidden
      >
        <Text style={styles.previewUnavailableText}>{t('wallDetail.previewUnavailable')}</Text>
      </View>
    );
  }
  return (
    <Image
      source={{ uri }}
      style={styles.preview}
      resizeMode="cover"
      testID={WALL_PHOTO_PREVIEW_TEST_ID}
      accessibilityIgnoresInvertColors
      onError={() => setFailed(true)}
    />
  );
}

const styles = StyleSheet.create({
  // The frame of `RouteEntityScreen` centres its content; the detail takes the full width.
  scroll: { alignSelf: 'stretch', flex: 1 },
  detail: { gap: 24 },
  section: { gap: 16 },
  name: { fontSize: 24, fontWeight: 'bold' },
  sectionTitle: { fontSize: 18, fontWeight: '600' },
  stage: { gap: 8 },
  stageTitle: { fontSize: 16, fontWeight: '600', color: '#1A1A1A' },
  // 7.4:1 on white, as the secondary texts of the room detail.
  secondary: { color: '#555555' },
  failure: { gap: 8 },
  failureTitle: { fontSize: 16, fontWeight: '600' },
  photoEntry: { gap: 8 },
  photo: {
    minHeight: MIN_TOUCH_TARGET,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#B0B7C3',
    backgroundColor: '#F4F6FA',
  },
  photoPressed: { backgroundColor: '#DDE3EE' },
  photoText: { flex: 1, gap: 2 },
  photoDate: { fontSize: 16, color: '#1A1A1A' },
  preview: {
    width: PREVIEW_SIZE,
    height: PREVIEW_SIZE,
    borderRadius: 6,
    backgroundColor: '#DDE3EE',
  },
  previewUnavailable: { alignItems: 'center', justifyContent: 'center', padding: 4 },
  previewUnavailableText: { fontSize: 10, textAlign: 'center', color: '#3A3F47' },
});
