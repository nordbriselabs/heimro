import type { Wall } from '@nordbrise/home-core';
import { useLocalSearchParams } from 'expo-router';
import { StyleSheet, Text } from 'react-native';

import type { FindEntity } from '../../../../features/objects/route-entity';
import { RouteEntityScreen } from '../../../../features/objects/route-entity-screen';

/** Module level, so the screen's lookup runs once per ID, not on every render. */
const findWall: FindEntity<Wall> = (repositories, id) => repositories.wall.findById(id);

/**
 * Wall detail (spec "Screens and navigation", F2). For now only the wall's name: the photos by
 * stage come with their issue. An unknown ID shows an error with the way back to Home.
 */
export default function WallDetailScreen() {
  const { wallId } = useLocalSearchParams<{ wallId: string }>();
  return (
    <RouteEntityScreen
      param={wallId}
      find={findWall}
      notFound={{ title: 'routeEntity.wall.notFoundTitle', message: 'routeEntity.wall.notFound' }}
    >
      {(wall) => (
        <Text accessibilityRole="header" style={styles.name}>
          {wall.name}
        </Text>
      )}
    </RouteEntityScreen>
  );
}

const styles = StyleSheet.create({
  name: { fontSize: 24, fontWeight: 'bold' },
});
