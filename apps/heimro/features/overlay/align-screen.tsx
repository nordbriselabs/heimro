/**
 * "Fotos ausrichten" (spec F7, #254), opened from the overlay for its chosen pair: the user marks
 * the same two spots on both photos, one photo shown at a time with the zoom and pan of the photo
 * editor (`PhotoEditorCanvas`), and saves. home-core computes the transform from the points and
 * stores it (ADR-0043); the screen then goes back to the overlay, which reads the alignment again.
 * A stored alignment's points are the start, so aligning again only corrects them. The state lives
 * in `useAlignmentPoints`; this shows it.
 *
 * Nothing is written before "Ausrichtung speichern", and the photo files are only read. Photos that
 * are gone, belong to another wall or have no valid size are explained, with the way back.
 */
import type { Photo } from '@nordbrise/home-core';
import { router } from 'expo-router';
import { useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaView } from 'react-native-safe-area-context';

import { format } from '../../i18n/format';
import type { ReadyDataAccess } from '../../services/data-access/data-access';
import { repositoryErrorKeys } from '../../services/data-access/repository-error-message';
import type { ResolveStoredFileUri } from '../../services/files/stored-file-uri';
import type { RouteParam } from '../objects/route-entity';
import { RouteEntityScreen } from '../objects/route-entity-screen';
import { KindOption } from '../photo-editor/drawing-tools';
import { PhotoEditorCanvas } from '../photo-editor/photo-editor-canvas';
import { ActionButton } from '../ui/action-button';
import { failureAnnouncement, SaveFailure, useAnnouncement } from '../ui/save-failure';
import { canRetryPhotoRead, findWallWithPhotos, type WallPhotosRead } from '../walls/wall-detail';
import { PhotoReadFailure } from '../walls/wall-detail-screen';
import { haveValidSizes } from './overlay-placement';
import type { OverlayPair, OverlayRole } from './overlay-selection';
import { POINTS_PER_PHOTO, useAlignmentPoints, type AlignmentPoints } from './use-alignment-points';

const ROLES: readonly OverlayRole[] = ['base', 'overlay'];

/** Props of `AlignScreen`: the route's parameters, as `useLocalSearchParams` hands them over. */
export interface AlignScreenProps {
  readonly wallId: RouteParam;
  readonly baseId: RouteParam;
  readonly overlayId: RouteParam;
  /** Where a stored photo file lies on the device (`storedFileUri` over the document directory). */
  readonly resolveUri: ResolveStoredFileUri;
}

/** Aligning two photos of the Wall `wallId`, or why it is not possible. */
export function AlignScreen({ wallId, baseId, overlayId, resolveUri }: AlignScreenProps) {
  return (
    <RouteEntityScreen
      param={wallId}
      find={findWallWithPhotos}
      notFound={{ title: 'routeEntity.wall.notFoundTitle', message: 'routeEntity.wall.notFound' }}
      // As the forms: a failed read on return would replace the screen and lose the points.
      reloadOnReturn={false}
      fill
    >
      {({ photos }, access, reload) => (
        <PhotosToAlign
          photos={photos}
          baseId={baseId}
          overlayId={overlayId}
          access={access}
          reload={reload}
          resolveUri={resolveUri}
        />
      )}
    </RouteEntityScreen>
  );
}

/** The editor for the two photos if both are active photos of the wall with a valid size. */
function PhotosToAlign({
  photos,
  baseId,
  overlayId,
  access,
  reload,
  resolveUri,
}: Omit<AlignScreenProps, 'wallId'> & {
  readonly photos: WallPhotosRead;
  readonly access: ReadyDataAccess;
  readonly reload: () => void;
}) {
  const { t } = useTranslation();
  if (photos.kind === 'failed') {
    return (
      <Explanation>
        <PhotoReadFailure error={photos.error} onRetry={reload} />
      </Explanation>
    );
  }
  const base = photos.photos.find((photo) => photo.id === baseId);
  const overlay = photos.photos.find((photo) => photo.id === overlayId);
  if (base === undefined || overlay === undefined || base === overlay) {
    return (
      <Explanation title={t('overlay.align.notFoundTitle')}>
        <Text>{t('overlay.align.notFound')}</Text>
      </Explanation>
    );
  }
  if (!haveValidSizes(base, overlay)) {
    return (
      <Explanation title={t('overlay.align.impossibleTitle')}>
        <Text>{t('overlay.align.issue.invalid-photo-size')}</Text>
      </Explanation>
    );
  }
  return <AlignEditor photos={{ base, overlay }} access={access} resolveUri={resolveUri} />;
}

