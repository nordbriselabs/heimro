/**
 * Room detail (spec "Screens and navigation", F1 point 4): the Room's name with "Umbenennen", its
 * Walls oldest first, each opening the wall detail, and "Wand anlegen". Materials, devices,
 * documents and the room timeline come with their issues. An unknown ID shows an error with the
 * way back to Home. Back from renaming or from creating a Wall, the frame reads the Room and its
 * Walls again (`RouteEntityScreen`), so the change shows without a restart. The screen itself
 * writes nothing.
 */
import type { Room, Wall } from '@nordbrise/home-core';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import type { RouteParam } from '../objects/route-entity';
import { RouteEntityScreen } from '../objects/route-entity-screen';
import { ActionButton } from '../ui/action-button';
import { findRoomWithWalls } from '../walls/wall-list';

/** Android's minimum touch target, as in `ActionButton`. */
const MIN_TOUCH_TARGET = 48;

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
}

/** The Room with its Walls, or why it cannot be shown. */
export function RoomDetailScreen({ roomId }: RoomDetailScreenProps) {
  return (
    <RouteEntityScreen
      param={roomId}
      find={findRoomWithWalls}
      notFound={{ title: 'routeEntity.room.notFoundTitle', message: 'routeEntity.room.notFound' }}
    >
      {({ room, walls }) => <RoomDetail room={room} walls={walls} />}
    </RouteEntityScreen>
  );
}

function RoomDetail({ room, walls }: { readonly room: Room; readonly walls: readonly Wall[] }) {
  const { t } = useTranslation();
  const params = { roomId: room.id };
  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.detail}>
      <View style={styles.section}>
        <Text accessibilityRole="header" style={styles.name}>
          {room.name}
        </Text>
        <ActionButton
          label={t('routeEntity.room.rename')}
          onPress={() => router.push({ pathname: RENAME_ROOM_ROUTE, params })}
        />
      </View>
      <View style={styles.section}>
        <Text accessibilityRole="header" style={styles.sectionTitle}>
          {t('roomDetail.wallsTitle')}
        </Text>
        {walls.length === 0 ? <Text style={styles.noWalls}>{t('roomDetail.noWalls')}</Text> : null}
        {walls.map((wall) => (
          <WallRow key={wall.id} wall={wall} />
        ))}
        <ActionButton
          label={t('roomDetail.createWall')}
          onPress={() => router.push({ pathname: CREATE_WALL_ROUTE, params })}
        />
      </View>
    </ScrollView>
  );
}

/** A Wall as a row; tapping it opens the wall detail. */
function WallRow({ wall }: { readonly wall: Wall }) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => router.push({ pathname: WALL_ROUTE, params: { wallId: wall.id } })}
      style={({ pressed }) => [styles.wall, pressed ? styles.wallPressed : null]}
    >
      <Text style={styles.wallName}>{wall.name}</Text>
    </Pressable>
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
  wall: {
    minHeight: MIN_TOUCH_TARGET,
    justifyContent: 'center',
    paddingHorizontal: 12,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#B0B7C3',
    backgroundColor: '#F4F6FA',
  },
  wallPressed: { backgroundColor: '#DDE3EE' },
  wallName: { fontSize: 16, fontWeight: '500', color: '#1A1A1A' },
});
