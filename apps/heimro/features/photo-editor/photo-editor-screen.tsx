/**
 * The photo editor (#219, spec F4), opened from the full view of a wall photo and from the wall
 * detail with the photo's ID. It shows the photo with zoom and pan (`PhotoEditorCanvas`) and draws
 * every stored marking in the colour of its utility on top; a legend below names each utility
 * shown, so the colour is never the only difference. Below the photo the user picks a utility and
 * a shape and draws a line or polyline by tapping (#220, `drawing-tools.tsx`,
 * `use-stroke-drawing.ts`), or sets a point named Steckdose, Anschluss or Ventil with one tap
 * (#221); each finished stroke or point is saved at once in its own transaction. In the mode
 * "Auswählen" (#222) a tap selects the nearest marking, dragging it moves it (saved when the finger
 * lifts, `use-marking-selection.ts`), and "Markierung löschen" moves it with its measurements to
 * the trash after a confirmation. In the mode "Referenzmaß" (#223) two taps mark a known length
 * and the user types it in cm (`use-calibration.ts`); saving replaces the photo's reference measure
 * in one transaction. With a reference measure, a selected line or polyline shows its estimated
 * length as "ca. X cm"; without one, or with a broken one, no length is shown. The mode switches
 * only between strokes and moves, never while one of them or a reference measure waits for its
 * save. One switch per utility (#225, `layer-toggles.tsx`) hides its markings: a hidden marking is
 * neither drawn nor selectable, and a selected one is no longer selected; while a move or a
 * distance waits for its save, the switches wait too. The choice is editor state only, never
 * stored, and every layer is shown again when the editor opens; a stroke saved in a hidden utility
 * shows that layer again, so a new marking never vanishes from under the finger.
 *
 * For the selected marking the user types in its distances to the floor, the ceiling or a wall
 * edge in centimetres (#224, `use-marking-distances.ts`); each is saved in its own transaction,
 * and the stored ones are written next to their marking on the photo and listed below it, those of
 * a transferred marking with "ca." (#257).
 *
 * Before the first drawing on this device the mode "Zeichnen" shows a notice to confirm instead of
 * its tools, and no tap sets a point (#286, `first-drawing-notice.tsx`); viewing, "Auswählen" and
 * "Referenzmaß" work without it.
 *
 * Reading changes no data and never touches the photo file. A photo whose file is missing or
 * unreadable gets a message with a retry, like the full view; markings whose stored points break
 * their format (ADR-0041 §6) are not drawn and are counted in a note. An unknown ID gets the "not
 * found" message of `RouteEntityScreen` with the way back to Home, and a failed read its message.
 */
import type {
  Annotation,
  Calibration,
  EntityId,
  Measurement,
  NormalizedPoint,
  Photo,
} from '@nordbrise/home-core';
import { router } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaView } from 'react-native-safe-area-context';

import { format } from '../../i18n/format';
import type { ReadyDataAccess } from '../../services/data-access/data-access';
import type { Repositories } from '../../services/data-access/guarded-repositories';
import type { ResolveStoredFileUri } from '../../services/files/stored-file-uri';
import type { FindEntity, RouteParam } from '../objects/route-entity';
import { RouteEntityScreen } from '../objects/route-entity-screen';
import { CalibrationTools } from './calibration-tools';
import { latestByReference } from './distance-input';
import { distanceNumber } from './distance-tools';
import { DrawingTools, KindOption } from './drawing-tools';
import {
  FirstDrawingNotice,
  useFirstDrawingNotice,
  type FirstDrawingNoticeState,
} from './first-drawing-notice';
import { LayerToggles } from './layer-toggles';
import {
  ALL_LAYERS_SHOWN,
  visibleMarkings,
  withLayer,
  type HiddenLayers,
} from './layer-visibility';
import { PhotoEditorCanvas } from './photo-editor-canvas';
import { markingLengthCm } from './reference-length';
import { isInvalidStoredValue } from './save-calibration';
import { withMovedPoints } from './save-move';
import { SelectionTools } from './selection-tools';
import { useCalibration } from './use-calibration';
import { useMarkingDistances } from './use-marking-distances';
import { useMarkingSelection } from './use-marking-selection';
import { useStrokeDrawing } from './use-stroke-drawing';
import { countByUtility, UTILITY_COLORS, type UtilityType } from './utility-colors';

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
  /**
   * The photo's reference measure (#223), `'invalid'` if its stored points break their format
   * (ADR-0041 §6: no lengths, the user can set it again), or null for none.
   */
  readonly calibration: Calibration | 'invalid' | null;
  /**
   * The shown distances of each valid marking that has any (#224), one per reference
   * (`latestByReference`), by the marking's ID.
   */
  readonly distances: ReadonlyMap<EntityId, readonly Measurement[]>;
}