/** Goes back once: a second tap on "Schließen" would leave the overlay below as well. */
function useGoBackOnce(): () => void {
  const left = useRef(false);
  return () => {
    if (left.current) return;
    left.current = true;
    router.back();
  };
}

/** Why the photos cannot be aligned, with the way back to the overlay. */
function Explanation({
  title,
  children,
}: {
  readonly title?: string;
  readonly children: ReactNode;
}) {
  const { t } = useTranslation();
  const leave = useGoBackOnce();
  return (
    <SafeAreaView style={styles.explanation}>
      {title === undefined ? null : (
        <Text accessibilityRole="header" style={styles.explanationTitle}>
          {title}
        </Text>
      )}
      {children}
      <ActionButton label={t('overlay.align.close')} onPress={leave} />
    </SafeAreaView>
  );
}

function AlignEditor({
  photos,
  access,
  resolveUri,
}: {
  readonly photos: Readonly<Record<OverlayRole, Photo>>;
  readonly access: ReadyDataAccess;
  readonly resolveUri: ResolveStoredFileUri;
}) {
  const { t } = useTranslation();
  const pair: OverlayPair = { baseId: photos.base.id, overlayId: photos.overlay.id };
  const leave = useGoBackOnce();
  const editing = useAlignmentPoints({ access, pair, leave });
  const { role, points, lock } = editing;

  return (
    <GestureHandlerRootView style={styles.root}>
      <SafeAreaView style={styles.root} edges={['top', 'bottom', 'left', 'right']}>
        <View style={styles.bar}>
          <Text accessibilityRole="header" style={styles.title}>
            {t('overlay.align.title')}
          </Text>
          <ActionButton label={t('overlay.align.close')} onPress={lock.leaveOnce} />
        </View>
        <View style={styles.stage}>
          {/* Each photo starts with its own zoom and load state. */}
          <PhotoWithPoints
            key={role}
            photo={photos[role]}
            editing={editing}
            resolveUri={resolveUri}
          />
        </View>
        <ScrollView style={styles.details} contentContainerStyle={styles.detailsContent}>
          <View accessibilityRole="radiogroup" style={styles.row}>
            {ROLES.map((option) => (
              <KindOption
                key={option}
                label={t(`overlay.align.photo.${option}`, {
                  number: format.number(points[option].length),
                })}
                selected={role === option}
                disabled={false}
                onPress={() => editing.showPhoto(option)}
              />
            ))}
          </View>
          <AlignTools editing={editing} />
        </ScrollView>
      </SafeAreaView>
    </GestureHandlerRootView>
  );
}

/** The shown photo with its points, or why its file cannot be shown. */
function PhotoWithPoints({
  photo,
  editing,
  resolveUri,
}: {
  readonly photo: Photo;
  readonly editing: AlignmentPoints;
  readonly resolveUri: ResolveStoredFileUri;
}) {
  const { t } = useTranslation();
  const [failed, setFailed] = useState(false);
  const { role, points, editable } = editing;
  const uri = resolveUri(photo.filePath);
  if (uri === null || failed) {
    return (
      <View style={styles.message}>
        <Text accessibilityRole="header" style={styles.title}>
          {t(`overlay.fileUnreadableTitle.${role}`)}
        </Text>
        <Text style={styles.text}>{t('overlay.align.fileUnreadable')}</Text>
        {/* Without a valid path there is no file to load again. */}
        {uri === null ? null : (
          <ActionButton label={t('overlay.retry')} onPress={() => setFailed(false)} />
        )}
      </View>
    );
  }
  return (
    <PhotoEditorCanvas
      uri={uri}
      photo={photo}
      markings={NO_MARKINGS}
      accessibilityLabel={t('overlay.optionLabel', {
        date: format.date(photo.takenAt),
        stage: t(`photoStage.${photo.stage}`),
      })}
      accessibilityHint={t('overlay.align.imageHint')}
      onError={() => setFailed(true)}
      controlPoints={points[role]}
      onTapPoint={editable ? editing.addPoint : undefined}
      onMoveControlPoint={editable ? editing.movePoint : undefined}
    />
  );
}

/** The markings are not shown here; they would cover the spots to find. */
const NO_MARKINGS: readonly never[] = [];

