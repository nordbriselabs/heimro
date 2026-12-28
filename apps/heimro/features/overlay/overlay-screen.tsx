/**
 * The before/after overlay of a Wall (spec F7, #252), opened from the wall detail with at least
 * two Photos: the user chooses the base photo (usually the finished wall) and the overlay photo
 * (usually the shell) among the Photos of this Wall, in the order of the wall detail. It starts
 * with `defaultPair`. The Photo chosen in one role is shown but not choosable in the other, so
 * base and overlay are never the same Photo; "Fotos tauschen" swaps the roles. For the chosen
 * pair the screen loads the stored alignment (`getByPair`, ADR-0043) and says whether there is
 * one, none, or one it cannot read (never used, ADR-0043 §6); a failed read is explained with
 * "Erneut versuchen" where it can help. The pair is compared above the lists
 * (`OverlayComparison`, #253), aligned if a usable alignment is stored. Back on the screen, the
 * frame reads the Wall and its Photos again, and with them the alignment; a chosen Photo that is
 * gone is replaced (`resolvePair`). "Fotos ausrichten", or "Neu ausrichten" for a stored or broken
 * alignment, opens `AlignScreen` for the pair (#254), and "Von Hand feinjustieren" for a stored one
 * `FineTuneScreen` (#255); an alignment saved there shows on return. A stored alignment beyond a
 * threshold of ADR-0043 §5 gets a calm warning that blocks nothing (#256). With a usable stored
 * alignment, "Markierungen übertragen" copies the markings of the overlay photo to the base photo
 * after a confirmation (`TransferSection`, #257). Above the comparison, a tip on taking shell photos
 * shows until the user closes it (`PhotoTip`, #258). Nothing else is written here.
 */
import {
  alignmentWarnings,
  type AlignmentWarning,
  type Photo,
  type Wall,
} from '@nordbrise/home-core';
import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';

import { format } from '../../i18n/format';
import type { ReadyDataAccess } from '../../services/data-access/data-access';
import { repositoryErrorKeys } from '../../services/data-access/repository-error-message';
import type { ResolveStoredFileUri } from '../../services/files/stored-file-uri';
import { useOpenOnce } from '../navigation/use-open-once';
import type { RouteParam } from '../objects/route-entity';
import { RouteEntityScreen } from '../objects/route-entity-screen';
import { ActionButton } from '../ui/action-button';
import { canRetryPhotoRead, findWallWithPhotos, type WallPhotosRead } from '../walls/wall-detail';
import { PhotoPreview, PhotoReadFailure } from '../walls/wall-detail-screen';
import { AlignmentNotice } from './alignment-notice';
import { OverlayComparison } from './overlay-comparison';
import { haveValidSizes, shownAlignment, type ShownAlignment } from './overlay-placement';
import {
  alignHref,
  choosePhoto,
  fineTuneHref,
  readAlignment,
  resolvePair,
  swapPair,
  type AlignmentRead,
  type OverlayPair,
  type OverlayRole,
} from './overlay-selection';
import { PhotoTip, usePhotoTip, type PhotoTipState } from './photo-tip';
import { TransferSection } from './transfer-section';

/** Android's minimum touch target, as in `ActionButton`. */
const MIN_TOUCH_TARGET = 48;

/** Props of `OverlayScreen`. */
export interface OverlayScreenProps {
  /** The route's `wallId`, as `useLocalSearchParams` hands it over. */
  readonly wallId: RouteParam;
  /** Where a stored photo file lies on the device (`storedFileUri` over the document directory). */
  readonly resolveUri: ResolveStoredFileUri;
}

/** The overlay of the Wall `wallId`, or why it cannot be shown. */
export function OverlayScreen({ wallId, resolveUri }: OverlayScreenProps) {
  // Here, not below the frame, so a read that fails on return cannot bring a closed tip back.
  const tip = usePhotoTip();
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
          access={access}
          resolveUri={resolveUri}
          reload={reload}
          tip={tip}
        />
      )}
    </RouteEntityScreen>
  );
}

function OverlaySelection({
  wall,
  photos,
  access,
  resolveUri,
  reload,
  tip,
}: {
  readonly wall: Wall;
  readonly photos: WallPhotosRead;
  readonly access: ReadyDataAccess;
  readonly resolveUri: ResolveStoredFileUri;
  readonly reload: () => void;
  readonly tip: PhotoTipState;
}) {
  const { t } = useTranslation();
  // What the user chose; null until the first choice, then `resolvePair` starts with the default.
  const [chosen, setChosen] = useState<OverlayPair | null>(null);
  const pair = photos.kind === 'read' ? resolvePair(photos.photos, chosen) : null;
  // One lock for both buttons: they change the same alignment, so the lower of two screens would
  // hold the old one.
  const changeAlignment = useOpenOnce(
    (href: ReturnType<typeof alignHref> | ReturnType<typeof fineTuneHref>) => router.push(href),
  );
  return (
    <GestureHandlerRootView style={styles.scroll}>
      <ScrollView contentContainerStyle={styles.content}>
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
          <>
            <PhotoTip tip={tip} />
            <PairComparison
              photos={photos.photos}
              pair={pair}
              access={access}
              reload={reload}
              resolveUri={resolveUri}
              onAlign={() => changeAlignment(alignHref(wall.id, pair))}
              onFineTune={() => changeAlignment(fineTuneHref(wall.id, pair))}
            />
            <PairChooser
              photos={photos.photos}
              pair={pair}
              onChange={setChosen}
              resolveUri={resolveUri}
            />
          </>
        )}
      </ScrollView>
    </GestureHandlerRootView>
  );
}

