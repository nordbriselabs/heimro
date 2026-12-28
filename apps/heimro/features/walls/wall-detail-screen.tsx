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
 * shows a placeholder. "Foto löschen" next to "Bearbeiten" (#176) runs the shared delete flow of
 * the full view (`useCascadeDelete`, kind `'photo'`): it asks first and moves the photo to the
 * trash; the screen then reads the Wall again, so the photo, and a stage left without photos, are
 * gone. "Abbrechen" writes nothing; a failure is explained by the flow and leaves the photo as it
 * is. The file stays until the purge. With at least two Photos read, "Überlagerung" below the
 * section heading opens the before/after overlay of the Wall (`/wall/overlay`, #252).
 *
 * "Foto aufnehmen" (#295) opens the camera, "Foto aus der Galerie" (#294) the system's picker. The
 * camera, the photo's progress and the save step (`PhotoCaptureView`) take the place of the Wall
 * until the photo is saved or given up; the Wall is then read anew. In the save step the user can
 * choose another Wall (#296); its page then opens above this one, so the user sees the photo there.
 * Nothing else is written here.
 */
import type { EntityId, Photo, Wall } from '@nordbrise/home-core';
import { router, useIsFocused } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Image, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { format } from '../../i18n/format';
import type { Repositories } from '../../services/data-access/guarded-repositories';
import { repositoryErrorKeys } from '../../services/data-access/repository-error-message';
import type { ResolveStoredFileUri } from '../../services/files/stored-file-uri';
import { useOpenOnce } from '../navigation/use-open-once';
import type { RouteParam } from '../objects/route-entity';
import { RouteEntityScreen } from '../objects/route-entity-screen';
import { canOpenOverlay, overlayHref } from '../overlay/overlay-selection';
import { photoEditorHref } from '../photo-editor/photo-editor-screen';
import { editPhotoHref } from '../photos/edit-photo-screen';
import { isCaptureShown, PhotoCaptureView } from '../photos/photo-capture-view';
import { PhotoProgress } from '../photos/photo-progress';
import { photoViewerHref } from '../photos/photo-viewer';
import { SavePhotoStep } from '../photos/save-photo-step';
import {
  usePhotoCapture,
  type PhotoCaptureService,
  type WallPhotoTarget,
} from '../photos/use-photo-capture';
import { useCascadeDelete } from '../trash/use-cascade-delete';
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

/** The route of this screen, for another Wall. */
const WALL_ROUTE = '/wall/[wallId]';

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
  /** Taking, picking, processing and saving a new photo; must be stable. */
  readonly photoCapture: PhotoCaptureService;
}

/** The Wall with its Photos by stage, a new photo on its way to it, or why it cannot be shown. */
export function WallDetailScreen({ wallId, resolveUri, photoCapture }: WallDetailScreenProps) {
  // Above the frame, which reads the Wall again on every return: a failed read then replaces what
  // is below it, and must not take an unsaved photo with it.
  const capture = usePhotoCapture<WallPhotoTarget>(photoCapture);
  /** The other Wall a photo of this page was saved to, until its page is open. */
  const [savedTo, setSavedTo] = useState<EntityId | null>(null);
  // The save can end while another tab is open, which must stay in front.
  const isFocused = useIsFocused();
  useEffect(() => {
    if (savedTo === null || !isFocused) return;
    setSavedTo(null);
    router.push({ pathname: WALL_ROUTE, params: { wallId: savedTo } });
  }, [savedTo, isFocused]);
  if (isCaptureShown(capture.state)) {
    return (
      <PhotoCaptureView
        subject="wall"
        state={capture.state}
        capture={capture}
        service={photoCapture}
      >
        {({ photo, target }) => (
          <SavePhotoStep
            photo={photo}
            wall={target.wall}
            access={target.access}
            service={photoCapture}
            onSaved={(wallOfPhoto) => {
              capture.close();
              if (wallOfPhoto !== target.wall.id) setSavedTo(wallOfPhoto);
            }}
            onClose={capture.close}
          />
        )}
      </PhotoCaptureView>
    );
  }
  return (
    <RouteEntityScreen
      param={wallId}
      find={findWallWithPhotos}
      notFound={{ title: 'routeEntity.wall.notFoundTitle', message: 'routeEntity.wall.notFound' }}
    >
      {(found, access, reload) => (
        <WallDetail
          wall={found.wall}
          photos={found.photos}
          resolveUri={resolveUri}
          photoRepository={access.repositories.photo}
          reload={reload}
          takePhoto={() => capture.openCamera({ wall: found.wall, access })}
          addFromGallery={() => capture.start({ wall: found.wall, access })}
          isPicking={capture.state.kind === 'picking'}
        />
      )}
    </RouteEntityScreen>
  );
}

/** What deleting a Photo needs from the repository: the preview and the move to the trash. */
type PhotoDeleteRepository = Pick<Repositories['photo'], 'countCascade' | 'moveToTrash'>;

/** Moves one Photo to the trash; the dialog's title names it by `date`. */
type DeletePhoto = (photo: Photo, date: string) => void;

function WallDetail({
  wall,
  photos,
  resolveUri,
  photoRepository,
  reload,
  takePhoto,
  addFromGallery,
  isPicking,
}: {
  readonly wall: Wall;
  readonly photos: WallPhotosRead;
  readonly resolveUri: ResolveStoredFileUri;
  readonly photoRepository: PhotoDeleteRepository;
  readonly reload: () => void;
  readonly takePhoto: () => void;
  readonly addFromGallery: () => void;
  /** The picker is open, or the system still loads the picked photo, for example from iCloud. */
  readonly isPicking: boolean;
}) {
  const { t } = useTranslation();
  // After a delete, and after a failure whose outcome is open, the Wall is read again: what is
  // stored decides what the screen shows.
  const startDelete = useCascadeDelete({ onDeleted: reload, onReload: reload });
  const deletePhoto = useCallback<DeletePhoto>(
    (photo, date) => {
      const id = photo.id;
      startDelete({
        kind: 'photo',
        name: t('wallDetail.deleteName', { date }),
        countCascade: () => photoRepository.countCascade(id),
        moveToTrash: () => photoRepository.moveToTrash(id),
      });
    },
    [startDelete, photoRepository, t],
  );
  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.detail}>
      <Text accessibilityRole="header" style={styles.name}>
        {wall.name}
      </Text>
      <View style={styles.section}>
        <Text accessibilityRole="header" style={styles.sectionTitle}>
          {t('wallDetail.photosTitle')}
        </Text>
        <ActionButton label={t('wallDetail.takePhoto')} onPress={takePhoto} disabled={isPicking} />
        <ActionButton
          label={t('wallDetail.fromGallery')}
          onPress={addFromGallery}
          disabled={isPicking}
        />
        {isPicking ? <PhotoProgress text={t('photoCapture.picking')} /> : null}
        {canOpenOverlay(photos) ? (
          <ActionButton
            label={t('wallDetail.overlay')}
            onPress={() => router.push(overlayHref(wall.id))}
          />
        ) : null}
        {photos.kind === 'failed' ? (
          <PhotoReadFailure error={photos.error} onRetry={reload} />
        ) : photos.photos.length === 0 ? (
          <Text style={styles.secondary}>{t('wallDetail.noPhotos')}</Text>
        ) : (
          groupByStage(photos.photos).map((group) => (
            <StageSection
              key={group.stage}
              group={group}
              resolveUri={resolveUri}
              onDelete={deletePhoto}
            />
          ))
        )}
      </View>
    </ScrollView>
  );
}

/**
 * What went wrong reading the Photos, what now, and "Erneut versuchen" where it can help. Also
 * used by the overlay (#252), which reads the same Photos.
 */
export function PhotoReadFailure({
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
  onDelete,
}: {
  readonly group: StageGroup;
  readonly resolveUri: ResolveStoredFileUri;
  readonly onDelete: DeletePhoto;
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
        <PhotoRow
          key={photo.id}
          photo={photo}
          stage={stage}
          resolveUri={resolveUri}
          onDelete={onDelete}
        />
      ))}
    </View>
  );
}

