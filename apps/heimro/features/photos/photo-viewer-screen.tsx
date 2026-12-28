/**
 * A wall photo in full view (#140), opened from the wall detail (#43) with the photo's ID. It
 * shows the photo screen-filling with zoom (`ZoomablePhoto`), pages through the photos of the
 * same wall in the order of the wall detail, and shows stage, date and note. A photo whose file
 * is missing or unreadable gets a message with a retry instead; showing a photo changes no data.
 * "Foto löschen" moves the shown photo to the trash behind the shared delete dialog
 * (`useCascadeDelete`, #164); its file stays until the purge. If a failed delete leaves open
 * whether the photo went (an uncertain COMMIT), the view checks it and, if it is gone, moves on to
 * a neighbour as after a delete (#179). "Markierungen" opens the shown photo in the photo editor
 * (#219). An unknown ID, or a photo that belongs to no wall, gets the "not found" message of
 * `RouteEntityScreen` with the way back to Home.
 */
import type { EntityId, Photo } from '@nordbrise/home-core';
import { router } from 'expo-router';
import type { TFunction } from 'i18next';
import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaView } from 'react-native-safe-area-context';

import { format } from '../../i18n/format';
import type { ResolveStoredFileUri } from '../../services/files/stored-file-uri';
import type { Repositories } from '../../services/data-access/guarded-repositories';
import { repositoryErrorKeys } from '../../services/data-access/repository-error-message';
import { askWithAlert, type AskDialog, type DialogButton } from '../../services/dialog';
import { useOpenOnce } from '../navigation/use-open-once';
import type { FindEntity, RouteParam } from '../objects/route-entity';
import { RouteEntityScreen } from '../objects/route-entity-screen';
import { photoEditorHref } from '../photo-editor/photo-editor-screen';
import { useCascadeDelete } from '../trash/use-cascade-delete';
import { photoAfterDelete, stepPhoto, wallDetailOrder } from './photo-viewer';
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
      {(wallPhotos, access, reload) => (
        <PhotoViewer
          photos={wallPhotos.photos}
          initialIndex={wallPhotos.index}
          resolveUri={resolveUri}
          photoRepository={access.repositories.photo}
          reload={reload}
        />
      )}
    </RouteEntityScreen>
  );
}

interface PhotoViewerProps {
  readonly photos: readonly Photo[];
  readonly initialIndex: number;
  readonly resolveUri: (filePath: string) => string | null;
  /**
   * Previews and moves a photo to the trash (#164), and checks after an open outcome whether the
   * shown photo is still active (#179).
   */
  readonly photoRepository: Pick<
    Repositories['photo'],
    'countCascade' | 'moveToTrash' | 'findById'
  >;
  /** Reads the photos of the wall again. */
  readonly reload: () => void;
}