/**
 * The comparison of the pair and the state of its alignment. The alignment is read again for every
 * pair, on a retry, and whenever the frame has read the Photos again (`photos` is a new list then),
 * so one saved on another screen shows on return.
 */
function PairComparison({
  photos,
  pair: { baseId, overlayId },
  access,
  reload,
  resolveUri,
  onAlign,
  onFineTune,
}: {
  readonly photos: readonly Photo[];
  readonly pair: OverlayPair;
  readonly access: ReadyDataAccess;
  /** Reads the wall and its photos again. */
  readonly reload: () => void;
  readonly resolveUri: ResolveStoredFileUri;
  readonly onAlign: () => void;
  readonly onFineTune: () => void;
}) {
  const alignments = access.repositories.photoAlignment;
  // A retry bumps `attempt`; being a dependency, it makes the memo read again.
  const [attempt, setAttempt] = useState(0);
  const read = useMemo<AlignmentRead>(
    () => readAlignment(alignments, { baseId, overlayId }),
    // `photos` and `attempt` are not read inside on purpose: they only trigger another read.
    [alignments, baseId, overlayId, photos, attempt],
  );
  const base = photos.find((photo) => photo.id === baseId);
  const overlay = photos.find((photo) => photo.id === overlayId);
  // `resolvePair` only names Photos of the list; this is for the type.
  if (base === undefined || overlay === undefined) return null;
  const alignment = shownAlignment(read, base, overlay);
  // Computed on every read, never stored. An alignment without a usable size is no `stored` one.
  const warnings: ReturnType<typeof alignmentWarnings> =
    alignment.kind === 'stored'
      ? alignmentWarnings(alignment.alignment, base, overlay)
      : { ok: true, value: [] };
  return (
    <>
      <OverlayComparison
        base={base}
        overlay={overlay}
        transform={alignment.kind === 'stored' ? alignment.alignment.transform : null}
        resolveUri={resolveUri}
      />
      <AlignmentState
        alignment={alignment}
        warnings={warnings.ok ? warnings.value : []}
        alignable={haveValidSizes(base, overlay)}
        onAlign={onAlign}
        onFineTune={onFineTune}
        onRetry={() => setAttempt((previous) => previous + 1)}
      />
      <TransferSection
        access={access}
        alignment={alignment.kind === 'stored' ? alignment.alignment : null}
        onReload={reload}
      />
    </>
  );
}

/** The two photo lists and the swap. */
function PairChooser({
  photos,
  pair,
  onChange,
  resolveUri,
}: {
  readonly photos: readonly Photo[];
  readonly pair: OverlayPair;
  readonly onChange: (pair: OverlayPair) => void;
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

/** The text for every state of the alignment but a failed read. */
const ALIGNMENT_TEXTS = {
  stored: 'overlay.alignmentStored',
  none: 'overlay.alignmentNone',
  invalid: 'overlay.alignmentInvalid',
  'invalid-photo-size': 'overlay.alignmentInvalidPhotoSize',
} as const;

/**
 * Whether the pair has a stored alignment and whether the comparison uses it, with the buttons that
 * adjust and set it. No button where a photo's size makes every alignment impossible (ADR-0043 §1),
 * nor after a failed read, whose own step comes first.
 */
function AlignmentState({
  alignment,
  warnings,
  alignable,
  onAlign,
  onFineTune,
  onRetry,
}: {
  readonly alignment: ShownAlignment;
  /** What lies beyond its threshold (ADR-0043 §5); informs only, every button stays. */
  readonly warnings: readonly AlignmentWarning[];
  /** Whether both photos have a valid size. */
  readonly alignable: boolean;
  readonly onAlign: () => void;
  readonly onFineTune: () => void;
  readonly onRetry: () => void;
}) {
  const { t } = useTranslation();
  const impossible = !alignable && alignment.kind !== 'invalid-photo-size';
  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={styles.sectionTitle}>
        {t('overlay.alignmentTitle')}
      </Text>
      {alignment.kind === 'failed' ? (
        <AlignmentReadFailure error={alignment.error} onRetry={onRetry} />
      ) : (
        <>
          <Text>
            {t(impossible ? 'overlay.alignmentImpossible' : ALIGNMENT_TEXTS[alignment.kind])}
          </Text>
          <AlignmentNotice warnings={warnings} advice={t('overlay.warning.advice')} />
          {alignment.kind === 'stored' ? (
            <ActionButton label={t('overlay.fineTune.open')} onPress={onFineTune} />
          ) : null}
          {alignable ? (
            <ActionButton
              label={t(alignment.kind === 'none' ? 'overlay.alignStart' : 'overlay.alignAgain')}
              onPress={onAlign}
            />
          ) : null}
        </>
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
