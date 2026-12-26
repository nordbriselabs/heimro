/**
 * A stand-in for `CameraView` of `expo-camera`: tests see whether the camera is on, make it ready or
 * fail, and script its shots. Outside `__tests__/`, because Jest runs every file there as a test
 * file. Import it from tests only, in an `expo-camera` mock:
 *
 *     jest.mock('expo-camera', () => ({
 *       CameraView: jest.requireActual<typeof import('…/fake-camera-view')>('…/fake-camera-view')
 *         .FakeCameraView,
 *     }));
 */
import { jest } from '@jest/globals';
import { act } from '@testing-library/react-native';
import type { CameraCapturedPicture, CameraPictureOptions, CameraViewProps } from 'expo-camera';
import { Component } from 'react';
import { View } from 'react-native';

/** The cameras that are on, in the order they started. */
const views: FakeCameraView[] = [];

/** One shot of any camera; script it as a Jest mock. */
export const takePicture =
  jest.fn<(options?: CameraPictureOptions) => Promise<CameraCapturedPicture>>();

export class FakeCameraView extends Component<CameraViewProps> {
  override componentDidMount(): void {
    views.push(this);
  }

  override componentWillUnmount(): void {
    views.splice(views.indexOf(this), 1);
  }

  takePictureAsync(options?: CameraPictureOptions): Promise<CameraCapturedPicture> {
    return takePicture(options);
  }

  override render() {
    const { accessible, accessibilityRole, accessibilityLabel } = this.props;
    return (
      <View
        accessible={accessible}
        accessibilityRole={accessibilityRole}
        accessibilityLabel={accessibilityLabel}
      />
    );
  }
}

/** How many cameras are on. */
export const camerasOn = (): number => views.length;

function onlyView(): FakeCameraView {
  const [view] = views;
  if (view === undefined || views.length > 1) throw new Error('test: expected one camera');
  return view;
}

/** The props the open camera got. */
export const cameraProps = (): CameraViewProps => onlyView().props;

/** The open camera says that it is ready. */
export async function cameraGetsReady(): Promise<void> {
  await act(() => onlyView().props.onCameraReady?.());
}

/** The open camera says that it cannot start; `message` is the library's own text. */
export async function cameraFailsToStart(message: string): Promise<void> {
  await act(() => onlyView().props.onMountError?.({ message }));
}
