/**
 * A new photo without a given Wall (#297), from the camera button of the overview: the camera, then
 * the save step with the last used Wall (`PhotoCaptureView`, `SavePhotoStep`). After the first room
 * of the onboarding (#298), the save step offers a new Wall in that room instead. The photo stays in
 * this screen's memory, never in the route. Saved, the page of its Wall takes the place of this
 * screen, so the user sees the photo there and back leads to the overview. Given up, or opened by a
 * link instead of the button, the screen goes to the overview.
 *
 * A photo that was picked before Android ended the app (#537) starts here without the camera. It opens
 * by itself, so the save step shows which photo it is, and given up it leads back to the page below: the
 * one the user was on in the Home tab. From another tab it leads to the Home tab as well; the other tab
 * keeps its page and its input (#706).
 */
import type { EntityId } from '@nordbrise/home-core';
import { router, useIsFocused } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';

import type { ReadyDataAccess } from '../../services/data-access/data-access';
import { useDataAccess } from '../../services/data-access/data-access-context';
import { spacing } from '../ui/theme';
import {
  dropNewPhotoRequest,
  takeNewPhotoRequest,
  type NewPhotoRequest,
} from './new-photo-request';
import { isCaptureShown, PhotoCaptureView } from './photo-capture-view';
import { PhotoProgress } from './photo-progress';
import { SavePhotoStep } from './save-photo-step';
import { usePhotoCapture, type PhotoCaptureService } from './use-photo-capture';

/** The route of the overview. */
const HOME_ROUTE = '/';

/** The route of the Wall the photo was saved to. */
const WALL_ROUTE = '/wall/[wallId]';

/** What the save step needs to know; `access` is the one from when the screen opened. */
interface NewPhotoTarget extends Pick<NewPhotoRequest, 'roomId'> {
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
  const { state, openCamera, startWith } = capture;
  const [hasStarted, setHasStarted] = useState(false);
  const [openedByItself, setOpenedByItself] = useState(false);
  const [savedTo, setSavedTo] = useState<EntityId | null>(null);
  /** What the request kept a restore away with, until the capture does (#719). */
  const endHold = useRef<NewPhotoRequest['endHold']>(undefined);

  useEffect(() => {
    const request = takeNewPhotoRequest();
    if (request !== null) {
      const { roomId, pending } = request;
      // The overview explains why there is no data, so nothing is said here.
      if (access.kind !== 'ready') void dropNewPhotoRequest(request);
      else if (pending === undefined) openCamera({ roomId, access });
      else {
        endHold.current = request.endHold;
        startWith({ roomId, access }, pending);
        setOpenedByItself(true);
      }
    }
    setHasStarted(true);
  }, [access, openCamera, startWith]);
  // `usePhotoCapture` keeps a restore away from an effect of its own, which runs before this one.
  const hasTakenOver = state.kind !== 'idle';
  useEffect(() => {
    if (hasTakenOver) endHold.current?.();
  }, [hasTakenOver]);
  useEffect(() => () => endHold.current?.(), []);

  // The save can end while another tab is open, which must stay in front.
  const isFocused = useIsFocused();
  const isOver = hasStarted && state.kind === 'idle';
  useEffect(() => {
    if (!isOver || !isFocused) return;
    if (savedTo !== null) router.replace({ pathname: WALL_ROUTE, params: { wallId: savedTo } });
    // The page below may hold input, which going to the overview would drop.
    else if (openedByItself && router.canGoBack()) router.back();
    else router.dismissTo(HOME_ROUTE);
  }, [isOver, isFocused, openedByItself, savedTo]);

  if (isCaptureShown(state)) {
    return (
      <PhotoCaptureView subject="wall" state={state} capture={capture} service={service}>
        {({ photo, target }) => (
          <SavePhotoStep
            photo={photo}
            wall={null}
            inRoomId={target.roomId}
            isPhotoShown={openedByItself}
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
