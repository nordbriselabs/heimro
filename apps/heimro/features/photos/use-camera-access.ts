/**
 * Whether the camera step may show the camera (#295; ADR-0027 §1): asks the user when the step opens,
 * never before, and looks again without asking each time the app comes back, for example from the
 * settings.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import type { CameraPermission } from '../../services/photos/device-camera';
import { useOnAppReturn } from '../ui/use-app-is-active';

export type CameraAccess = 'checking' | 'granted' | 'denied';

/** What the camera step needs from the device besides the preview. Nothing here rejects. */
export interface CameraService {
  readonly readPermission: () => Promise<CameraPermission>;
  readonly requestPermission: () => Promise<CameraPermission>;
  /** Opens Heimro's page of the system settings; resolves with whether it opened. */
  readonly openAppSettings: () => Promise<boolean>;
  /** The free bytes for photos; null if unknown. */
  readonly freeStorage: () => number | null;
}

/** `camera` must be stable. */
export function useCameraAccess(
  camera: Pick<CameraService, 'readPermission' | 'requestPermission'>,
): CameraAccess {
  const [access, setAccess] = useState<CameraAccess>('checking');
  // The system's own question can send the app away and back, which must not look again meanwhile.
  const isBusy = useRef(false);

  const look = useCallback(
    async (mayAsk: boolean) => {
      if (isBusy.current) return;
      isBusy.current = true;
      let permission = await camera.readPermission();
      if (permission === 'askable' && mayAsk) permission = await camera.requestPermission();
      isBusy.current = false;
      setAccess(permission === 'granted' ? 'granted' : 'denied');
    },
    [camera],
  );

  useEffect(() => void look(true), [look]);
  useOnAppReturn(useCallback(() => void look(false), [look]));
  return access;
}
