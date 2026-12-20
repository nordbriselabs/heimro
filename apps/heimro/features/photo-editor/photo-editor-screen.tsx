/**
 * The photo editor (#219, spec F4), opened from the full view of a wall photo and from the wall
 * detail with the photo's ID. It shows the photo with zoom and pan (`PhotoEditorCanvas`) and draws
 * every stored marking in the colour of its utility on top; a legend below names each utility
 * shown, so the colour is never the only difference. Drawing, selecting and the reference measure
 * come with their own issues; this screen only reads.
 *
 * Reading changes no data and never touches the photo file. A photo whose file is missing or
 * unreadable gets a message with a retry, like the full view; markings whose stored points break
 * their format (ADR-0041 §6) are not drawn and are counted in a note. An unknown ID gets the "not
 * found" message of `RouteEntityScreen` with the way back to Home, and a failed read its message.
 */
import type { Annotation, EntityId, Photo } from '@nordbrise/home-core';
import { router } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaView } from 'react-native-safe-area-context';

import { format } from '../../i18n/format';
import type { ResolveStoredFileUri } from '../../services/files/stored-file-uri';
import type { FindEntity, RouteParam } from '../objects/route-entity';
import { RouteEntityScreen } from '../objects/route-entity-screen';
import { PhotoEditorCanvas } from './photo-editor-canvas';
import { countByUtility, UTILITY_COLORS } from './utility-colors';

/** The route of the photo editor; `photoId` is filled in with the Photo's. */
const PHOTO_EDITOR_ROUTE = '/photo/markings';

/** Where "Markierungen" of the Photo `photoId` leads, from the full view and the wall detail. */
export function photoEditorHref(photoId: EntityId) {
  return { pathname: PHOTO_EDITOR_ROUTE, params: { photoId } } as const;
}

/** A Photo with what the editor draws on it. */
export interface PhotoMarkings {
  readonly photo: Photo;
  /** The valid markings, in drawing order (oldest first, `listByPhoto`). */
  readonly markings: readonly Annotation[];
  /** How many markings are broken (ADR-0041 §6) and not drawn. */
  readonly invalidCount: number;
}

/**
 * Reads the Photo `id` and its markings. Null for a Photo that is missing or in the trash. Module
 * level, so the lookup runs once per ID.
 */
export const findPhotoMarkings: FindEntity<PhotoMarkings> = (repositories, id) => {
  const photo = repositories.photo.findById(id);
  if (photo === null) return null;
  const markings: Annotation[] = [];
  let invalidCount = 0;
  for (const entry of repositories.annotation.listByPhoto(photo.id)) {
    if (entry.status === 'valid') markings.push(entry.annotation);
    else invalidCount += 1;
  }
  return { photo, markings, invalidCount };
};

/** Props of `PhotoEditorScreen`. */
export interface PhotoEditorScreenProps {
  /** The `photoId` parameter of the route. */
  readonly photoId: RouteParam;
  /** The `file://` URI of a stored file path, or null if it has none (`storedFileUri`). */
  readonly resolveUri: ResolveStoredFileUri;
}

/** The photo editor for the photo the route names, or an error with the way back to Home. */
export function PhotoEditorScreen({ photoId, resolveUri }: PhotoEditorScreenProps) {
  return (
    <RouteEntityScreen
      param={photoId}
      find={findPhotoMarkings}
      notFound={{ title: 'routeEntity.photo.notFoundTitle', message: 'routeEntity.photo.notFound' }}
      fill
    >
      {(found) => <PhotoEditor found={found} resolveUri={resolveUri} />}
    </RouteEntityScreen>
  );
}

