// The buttons below the photo stand on the black editor (#634): the dark primary button would lose
// its shape there, so every one of them has to stand out from black.
import { expect, it, jest } from '@jest/globals';
import { render, screen } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';

import '../../../i18n';
import { CalibrationTools } from '../../../features/photo-editor/calibration-tools';
import { DrawingTools } from '../../../features/photo-editor/drawing-tools';
import { SelectionTools } from '../../../features/photo-editor/selection-tools';
import type { CalibrationEditing } from '../../../features/photo-editor/use-calibration';
import type { MarkingDistances } from '../../../features/photo-editor/use-marking-distances';
import type { MarkingSelection } from '../../../features/photo-editor/use-marking-selection';
import type { StrokeDrawing } from '../../../features/photo-editor/use-stroke-drawing';
import { AA_CONTROL, contrast } from '../../../test-support/contrast';
import { syntheticAnnotation } from '../../../test-support/fake-read-access';

const BLACK = '#000000';

function expectButtonsOnBlack(names: readonly string[]) {
  const buttons = screen.getAllByRole('button');
  expect(buttons).toHaveLength(names.length);
  names.forEach((name) => expect(screen.getByRole('button', { name })).toBeOnTheScreen());
  for (const button of buttons) {
    const { backgroundColor } = StyleSheet.flatten(button.props.style);
    expect(contrast(backgroundColor, BLACK)).toBeGreaterThanOrEqual(AA_CONTROL);
  }
}

const drawing: StrokeDrawing = {
  utility: 'power',
  kind: 'polyline',
  pointLabel: null,
  points: [],
  draft: null,
  waiting: false,
  failure: null,
  notSaved: false,
  locked: false,
  drawing: true,
  canFinish: true,
  canDiscard: true,
  canSwitchTo: () => true,
  selectUtility: jest.fn(),
  selectKind: jest.fn(),
  selectPointLabel: jest.fn(),
  tapPoint: jest.fn(),
  finish: jest.fn(),
  discard: jest.fn(),
  retry: jest.fn(),
  reload: jest.fn(),
};

const calibrating: CalibrationEditing = {
  points: [],
  lengthText: '',
  issue: null,
  waiting: false,
  failure: null,
  notSaved: false,
  locked: false,
  tapping: true,
  canDiscard: true,
  tapPoint: jest.fn(),
  setLengthText: jest.fn(),
  save: jest.fn(),
  discard: jest.fn(),
  retry: jest.fn(),
  reload: jest.fn(),
};

const selection: MarkingSelection = {
  selectedId: null,
  pendingMove: null,
  failure: null,
  locked: false,
  free: true,
  canDiscard: true,
  select: jest.fn(),
  move: jest.fn(),
  retry: jest.fn(),
  reload: jest.fn(),
  discardMove: jest.fn(),
  deleteSelected: jest.fn(),
};

const distances: MarkingDistances = {
  reference: 'floor',
  text: '',
  problem: null,
  failure: null,
  locked: false,
  free: true,
  selectReference: jest.fn(),
  changeText: jest.fn(),
  save: jest.fn(),
  retry: jest.fn(),
  reload: jest.fn(),
};

it('shows the buttons while drawing', async () => {
  await render(<DrawingTools drawing={drawing} />);
  expectButtonsOnBlack(['Fertig', 'Verwerfen']);
});

it('shows a button that cannot be pressed yet', async () => {
  await render(<DrawingTools drawing={{ ...drawing, canFinish: false, canDiscard: false }} />);
  expectButtonsOnBlack(['Fertig']);
});

it('shows the button that saves a stroke again', async () => {
  const waiting = { ...drawing, waiting: true, notSaved: true, canDiscard: false };
  await render(<DrawingTools drawing={waiting} />);
  expectButtonsOnBlack(['Erneut speichern']);
});

it('shows the buttons of the reference measure', async () => {
  await render(<CalibrationTools editing={calibrating} stored={null} />);
  expectButtonsOnBlack(['Referenzmaß speichern', 'Verwerfen']);
});

it('shows the button that saves the reference measure again', async () => {
  const waiting = { ...calibrating, waiting: true, notSaved: true, canDiscard: false };
  await render(<CalibrationTools editing={waiting} stored={null} />);
  expectButtonsOnBlack(['Erneut speichern']);
});

it('shows the buttons of the selected marking', async () => {
  const selected = syntheticAnnotation(
    '01900000-0000-7000-8000-0000000000b1',
    '01900000-0000-7000-8000-0000000000a1',
  );
  await render(
    <SelectionTools selection={selection} selected={selected} distances={distances} stored={[]} />,
  );
  expectButtonsOnBlack([
    'Markierung löschen',
    'Auswahl aufheben',
    'Verschieben verwerfen',
    'Abstand speichern',
  ]);
});