/** What the next step is, what the last save led to, and the buttons. */
function AlignTools({ editing }: { readonly editing: AlignmentPoints }) {
  const { t } = useTranslation();
  const { role, points, lock, editable } = editing;
  const { outcome, failure } = lock;
  const issue = issueText(outcome, t);
  const notSaved = outcome?.kind === 'not-saved' ? t('overlay.align.notSaved') : null;
  useAnnouncement(outcome, issue ?? failureAnnouncement(failure, t) ?? notSaved);
  return (
    <>
      {editable ? (
        <Text accessibilityLiveRegion="polite" style={styles.text}>
          {t(`overlay.align.hint.${hintKey(points, role)}`)}
        </Text>
      ) : null}
      {editable ? <StoredNotice editing={editing} /> : null}
      {issue === null ? null : (
        <Text accessibilityLiveRegion="polite" style={styles.issue}>
          {issue}
        </Text>
      )}
      {failure === null ? null : (
        <SaveFailure
          keys={failure}
          onRetry={lock.recheckPending ? editing.reload : editing.save}
          onReload={editing.reload}
        />
      )}
      {notSaved === null ? null : (
        <Text accessibilityLiveRegion="polite" style={styles.text}>
          {notSaved}
        </Text>
      )}
      {editable ? (
        <View style={styles.row}>
          <ActionButton label={t('overlay.align.save')} onPress={editing.save} />
          {points[role].length === 0 ? null : (
            <ActionButton label={t('overlay.align.clear')} onPress={editing.clearPoints} />
          )}
        </View>
      ) : null}
    </>
  );
}

/** The text for every state of the stored alignment but none and a failed read. */
const STORED_TEXTS = {
  stored: 'overlay.align.replaces',
  kept: 'overlay.align.replacesKept',
  invalid: 'overlay.align.replacesInvalid',
} as const;

/**
 * That saving replaces a stored alignment, also one that could not be read, with "Erneut
 * versuchen" where reading again can help. A failed save has a button of that name, too, so while
 * it is shown this one is left out: nobody saves who only meant to read.
 */
function StoredNotice({ editing }: { readonly editing: AlignmentPoints }) {
  const { t } = useTranslation();
  const { stored, retryStored, lock } = editing;
  const canRetry = stored.kind === 'failed' && canRetryPhotoRead(stored.error);
  const text = storedText(stored, canRetry, t);
  useAnnouncement(stored, text);
  if (text === null) return null;
  return (
    <>
      <Text accessibilityLiveRegion="polite" style={styles.text}>
        {text}
      </Text>
      {canRetry && lock.failure === null ? (
        <ActionButton label={t('overlay.retry')} onPress={retryStored} />
      ) : null}
    </>
  );
}

function storedText(
  stored: AlignmentPoints['stored'],
  canRetry: boolean,
  t: ReturnType<typeof useTranslation>['t'],
): string | null {
  if (stored.kind === 'none') return null;
  if (stored.kind !== 'failed') return t(STORED_TEXTS[stored.kind]);
  // Where reading again cannot help (a restart is needed), saving cannot work either.
  if (!canRetry) return failureAnnouncement(repositoryErrorKeys(stored.error), t);
  return t('overlay.align.replacesUnread');
}

/** What to do next: the shown photo's next point, the other photo, or saving. */
function hintKey(
  points: AlignmentPoints['points'],
  role: OverlayRole,
): 'first' | 'second' | 'other' | 'done' {
  if (points[role].length === 0) return 'first';
  if (points[role].length < POINTS_PER_PHOTO) return 'second';
  return points[role === 'base' ? 'overlay' : 'base'].length < POINTS_PER_PHOTO ? 'other' : 'done';
}

/** Why the points or photos were refused, and what now; null for every other outcome. */
function issueText(
  outcome: AlignmentPoints['lock']['outcome'],
  t: ReturnType<typeof useTranslation>['t'],
): string | null {
  if (outcome?.kind === 'missing-points') return t(`overlay.align.issue.missing.${outcome.photo}`);
  if (outcome?.kind !== 'refused') return null;
  const { refusal } = outcome;
  return refusal.kind === 'points-too-close'
    ? t(`overlay.align.issue.tooClose.${refusal.photo}`)
    : t(`overlay.align.issue.${refusal.kind}`);
}

const LIGHT = '#ffffff';

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000000' },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 4,
  },
  title: { color: LIGHT, fontSize: 18, fontWeight: 'bold' },
  stage: { flex: 1 },
  message: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24 },
  text: { color: LIGHT },
  // A light yellow, readable on black; the text says what is wrong, not the colour.
  issue: { color: '#FDE68A' },
  details: { flexGrow: 0, maxHeight: '40%' },
  detailsContent: { gap: 8, paddingHorizontal: 16, paddingVertical: 8 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  explanation: { flex: 1, justifyContent: 'center', gap: 12, padding: 24 },
  explanationTitle: { fontSize: 20, fontWeight: 'bold' },
});
