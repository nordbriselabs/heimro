/**
 * Room detail (spec "Screens and navigation", F1 point 4): the Room's name with "Umbenennen", its
 * Walls oldest first, each opening the wall detail, and "Wand anlegen". Each Wall shows how many
 * Photos it has and its newest as a small preview, or a placeholder with a hint (#141); a preview
 * whose file is missing or unreadable shows a placeholder too. Below stand the documents and devices
 * of the Room (`room-records.tsx`, #479). Materials and the room timeline come with their issues. An
 * unknown ID shows an error with the way back to Home. Back from any screen opened from here, the
 * frame reads the Room with everything on the page again (`RouteEntityScreen`), so a change shows
 * without a restart. The screen's
 * writes are "Raum löschen" (#37) and "Wand löschen" per Wall (#163): a dialog names how many
 * Walls, Photos, … go along to the trash (`features/trash/cascade-delete.ts`). After the Room's
 * delete the screen leads back to Home; after a Wall's it reads the Room again.
 */
import type { Room, Wall, WallPhotoSummary } from '@nordbrise/home-core';
import { router } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Image, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { format } from '../../i18n/format';
import type { ResolveStoredFileUri } from '../../services/files/stored-file-uri';
import { useOpenOnce } from '../navigation/use-open-once';
import type { RouteParam } from '../objects/route-entity';
import type { Repositories } from '../../services/data-access/guarded-repositories';
import { RouteEntityScreen } from '../objects/route-entity-screen';
import { useCascadeDelete } from '../trash/use-cascade-delete';
import { ActionButton } from '../ui/action-button';
import { findRoomDetail, type RoomDetail as RoomDetailRead } from './room-detail';
import { RoomRecords } from './room-records';

/** Android's minimum touch target, as in `ActionButton`. */
const MIN_TOUCH_TARGET = 48;

/** The edge of the square preview of a Wall's newest photo. */
const PREVIEW_SIZE = 56;

/** The route Home sits on; deleting the Room leads back to it. */
const HOME_ROUTE = '/';

/** The route of "Raum umbenennen"; `roomId` is filled in with the shown Room's. */
const RENAME_ROOM_ROUTE = '/room/rename';

/** The route of "Wand anlegen"; `roomId` is filled in with the shown Room's. */
const CREATE_WALL_ROUTE = '/wall/new';

/** The route of the wall detail; `wallId` is filled in per row. */
const WALL_ROUTE = '/wall/[wallId]';

/** Props of `RoomDetailScreen`. */
export interface RoomDetailScreenProps {
  /** The route's `roomId`, as `useLocalSearchParams` hands it over. */
  readonly roomId: RouteParam;
  /** Where a stored photo file lies on the device (`storedFileUri` over the document directory). */
  readonly resolveUri: ResolveStoredFileUri;
}

/** The Room with everything in it, or why it cannot be shown. */
export function RoomDetailScreen({ roomId, resolveUri }: RoomDetailScreenProps) {
  return (
    <RouteEntityScreen
      param={roomId}
      find={findRoomDetail}
      notFound={{ title: 'routeEntity.room.notFoundTitle', message: 'routeEntity.room.notFound' }}
    >
      {(found, { repositories }, reload) => (
        <RoomDetail
          found={found}
          resolveUri={resolveUri}
          trash={repositories.trash}
          reload={reload}
        />
      )}
    </RouteEntityScreen>
  );
}

/** After the Room went to the trash: back to Home, which reads its rooms again. */
function leaveToHome() {
  router.dismissTo(HOME_ROUTE);
}

function RoomDetail({
  found,
  resolveUri,
  trash,
  reload,
}: {
  readonly found: RoomDetailRead;
  readonly resolveUri: ResolveStoredFileUri;
  readonly trash: Repositories['trash'];
  readonly reload: () => void;
}) {
  const { t } = useTranslation();
  const { room, walls, wallPhotos } = found;
  const params = { roomId: room.id };
  const rename = useOpenOnce(() => router.push({ pathname: RENAME_ROOM_ROUTE, params }));
  const createWall = useOpenOnce(() => router.push({ pathname: CREATE_WALL_ROUTE, params }));
  // One flow for the Room and its Walls, so the screen never shows two delete dialogs. The Room's
  // delete leads back to Home; a Wall's keeps the Room and reads its Walls and summaries again.
  const startDelete = useCascadeDelete({
    onDeleted: ({ kind }) => (kind === 'room' ? leaveToHome() : reload()),
    onReload: reload,
  });
  const root = { entity: 'room', id: room.id } as const;
  const deleteRoom = () =>
    startDelete({
      kind: 'room',
      name: room.name,
      countCascade: () => trash.countCascade(root),
      moveToTrash: () => trash.moveToTrash(root),
    });
  const deleteWall = (wall: Wall) => {
    const wallRoot = { entity: 'wall', id: wall.id } as const;
    startDelete({
      kind: 'wall',
      name: wall.name,
      countCascade: () => trash.countCascade(wallRoot),
      moveToTrash: () => trash.moveToTrash(wallRoot),
    });
  };
  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.detail}>
      <View style={styles.section}>
        <Text accessibilityRole="header" style={styles.name}>
          {room.name}
        </Text>
        <ActionButton label={t('routeEntity.room.rename')} onPress={rename} />
        <ActionButton label={t('cascadeDelete.deleteRoom')} onPress={deleteRoom} />
      </View>
      <View style={styles.section}>
        <Text accessibilityRole="header" style={styles.sectionTitle}>
          {t('roomDetail.wallsTitle')}
        </Text>
        {walls.length === 0 ? <Text style={styles.noWalls}>{t('roomDetail.noWalls')}</Text> : null}
        {walls.map((wall) => (
          <View key={wall.id} style={styles.wallEntry}>
            <WallRow wall={wall} photos={wallPhotos.get(wall.id) ?? null} resolveUri={resolveUri} />
            <ActionButton
              label={t('cascadeDelete.deleteWall')}
              accessibilityLabel={t('cascadeDelete.deleteWallOf', { wall: wall.name })}
              onPress={() => deleteWall(wall)}
            />
          </View>
        ))}
        <ActionButton label={t('roomDetail.createWall')} onPress={createWall} />
      </View>
      <RoomRecords found={found} reload={reload} />
    </ScrollView>
  );
}

