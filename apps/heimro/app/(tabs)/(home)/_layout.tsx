import { Stack } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { recordScreens } from '../../../features/navigation/record-screens';

/**
 * Keeps the overview below every screen of the stack. A direct link (`heimro://room/<id>`, the
 * camera button's jump into a wall) would otherwise open a stack with only that screen: no back
 * button, and the Home tab would not lead to the overview. `anchor` is the current name of the
 * deprecated `initialRouteName` (Expo Router docs, "Router settings").
 */
export const unstable_settings = { anchor: 'index' };

/**
 * The stack of the Home tab: the property overview, editing the property and creating a floor or
 * a room from it, sorting and renaming the floors, renaming a room and creating a wall from its
 * detail, and the path down to a wall (spec "Screens and navigation": room detail, then wall
 * detail). Inside the tab, so the tab bar stays visible and the back button leads up the path.
 * From the wall detail, a wall photo opens in full view: a full-screen modal without header, with
 * its own close button; a photo's "Bearbeiten" opens its note and stage (#190). "Markierungen" in
 * the full view and the wall detail opens the photo editor (#219), also full screen. "Überlagerung"
 * in the wall detail opens the before/after overlay of the wall (#252), and from there aligning its
 * two photos (#254) and adjusting a stored alignment by hand (#255), full screen as the photo
 * editor. The overview's camera button opens `photo/new` (#297); once the photo is saved, the page of
 * its wall takes that place. The room detail opens the pages and forms of its documents and devices,
 * shared with the Documents tab (#479). Every title goes through i18n, so no header shows a route
 * name.
 */
export default function HomeStackLayout() {
  const { t } = useTranslation();
  return (
    <Stack>
      <Stack.Screen name="index" options={{ title: t('tabs.home.title') }} />
      <Stack.Screen name="property/edit" options={{ title: t('propertyEdit.title') }} />
      <Stack.Screen name="floor/edit" options={{ title: t('floorEdit.title') }} />
      <Stack.Screen name="floor/new" options={{ title: t('floorCreate.title') }} />
      <Stack.Screen name="floor/rename" options={{ title: t('floorRename.title') }} />
      <Stack.Screen name="room/new" options={{ title: t('roomCreate.title') }} />
      <Stack.Screen name="room/rename" options={{ title: t('roomRename.title') }} />
      <Stack.Screen name="room/[roomId]" options={{ title: t('routeEntity.room.title') }} />
      <Stack.Screen name="wall/new" options={{ title: t('wallCreate.title') }} />
      <Stack.Screen name="wall/[wallId]" options={{ title: t('routeEntity.wall.title') }} />
      <Stack.Screen name="wall/overlay" options={{ title: t('overlay.title') }} />
      <Stack.Screen
        name="wall/align"
        options={{
          title: t('overlay.align.title'),
          headerShown: false,
          presentation: 'fullScreenModal',
        }}
      />
      <Stack.Screen
        name="wall/fine-tune"
        options={{
          title: t('overlay.fineTune.title'),
          headerShown: false,
          presentation: 'fullScreenModal',
        }}
      />
      <Stack.Screen name="photo/new" options={{ title: t('newPhoto.title') }} />
      <Stack.Screen name="photo/edit" options={{ title: t('photoEdit.title') }} />
      <Stack.Screen
        name="photo/[photoId]"
        options={{
          title: t('photoViewer.title'),
          headerShown: false,
          presentation: 'fullScreenModal',
        }}
      />
      <Stack.Screen
        name="photo/markings"
        options={{
          title: t('photoEditor.title'),
          headerShown: false,
          presentation: 'fullScreenModal',
        }}
      />
      {recordScreens(t)}
    </Stack>
  );
}