/** The viewer over a non-empty list of photos. */
function PhotoViewer({
  photos,
  initialIndex,
  resolveUri,
  photoRepository,
  reload,
}: PhotoViewerProps) {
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

  // After the shown photo went to the trash: the next photo of the wall, else the previous one;
  // without either, back to where the viewer was opened from. The route then names the photo
  // shown; the changed param reads the wall again, so that read never looks for the one in the
  // trash.
  const afterDelete = useCallback(() => {
    const neighbour = photoAfterDelete(photos, index);
    if (neighbour === null) {
      router.back();
      return;
    }
    setShownId(neighbour.id);
    router.setParams({ photoId: neighbour.id });
  }, [photos, index]);
  // After a failed delete whose outcome is open (an uncertain COMMIT, or the photo was gone
  // already): if the shown photo is gone, go on as after a delete (#179); reading the wall again
  // would look for it by the route and end on "Foto nicht gefunden". If it is still there, read
  // the wall again as before. A failed check is explained and leaves the view as it is.
  const reloadAfterFailure = useCallback(() => {
    if (shownId === undefined) {
      reload();
      return;
    }
    void checkShownPhoto(() => photoRepository.findById(shownId), {
      onGone: afterDelete,
      onPresent: reload,
      ask: askWithAlert,
      t,
    });
  }, [shownId, photoRepository, afterDelete, reload, t]);
  const startDelete = useCascadeDelete({ onDeleted: afterDelete, onReload: reloadAfterFailure });
  const openMarkings = useOpenOnce((id: EntityId) => router.push(photoEditorHref(id)));

  if (photo === undefined) return null;

  const uri = resolveUri(photo.filePath);
  const unreadable = uri === null || failedIds.has(photo.id);
  const position = format.number(index + 1);
  // Not `count`: i18next reads that option as a number for plural forms.
  const total = format.number(photos.length);
  const date = format.date(photo.takenAt);
  const stage = t(`photoStage.${photo.stage}`);

  const deletePhoto = (): void => {
    const id = photo.id;
    startDelete({
      kind: 'photo',
      // A photo has no name; the dialog's title names it by its date.
      name: t('photoViewer.deleteName', { date }),
      countCascade: () => photoRepository.countCascade(id),
      moveToTrash: () => photoRepository.moveToTrash(id),
    });
  };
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
          <View style={styles.barActions}>
            <ViewerButton
              label={t('photoViewer.markings')}
              accessibilityLabel={t('photoViewer.markingsLabel', { position, total })}
              onPress={() => openMarkings(photo.id)}
            />
            <ViewerButton
              label={t('photoViewer.delete')}
              accessibilityLabel={t('photoViewer.deleteLabel', { position, total })}
              onPress={deletePhoto}
            />
            <ViewerButton label={t('photoViewer.close')} onPress={() => router.back()} />
          </View>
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

/** What `checkShownPhoto` does with the outcome of its read. */
interface ShownPhotoCheck {
  /** The photo is no longer active (in the trash or missing). */
  readonly onGone: () => void;
  /** The photo is still active. */
  readonly onPresent: () => void;
  readonly ask: AskDialog;
  readonly t: TFunction;
}

type ReadFailureChoice = 'retry' | 'close';

/**
 * Reads whether the shown photo is still active and hands the outcome on. A failed read gets the
 * message of every repository error (`repositoryErrorKeys`) with "Schließen", and the error's
 * button where reading again can help; that button reads again, closing leaves the view as it is.
 */
async function checkShownPhoto(
  read: () => Photo | null,
  { onGone, onPresent, ask, t }: ShownPhotoCheck,
): Promise<void> {
  for (;;) {
    let shown: Photo | null;
    try {
      shown = read();
    } catch (error: unknown) {
      const keys = repositoryErrorKeys(error);
      const close: DialogButton<ReadFailureChoice> = {
        choice: 'close',
        label: t('photoViewer.close'),
        style: 'cancel',
      };
      // A read never fails for lack of storage; should it anyhow, reading again is no fix.
      const buttons: DialogButton<ReadFailureChoice>[] =
        keys.action === null || keys.action.kind === 'manage-storage'
          ? [close]
          : [close, { choice: 'retry', label: t(keys.action.label), style: 'default' }];
      const choice = await ask({
        title: t(keys.title),
        message: t(keys.message),
        buttons,
        dismissChoice: 'close',
      });
      if (choice === 'retry') continue;
      return;
    }
    if (shown === null) onGone();
    else onPresent();
    return;
  }
}

interface ViewerButtonProps {
  readonly label: string;
  /** What a screen reader says, where it needs more than `label`; `label` otherwise. */
  readonly accessibilityLabel?: string;
  readonly onPress: () => void;
  readonly disabled?: boolean;
}

/** A light text button on the dark viewer; at least 44 pt high, for fingers and screen readers. */
function ViewerButton({
  label,
  accessibilityLabel = label,
  onPress,
  disabled = false,
}: ViewerButtonProps) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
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
  barActions: { flexDirection: 'row', gap: 8 },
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