/** The editor over a found photo. */
function PhotoEditor({
  found,
  resolveUri,
}: {
  readonly found: PhotoMarkings;
  readonly resolveUri: ResolveStoredFileUri;
}) {
  const { t } = useTranslation();
  const { photo, markings, invalidCount } = found;
  // Whether the file failed to load, and a retry counter that loads the image anew.
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const uri = resolveUri(photo.filePath);
  const unreadable = uri === null || failed;
  const date = format.date(photo.takenAt);
  const stage = t(`photoStage.${photo.stage}`);

  const retry = (): void => {
    setFailed(false);
    setAttempt((previous) => previous + 1);
  };

  return (
    <GestureHandlerRootView style={styles.root}>
      <SafeAreaView style={styles.root} edges={['top', 'bottom', 'left', 'right']}>
        <View style={styles.bar}>
          <Text accessibilityRole="header" style={styles.title}>
            {t('photoEditor.title')}
          </Text>
          <EditorButton label={t('photoEditor.close')} onPress={() => router.back()} />
        </View>
        <View style={styles.stage}>
          {unreadable ? (
            <View style={styles.message}>
              <Text accessibilityRole="header" style={styles.messageTitle}>
                {t('photoEditor.fileUnreadableTitle')}
              </Text>
              <Text style={styles.text}>{t('photoEditor.fileUnreadable')}</Text>
              {uri === null ? null : (
                <EditorButton label={t('photoEditor.retry')} onPress={retry} />
              )}
            </View>
          ) : (
            <PhotoEditorCanvas
              key={String(attempt)}
              uri={uri}
              photo={photo}
              markings={markings}
              accessibilityLabel={t('photoEditor.imageLabel', { date, stage })}
              accessibilityHint={t('photoEditor.imageHint')}
              onError={() => setFailed(true)}
            />
          )}
        </View>
        <ScrollView style={styles.details} contentContainerStyle={styles.detailsContent}>
          <Legend markings={markings} />
          {invalidCount === 0 ? null : (
            <Text style={styles.text}>
              {t('photoEditor.invalid', {
                count: invalidCount,
                number: format.number(invalidCount),
              })}
            </Text>
          )}
        </ScrollView>
      </SafeAreaView>
    </GestureHandlerRootView>
  );
}

/**
 * The utilities drawn on the photo, each with its colour and its label and number of markings,
 * in a fixed order; a note instead when nothing is drawn.
 */
function Legend({ markings }: { readonly markings: readonly Annotation[] }) {
  const { t } = useTranslation();
  const counts = countByUtility(markings);
  if (counts.length === 0) return <Text style={styles.text}>{t('photoEditor.empty')}</Text>;
  return (
    <View style={styles.legend}>
      <Text accessibilityRole="header" style={styles.legendTitle}>
        {t('photoEditor.legendTitle')}
      </Text>
      {counts.map(({ utility, count }) => (
        <View key={utility} style={styles.legendEntry}>
          <View
            style={[styles.swatch, { backgroundColor: UTILITY_COLORS[utility] }]}
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
          />
          <Text style={styles.text}>
            {t('photoEditor.legendEntry', {
              utility: t(`utilityType.${utility}`),
              count,
              number: format.number(count),
            })}
          </Text>
        </View>
      ))}
    </View>
  );
}

/** A light text button on the dark editor; at least 44 pt high, for fingers and screen readers. */
function EditorButton({
  label,
  onPress,
}: {
  readonly label: string;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      hitSlop={8}
      style={styles.button}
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
  title: { color: LIGHT, fontSize: 18, fontWeight: 'bold' },
  stage: { flex: 1 },
  message: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24 },
  messageTitle: { color: LIGHT, fontSize: 20, fontWeight: 'bold', textAlign: 'center' },
  text: { color: LIGHT },
  details: { flexGrow: 0, maxHeight: '35%' },
  detailsContent: { gap: 8, paddingHorizontal: 16, paddingVertical: 8 },
  legend: { gap: 4 },
  legendTitle: { color: LIGHT, fontWeight: 'bold' },
  legendEntry: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  // A light border, so a dark colour still shows on the black background.
  swatch: { width: 24, height: 6, borderRadius: 3, borderWidth: 1, borderColor: LIGHT },
  button: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 8 },
  buttonText: { color: LIGHT, fontSize: 16 },
});
