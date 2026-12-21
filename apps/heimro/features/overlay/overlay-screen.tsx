/**
 * The before/after overlay of a Wall (spec F7, #252), opened from the wall detail with at least
 * two Photos: the user chooses the base photo (usually the finished wall) and the overlay photo
 * (usually the shell) among the Photos of this Wall, in the order of the wall detail. It starts
 * with `defaultPair`. The Photo chosen in one role is shown but not choosable in the other, so
 * base and overlay are never the same Photo; "Fotos tauschen" swaps the roles. For the chosen
 * pair the screen loads the stored alignment (`getByPair`, ADR-0043) and says whether there is
 * one, none, or one it cannot read (never used, ADR-0043 §6); a failed read is explained with
 * "Erneut versuchen" where it can help. Back on the screen, the frame reads the Wall and its
 * Photos again; a chosen Photo that is gone is replaced (`resolvePair`). Nothing is written here.
 * Opacity, swipe comparison, control points and the transfer of markings come with later issues.
 */
import type { Photo, Wall } from '@nordbrise/home-core';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { format } from '../../i18n/format';
import type { Repositories } from '../../services/data-access/guarded-repositories';
import { repositoryErrorKeys } from '../../services/data-access/repository-error-message';
import type { ResolveStoredFileUri } from '../../services/files/stored-file-uri';
import type { RouteParam } from '../objects/route-entity';
import { RouteEntityScreen } from '../objects/route-entity-screen';
import { ActionButton } from '../ui/action-button';
import { canRetryPhotoRead, findWallWithPhotos, type WallPhotosRead } from '../walls/wall-detail';
import { PhotoPreview, PhotoReadFailure } from '../walls/wall-detail-screen';
import {
  choosePhoto,
  readAlignment,
  resolvePair,
  swapPair,
  type AlignmentRead,
  type OverlayPair,
  type OverlayRole,
} from './overlay-selection';

/** Android's minimum touch target, as in `ActionButton`. */
const MIN_TOUCH_TARGET = 48;

/** What the overlay reads of the alignments. */
type AlignmentReader = Pick<Repositories['photoAlignment'], 'getByPair'>;

/** Props of `OverlayScreen`. */
export interface OverlayScreenProps {
  /** The route's `wallId`, as `useLocalSearchParams` hands it over. */
  readonly wallId: RouteParam;
  /** Where a stored photo file lies on the device (`storedFileUri` over the document directory). */
  readonly resolveUri: ResolveStoredFileUri;
}

/** The overlay of the Wall `wallId`, or why it cannot be shown. */
export function OverlayScreen({ wallId, resolveUri }: OverlayScreenProps) {
  return (
    <RouteEntityScreen
      param={wallId}
      find={findWallWithPhotos}
      notFound={{ title: 'routeEntity.wall.notFoundTitle', message: 'routeEntity.wall.notFound' }}
    >
      {(found, access, reload) => (
        <OverlaySelection
          wall={found.wall}
          photos={found.photos}
          alignments={access.repositories.photoAlignment}
          resolveUri={resolveUri}
          reload={reload}
        />
      )}
    </RouteEntityScreen>
  );
}

function OverlaySelection({
  wall,
  photos,
  alignments,
  resolveUri,
  reload,
}: {
  readonly wall: Wall;
  readonly photos: WallPhotosRead;
  readonly alignments: AlignmentReader;
  readonly resolveUri: ResolveStoredFileUri;
  readonly reload: () => void;
}) {
  const { t } = useTranslation();
  // What the user chose; null until the first choice, then `resolvePair` starts with the default.
  const [chosen, setChosen] = useState<OverlayPair | null>(null);
  const pair = photos.kind === 'read' ? resolvePair(photos.photos, chosen) : null;
  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.content}>
      <Text accessibilityRole="header" style={styles.name}>
        {wall.name}
      </Text>
      {photos.kind === 'failed' ? (
        <PhotoReadFailure error={photos.error} onRetry={reload} />
      ) : pair === null ? (
        <View style={styles.section}>
          <Text accessibilityRole="header" style={styles.sectionTitle}>
            {t('overlay.tooFewPhotosTitle')}
          </Text>
          <Text>{t('overlay.tooFewPhotos')}</Text>
        </View>
      ) : (
        <PairChooser
          photos={photos.photos}
          pair={pair}
          onChange={setChosen}
          alignments={alignments}
          resolveUri={resolveUri}
        />
      )}
    </ScrollView>
  );
}

/** The two photo lists, the swap and the state of the pair's alignment. */
function PairChooser({
  photos,
  pair,
  onChange,
  alignments,
  resolveUri,
}: {
  readonly photos: readonly Photo[];
  readonly pair: OverlayPair;
  readonly onChange: (pair: OverlayPair) => void;
  readonly alignments: AlignmentReader;
  readonly resolveUri: ResolveStoredFileUri;
}) {
  const { t } = useTranslation();
  const choose = (role: OverlayRole, id: string) => onChange(choosePhoto(pair, role, id));
  return (
    <View style={styles.content}>
      <Text style={styles.secondary}>{t('overlay.intro')}</Text>
      <PhotoChoice
        role="base"
        photos={photos}
        pair={pair}
        onChoose={choose}
        resolveUri={resolveUri}
      />
      <ActionButton label={t('overlay.swap')} onPress={() => onChange(swapPair(pair))} />
      <PhotoChoice
        role="overlay"
        photos={photos}
        pair={pair}
        onChoose={choose}
        resolveUri={resolveUri}
      />
      <AlignmentState alignments={alignments} baseId={pair.baseId} overlayId={pair.overlayId} />
    </View>
  );
}