/**
 * Reads the Photo `id`, its markings with their distances and its reference measure. Null for a
 * Photo that is missing or in the trash, and for a label photo, which gets no markings (ADR-0062
 * §4). Module level, so the lookup runs once per ID.
 */
export const findPhotoMarkings: FindEntity<PhotoMarkings> = (repositories, id) => {
  const photo = repositories.photo.findById(id);
  if (photo === null || photo.stage === 'label') return null;
  const markings: Annotation[] = [];
  let invalidCount = 0;
  for (const entry of repositories.annotation.listByPhoto(photo.id)) {
    if (entry.status === 'valid') markings.push(entry.annotation);
    else invalidCount += 1;
  }
  const distances = new Map<EntityId, readonly Measurement[]>();
  for (const marking of markings) {
    const shown = latestByReference(repositories.measurement.listByAnnotation(marking.id));
    if (shown.length > 0) distances.set(marking.id, shown);
  }
  const calibration = readCalibration(repositories, photo.id);
  return { photo, markings, invalidCount, calibration, distances };
};

/** No distances: the shown list of a marking without any. */
const NO_DISTANCES: readonly Measurement[] = [];

/** The reference measure of the Photo `photoId`; a broken one is `'invalid'`, not an error. */
function readCalibration(
  repositories: Pick<Repositories, 'calibration'>,
  photoId: EntityId,
): Calibration | 'invalid' | null {
  try {
    return repositories.calibration.getByPhoto(photoId);
  } catch (error: unknown) {
    if (isInvalidStoredValue(error)) return 'invalid';
    throw error;
  }
}

/** Props of `PhotoEditorScreen`. */
export interface PhotoEditorScreenProps {
  /** The `photoId` parameter of the route. */
  readonly photoId: RouteParam;
  /** The `file://` URI of a stored file path, or null if it has none (`storedFileUri`). */
  readonly resolveUri: ResolveStoredFileUri;
}

/** The photo editor for the photo the route names, or an error with the way back to Home. */
export function PhotoEditorScreen({ photoId, resolveUri }: PhotoEditorScreenProps) {
  const notice = useFirstDrawingNotice();
  return (
    <RouteEntityScreen
      param={photoId}
      find={findPhotoMarkings}
      notFound={{ title: 'routeEntity.photo.notFoundTitle', message: 'routeEntity.photo.notFound' }}
      fill
    >
      {(found, access, reload) => (
        <PhotoEditor
          found={found}
          access={access}
          reload={reload}
          resolveUri={resolveUri}
          notice={notice}
        />
      )}
    </RouteEntityScreen>
  );
}

/**
 * `stored` with the markings saved in the editor since it was read: one of `saved` that `stored`
 * holds replaces it in its place (a move, #222), the others follow at the end in the order they
 * were saved (a new stroke, #220). A later save of the same ID wins. So what was saved stays shown
 * until a new read of the photo holds it too.
 */
export function withSavedMarkings(
  stored: readonly Annotation[],
  saved: readonly Annotation[],
): readonly Annotation[] {
  if (saved.length === 0) return stored;
  const latest = new Map(saved.map((marking) => [marking.id, marking]));
  const shown = stored.map((marking) => latest.get(marking.id) ?? marking);
  const ids = new Set(stored.map((marking) => marking.id));
  for (const marking of latest.values()) {
    if (!ids.has(marking.id)) shown.push(marking);
  }
  return shown;
}

