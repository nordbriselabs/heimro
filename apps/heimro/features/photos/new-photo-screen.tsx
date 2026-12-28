/**
 * A new photo without a given Wall (#297), from the camera button of the overview: the camera, then
 * the save step with the last used Wall (`PhotoCaptureView`, `SavePhotoStep`). After the first room
 * of the onboarding (#298), the save step offers a new Wall in that room instead. The photo stays in
 * this screen's memory, never in the route. Saved, the page of its Wall takes the place of this
 * screen, so the user sees the photo there and back leads to the overview. Given up, or opened by a
 * link instead of the button, the screen goes to the overview.
 */
import type { EntityId } from '@nordbrise/home-core';
import { router, useIsFocused } from 'expo-router';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';

import type { ReadyDataAccess } from '../../services/data-access/data-access';
import { useDataAccess } from '../../services/data-access/data-access-context';
import { spacing } from '../ui/theme';
import { takeNewPhotoRequest, type NewPhotoRequest } from './new-photo-request';
import { isCaptureShown, PhotoCaptureView } from './photo-capture-view';
import { PhotoProgress } from './photo-progress';
import { SavePhotoStep } from './save-photo-step';
import { usePhotoCapture, type PhotoCaptureService } from './use-photo-capture';

/** The route of the overview. */
const HOME_ROUTE = '/';

/** The route of the Wall the photo was saved to. */
const WALL_ROUTE = '/wall/[wallId]';

/** What the save step needs to know: the request, and the data access from when the camera opened. */
interface NewPhotoTarget extends NewPhotoRequest {
  readonly access: ReadyDataAccess;
}

/** Props of `NewPhotoScreen`. */
export interface NewPhotoScreenProps {
  /** Taking, picking, processing and saving a new photo; must be stable. */
  readonly service: PhotoCaptureService;
}

export function NewPhotoScreen({ service }: NewPhotoScreenProps) {
  const { t } = useTranslation();
  const access = useDataAccess();
  const capture = usePhotoCapture<NewPhotoTarget>(service);
  const { state, openCamera } = capture;
  const [hasStarted, setHasStarted] = useState(false);
  const [savedTo, setSavedTo] = useState<EntityId | null>(null);

  useEffect(() => {
    // The overview explains why there is no data, so nothing is said here.
    const request = takeNewPhotoRequest();
    if (request !== null && access.kind === 'ready') openCamera({ ...request, access });
    setHasStarted(true);
  }, [access, openCamera]);

  // The save can end while another tab is open, which must stay in front.
  const isFocused = useIsFocused();
  const isOver = hasStarted && state.kind === 'idle';
  useEffect(() => {
    if (!isOver || !isFocused) return;
    if (savedTo === null) router.dismissTo(HOME_ROUTE);
    else router.replace({ pathname: WALL_ROUTE, params: { wallId: savedTo } });
  }, [isOver, isFocused, savedTo]);

  if (isCaptureShown(state)) {
    return (
      <PhotoCaptureView subject="wall" state={state} capture={capture} service={service}>
        {({ photo, target }) => (
          <SavePhotoStep
            photo={photo}
            wall={null}
            inRoomId={target.roomId}
            access={target.access}
            service={service}
            onSaved={(wallId) => {
              capture.close();
              setSavedTo(wallId);
            }}
            onClose={capture.close}
          />
        )}
      </PhotoCaptureView>
    );
  }
  // The gallery is open in place of a camera that is not allowed.
  if (state.kind === 'picking') {
    return (
      <View style={styles.picking}>
        <PhotoProgress text={t('photoCapture.picking')} />
      </View>
    );
  }
  return null;
}

const styles = StyleSheet.create({
  picking: { flex: 1, justifyContent: 'center', padding: spacing.pageEdge },
});