/**
 * A Wall as a row with its photo count and newest photo; tapping it opens the wall detail. The
 * row is one button for screen readers, labelled with the Wall's name and its number of photos.
 */
function WallRow({
  wall,
  photos,
  resolveUri,
}: {
  readonly wall: Wall;
  readonly photos: WallPhotoSummary | null;
  readonly resolveUri: ResolveStoredFileUri;
}) {
  const { t } = useTranslation();
  const count = photos?.photoCount ?? 0;
  const number = format.number(count);
  const label =
    count === 0
      ? t('roomDetail.wallLabelNoPhotos', { wall: wall.name })
      : t('roomDetail.wallLabel', { wall: wall.name, count, number });
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={() => router.push({ pathname: WALL_ROUTE, params: { wallId: wall.id } })}
      style={({ pressed }) => [styles.wall, pressed ? styles.wallPressed : null]}
    >
      <WallPreview photos={photos} resolveUri={resolveUri} />
      <View style={styles.wallText}>
        <Text style={styles.wallName}>{wall.name}</Text>
        <Text style={styles.wallPhotos}>
          {count === 0
            ? t('roomDetail.noWallPhotos')
            : t('roomDetail.wallPhotoCount', { count, number })}
        </Text>
      </View>
    </Pressable>
  );
}

/**
 * The newest photo of a Wall as a small preview. A placeholder instead when the Wall has no photo,
 * when the stored path names no file (`resolveUri` returns null), or when the file fails to load
 * (missing or unreadable): never a crash, and nothing is written. Hidden from screen readers; the
 * row's label says what matters.
 */
function WallPreview({
  photos,
  resolveUri,
}: {
  readonly photos: WallPhotoSummary | null;
  readonly resolveUri: ResolveStoredFileUri;
}) {
  const { t } = useTranslation();
  // The ID of the photo whose file failed to load; another newest photo after a reload tries again.
  const [failedPhotoId, setFailedPhotoId] = useState<string | null>(null);
  if (photos === null) {
    return <View style={styles.preview} testID="wall-preview-empty" />;
  }
  const photo = photos.newestPhoto;
  const uri = failedPhotoId === photo.id ? null : resolveUri(photo.filePath);
  if (uri === null) {
    return (
      <View
        style={[styles.preview, styles.previewUnavailable]}
        testID="wall-preview-unavailable"
        importantForAccessibility="no-hide-descendants"
        accessibilityElementsHidden
      >
        <Text style={styles.previewUnavailableText}>{t('roomDetail.previewUnavailable')}</Text>
      </View>
    );
  }
  return (
    <Image
      source={{ uri }}
      style={styles.preview}
      resizeMode="cover"
      testID="wall-preview"
      accessibilityIgnoresInvertColors
      onError={() => setFailedPhotoId(photo.id)}
    />
  );
}

const styles = StyleSheet.create({
  // The frame of `RouteEntityScreen` centres its content; the detail takes the full width.
  scroll: { alignSelf: 'stretch', flex: 1 },
  detail: { gap: 24 },
  section: { gap: 12 },
  name: { fontSize: 24, fontWeight: 'bold' },
  sectionTitle: { fontSize: 18, fontWeight: '600' },
  // 7.4:1 on white, as the secondary texts of the overview.
  noWalls: { color: '#555555' },
  // A Wall's row with its "Wand löschen" below: a sibling, not inside the row's button, so a
  // screen reader reaches both.
  wallEntry: { gap: 8 },
  wall: {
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
  wallPressed: { backgroundColor: '#DDE3EE' },
  wallText: { flex: 1, gap: 2 },
  wallName: { fontSize: 16, fontWeight: '500', color: '#1A1A1A' },
  // 7.4:1 on white; on the row's #F4F6FA still above 6.8:1.
  wallPhotos: { fontSize: 14, color: '#555555' },
  preview: {
    width: PREVIEW_SIZE,
    height: PREVIEW_SIZE,
    borderRadius: 6,
    backgroundColor: '#DDE3EE',
  },
  previewUnavailable: { alignItems: 'center', justifyContent: 'center', padding: 4 },
  previewUnavailableText: { fontSize: 10, textAlign: 'center', color: '#3A3F47' },
});