/** One role's list: every Photo as a radio button; the other role's Photo is disabled. */
function PhotoChoice({
  role,
  photos,
  pair,
  onChoose,
  resolveUri,
}: {
  readonly role: OverlayRole;
  readonly photos: readonly Photo[];
  readonly pair: OverlayPair;
  readonly onChoose: (role: OverlayRole, id: string) => void;
  readonly resolveUri: ResolveStoredFileUri;
}) {
  const { t } = useTranslation();
  const selectedId = role === 'base' ? pair.baseId : pair.overlayId;
  const takenId = role === 'base' ? pair.overlayId : pair.baseId;
  const takenText = role === 'base' ? t('overlay.usedAsOverlay') : t('overlay.usedAsBase');
  return (
    <View style={styles.section} accessibilityRole="radiogroup">
      <Text accessibilityRole="header" style={styles.sectionTitle}>
        {role === 'base' ? t('overlay.baseTitle') : t('overlay.overlayTitle')}
      </Text>
      {photos.map((photo) => {
        const selected = photo.id === selectedId;
        const taken = photo.id === takenId;
        const date = format.date(photo.takenAt);
        const label = t('overlay.optionLabel', { date, stage: t(`photoStage.${photo.stage}`) });
        return (
          <Pressable
            key={photo.id}
            accessibilityRole="radio"
            accessibilityLabel={
              taken ? t('overlay.optionTakenLabel', { option: label, reason: takenText }) : label
            }
            accessibilityState={{ checked: selected, disabled: taken }}
            disabled={taken}
            onPress={() => onChoose(role, photo.id)}
            style={[
              styles.option,
              selected ? styles.optionSelected : null,
              taken ? styles.optionTaken : null,
            ]}
          >
            <PhotoPreview photo={photo} resolveUri={resolveUri} />
            <View style={styles.optionText}>
              <Text style={styles.optionTitle}>{label}</Text>
              {taken ? <Text style={styles.secondary}>{takenText}</Text> : null}
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}

/** Whether the pair has a stored alignment; read again for every pair and on a retry. */
function AlignmentState({
  alignments,
  baseId,
  overlayId,
}: {
  readonly alignments: AlignmentReader;
  readonly baseId: string;
  readonly overlayId: string;
}) {
  const { t } = useTranslation();
  // A retry bumps `attempt`; being a dependency, it makes the memo read again.
  const [attempt, setAttempt] = useState(0);
  const read = useMemo<AlignmentRead>(
    () => readAlignment(alignments, { baseId, overlayId }),
    // `attempt` is not read inside on purpose: it is only the retry trigger.
    [alignments, baseId, overlayId, attempt],
  );
  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={styles.sectionTitle}>
        {t('overlay.alignmentTitle')}
      </Text>
      {read.kind === 'failed' ? (
        <AlignmentReadFailure
          error={read.error}
          onRetry={() => setAttempt((previous) => previous + 1)}
        />
      ) : (
        <Text>
          {read.kind === 'stored'
            ? t('overlay.alignmentStored')
            : read.kind === 'none'
              ? t('overlay.alignmentNone')
              : t('overlay.alignmentInvalid')}
        </Text>
      )}
    </View>
  );
}

/** What went wrong reading the alignment, what now, and "Erneut versuchen" where it can help. */
function AlignmentReadFailure({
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
      <Text style={styles.failureTitle}>{t(title)}</Text>
      <Text>{t(message)}</Text>
      {/* A read changes nothing, so the same rule as for the Photos decides on the retry. */}
      {canRetryPhotoRead(error) ? (
        <ActionButton label={t('overlay.retry')} onPress={onRetry} />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  // The frame of `RouteEntityScreen` centres its content; the overlay takes the full width.
  scroll: { alignSelf: 'stretch', flex: 1 },
  content: { gap: 24 },
  section: { gap: 8 },
  name: { fontSize: 24, fontWeight: 'bold' },
  sectionTitle: { fontSize: 18, fontWeight: '600' },
  // 7.4:1 on white, as the secondary texts of the wall detail.
  secondary: { color: '#555555' },
  failure: { gap: 8 },
  failureTitle: { fontSize: 16, fontWeight: '600' },
  option: {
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
  // The chosen Photo: a thick dark blue frame, as the buttons' blue (about 6.7:1 on white).
  optionSelected: { borderWidth: 3, borderColor: '#0B5CAD', backgroundColor: '#DDE3EE' },
  optionTaken: { opacity: 0.6 },
  optionText: { flex: 1, gap: 2 },
  optionTitle: { fontSize: 16, color: '#1A1A1A' },
});