/**
 * The text written next to each marking with distances (#224): the text of each shown distance
 * (`describe`), in the order of `latestByReference`, separated by two spaces.
 */
export function distanceLabels(
  distances: ReadonlyMap<EntityId, readonly Measurement[]>,
  describe: (measurement: Measurement) => string,
): ReadonlyMap<EntityId, string> {
  const labels = new Map<EntityId, string>();
  for (const [id, shown] of distances) labels.set(id, shown.map(describe).join('  '));
  return labels;
}

/** What a tap on the photo does (#222). */
type EditorMode = 'draw' | 'select' | 'calibrate';

const EDITOR_MODES: readonly EditorMode[] = ['draw', 'select', 'calibrate'];

/** The reference measure saved in the editor over the read `read` (#223). */
interface CalibrationSince {
  readonly read: PhotoMarkings;
  readonly calibration: Calibration | null;
}

/** The markings saved in the editor over the read `read`. */
interface SavedSince {
  readonly read: PhotoMarkings;
  readonly saved: readonly Annotation[];
}

/** The editor over a found photo. */
function PhotoEditor({
  found,
  access,
  reload,
  resolveUri,
  notice,
}: {
  readonly found: PhotoMarkings;
  readonly access: ReadyDataAccess;
  readonly reload: () => void;
  readonly resolveUri: ResolveStoredFileUri;
  readonly notice: FirstDrawingNoticeState;
}) {
  const { t } = useTranslation();
  const { photo, invalidCount } = found;
  // Whether the file failed to load, and a retry counter that loads the image anew.
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // The markings saved here since the photo was read (#220, #222), in the order they were saved.
  // They belong to the read they were saved over: a new read holds them, so they are dropped.
  const [local, setLocal] = useState<SavedSince>({ read: found, saved: [] });
  const saved = local.read === found ? local.saved : [];
  const addSaved = (annotation: Annotation): void => {
    setLocal((previous) => ({
      read: found,
      saved: [...(previous.read === found ? previous.saved : []), annotation],
    }));
  };
  const [mode, setMode] = useState<EditorMode>('draw');
  // The hidden layers (#225): editor state only, never stored.
  const [hidden, setHidden] = useState<HiddenLayers>(ALL_LAYERS_SHOWN);
  const setLayer = (utility: UtilityType, visible: boolean): void => {
    setHidden((previous) => withLayer(previous, utility, visible));
  };
  const drawing = useStrokeDrawing({
    access,
    photoId: photo.id,
    onSaved: (annotation) => {
      addSaved(annotation);
      setLayer(annotation.utilityType, true);
    },
    onReload: reload,
  });
  const selection = useMarkingSelection({ access, onMoved: addSaved, onReload: reload });
  // The reference measure saved here since the photo was read (#223); a new read holds it.
  const [savedCalibration, setSavedCalibration] = useState<CalibrationSince>({
    read: found,
    calibration: null,
  });
  const calibrationSaved = savedCalibration.read === found ? savedCalibration.calibration : null;
  const calibration = calibrationSaved ?? found.calibration;
  // A broken reference measure estimates nothing and is not drawn (ADR-0041 §6).
  const usableCalibration = calibration === 'invalid' ? null : calibration;
  const calibrating = useCalibration({
    access,
    photoId: photo.id,
    onSaved: (stored) => setSavedCalibration({ read: found, calibration: stored }),
    onReload: reload,
  });
  const markings = withMovedPoints(withSavedMarkings(found.markings, saved), selection.pendingMove);
  // Only the shown layers reach the canvas, so a hidden marking is neither drawn nor hit (#225).
  const shown = visibleMarkings(markings, hidden);
  // A selected marking that a new read no longer holds (deleted, or gone) or whose layer is hidden
  // is no longer selected.
  const selected = shown.find((marking) => marking.id === selection.selectedId) ?? null;
  const selectedLength =
    selected === null ? null : markingLengthCm(selected, photo, usableCalibration);
  const selecting = mode === 'select';
  const storedDistances =
    selected === null ? NO_DISTANCES : (found.distances.get(selected.id) ?? NO_DISTANCES);
  const distances = useMarkingDistances({
    access,
    annotationId: selecting ? (selected?.id ?? null) : null,
    stored: storedDistances,
    onReload: reload,
  });
  // A waiting distance keeps its marking selected, as a waiting move does.
  const selectionFree = selection.free && distances.free;
  // A layer switches only while no move or distance waits for its save, so nothing waiting hides.
  // Hiding the selected marking's layer ends the selection, so showing it again does not select it
  // anew.
  const toggleLayer = (utility: UtilityType, visible: boolean): void => {
    if (!selectionFree) return;
    if (!visible && selected?.utilityType === utility) selection.select(null);
    setLayer(utility, visible);
  };
  const labels = distanceLabels(found.distances, (measurement) =>
    t(`photoEditor.distance.onPhoto.${measurement.reference}`, {
      number: distanceNumber(measurement, t),
    }),
  );
  const calibrateMode = mode === 'calibrate';
  // A mode is left only while nothing in it waits: no stroke being drawn or saved, no move, and
  // no reference measure or distance waiting for its save.
  const canLeave = (from: EditorMode): boolean => {
    switch (from) {
      case 'draw':
        return drawing.points.length === 0 && !drawing.waiting;
      case 'select':
        return selectionFree;
      case 'calibrate':
        return !calibrating.waiting;
    }
  };
  const canSwitchTo = (next: EditorMode): boolean => next === mode || canLeave(mode);
  const switchMode = (next: EditorMode): void => {
    if (next === mode || !canSwitchTo(next)) return;
    if (mode === 'select') selection.select(null);
    setMode(next);
  };
  // The reference measure is drawn only in its mode: the points being set, else the stored one.
  let reference: readonly NormalizedPoint[] | null = null;
  if (calibrateMode && calibrating.points.length > 0) reference = calibrating.points;
  else if (calibrateMode && usableCalibration !== null) {
    reference = [usableCalibration.pointA, usableCalibration.pointB];
  }
  // What a tap on the photo sets: a point of the reference measure, or of a stroke (none before
  // the notice is confirmed, #286).
  let onTapPoint: ((point: NormalizedPoint) => void) | undefined;
  if (calibrateMode) onTapPoint = calibrating.tapping ? calibrating.tapPoint : undefined;
  else if (!selecting && !notice.visible && drawing.drawing) onTapPoint = drawing.tapPoint;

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
              markings={shown}
              accessibilityLabel={t('photoEditor.imageLabel', { date, stage })}
              accessibilityHint={t('photoEditor.imageHint')}
              onError={() => setFailed(true)}
              draft={calibrateMode ? null : drawing.draft}
              reference={reference}
              onTapPoint={onTapPoint}
              selectedId={selected?.id ?? null}
              onSelect={selecting && selectionFree ? selection.select : undefined}
              onMove={selecting && selectionFree ? selection.move : undefined}
              labels={labels}
            />
          )}
        </View>
        <ScrollView style={styles.details} contentContainerStyle={styles.detailsContent}>
          <Text style={styles.label}>{t('photoEditor.modeLabel')}</Text>
          <View accessibilityRole="radiogroup" style={styles.modes}>
            {EDITOR_MODES.map((option) => (
              <KindOption
                key={option}
                label={t(`photoEditor.mode.${option}`)}
                selected={mode === option}
                disabled={mode !== option && !canSwitchTo(option)}
                onPress={() => switchMode(option)}
              />
            ))}
          </View>
          {mode === 'select' ? (
            <SelectionTools
              selection={selection}
              selected={selected}
              lengthCm={selectedLength}
              distances={distances}
              stored={storedDistances}
            />
          ) : null}
          {mode === 'draw' && notice.visible ? (
            <FirstDrawingNotice onConfirm={() => notice.confirm(access)} />
          ) : null}
          {mode === 'draw' && !notice.visible ? <DrawingTools drawing={drawing} /> : null}
          {mode === 'calibrate' ? (
            <CalibrationTools editing={calibrating} stored={calibration} />
          ) : null}
          <LayerToggles hidden={hidden} disabled={!selectionFree} onChange={toggleLayer} />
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
  label: { color: LIGHT, fontWeight: '600' },
  modes: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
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