/**
 * A Photo as a row with its preview, date and note; tapping it opens the full view. For screen
 * readers one button labelled with date, stage and note, and beside it "Foto löschen", labelled
 * with date and stage. Two buttons side by side, never one inside the other.
 */
function PhotoRow({
  photo,
  stage,
  resolveUri,
  onDelete,
}: {
  readonly photo: Photo;
  readonly stage: string;
  readonly resolveUri: ResolveStoredFileUri;
  readonly onDelete: DeletePhoto;
}) {
  const { t } = useTranslation();
  const edit = useOpenOnce(() => router.push(editPhotoHref(photo.id)));
  const openMarkings = useOpenOnce(() => router.push(photoEditorHref(photo.id)));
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
      <View style={styles.photoActions}>
        <ActionButton
          label={t('wallDetail.edit')}
          accessibilityLabel={t('wallDetail.editLabel', { date, stage })}
          onPress={edit}
        />
        <ActionButton
          label={t('wallDetail.markings')}
          accessibilityLabel={t('wallDetail.markingsLabel', { date, stage })}
          onPress={openMarkings}
        />
        <ActionButton
          label={t('wallDetail.delete')}
          accessibilityLabel={t('wallDetail.deleteLabel', { date, stage })}
          onPress={() => onDelete(photo, date)}
        />
      </View>
    </View>
  );
}

/**
 * A Photo's preview, or a placeholder when the stored path names no file (`resolveUri` returns
 * null) or the file fails to load (missing or unreadable): never a crash, and nothing is written.
 * Hidden from screen readers; the row's label says what matters. Also used by the overlay (#252).
 */
export function PhotoPreview({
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
  // "Bearbeiten" and "Foto löschen" side by side, wrapping on a narrow screen.
  photoActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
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
