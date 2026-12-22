/**
 * The frame of a screen that changes the alignment of two photos of a wall (#254, #255): it reads
 * the wall and its photos and hands over the two the route names. Photos that are gone, belong to
 * another wall or have no valid size are explained, with the way back to the overlay.
 */
import type { Photo } from '@nordbrise/home-core';
import { router } from 'expo-router';
import { useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import type { ReadyDataAccess } from '../../services/data-access/data-access';
import type { ResolveStoredFileUri } from '../../services/files/stored-file-uri';
import type { RouteParam } from '../objects/route-entity';
import { RouteEntityScreen } from '../objects/route-entity-screen';
import { ActionButton } from '../ui/action-button';
import { findWallWithPhotos, type WallPhotosRead } from '../walls/wall-detail';
import { PhotoReadFailure } from '../walls/wall-detail-screen';
import { haveValidSizes } from './overlay-placement';
import type { OverlayRole } from './overlay-selection';

/** The two photos of the pair, both active photos of the wall with a valid size. */
export type PhotosByRole = Readonly<Record<OverlayRole, Photo>>;

/** The route's parameters, as `useLocalSearchParams` hands them over, and the file resolver. */
export interface PairRouteProps {
  readonly wallId: RouteParam;
  readonly baseId: RouteParam;
  readonly overlayId: RouteParam;
  /** Where a stored photo file lies on the device (`storedFileUri` over the document directory). */
  readonly resolveUri: ResolveStoredFileUri;
}

/** Props of `PairScreen`. */
export interface PairScreenProps extends Omit<PairRouteProps, 'resolveUri'> {
  readonly children: (photos: PhotosByRole, access: ReadyDataAccess) => ReactNode;
}

/** The two photos of the Wall `wallId` as `children` shows them, or why that is not possible. */
export function PairScreen({ wallId, baseId, overlayId, children }: PairScreenProps) {
  return (
    <RouteEntityScreen
      param={wallId}
      find={findWallWithPhotos}
      notFound={{ title: 'routeEntity.wall.notFoundTitle', message: 'routeEntity.wall.notFound' }}
      // As the forms: a failed read on return would replace the screen and lose the input.
      reloadOnReturn={false}
      fill
    >
      {({ photos }, access, reload) => (
        <FoundPair photos={photos} baseId={baseId} overlayId={overlayId} reload={reload}>
          {(pair) => children(pair, access)}
        </FoundPair>
      )}
    </RouteEntityScreen>
  );
}

function FoundPair({
  photos,
  baseId,
  overlayId,
  reload,
  children,
}: {
  readonly photos: WallPhotosRead;
  readonly baseId: RouteParam;
  readonly overlayId: RouteParam;
  readonly reload: () => void;
  readonly children: (photos: PhotosByRole) => ReactNode;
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
  return children({ base, overlay });
}

/** Goes back once: a second tap on "Schließen" would leave the overlay below as well. */
export function useGoBackOnce(): () => void {
  const left = useRef(false);
  return () => {
    if (left.current) return;
    left.current = true;
    router.back();
  };
}

/** Why the alignment cannot be changed, with the way back to the overlay. */
export function Explanation({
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

const styles = StyleSheet.create({
  explanation: { flex: 1, justifyContent: 'center', gap: 12, padding: 24 },
  explanationTitle: { fontSize: 20, fontWeight: 'bold' },
});
